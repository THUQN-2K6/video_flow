"""Optional LLM client and guarded speech normalization for VidFlow."""

import json
import os
import re
import time
from difflib import SequenceMatcher
from http.client import HTTPException
from pathlib import Path
from time import perf_counter
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

from narration_quality import EN_NEGATION, VI_NEGATION

GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
# Only documented free-tier text models. Billing still follows the key's Google project.
GEMINI_FREE_MODELS = ("gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash",
                      "gemini-3.5-flash-lite", "gemini-3.1-flash-lite")
PROVIDERS = {
    # name: (base_url, default_model, api-key environment variables)
    "gemini": (GEMINI_BASE_URL, GEMINI_FREE_MODELS[0], ("GEMINI_API_KEY", "GOOGLE_API_KEY")),
    "deepseek": ("https://api.deepseek.com", "deepseek-chat", ("DEEPSEEK_API_KEY",)),
    "openai": ("https://api.openai.com/v1", "gpt-4o-mini", ("OPENAI_API_KEY",)),
    "qwen": ("https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "qwen-plus", ("DASHSCOPE_API_KEY",)),
    "ollama": ("http://127.0.0.1:11434/v1", "qwen2.5:7b-instruct", ()),
}
AUTO_ORDER = ("gemini", "deepseek", "qwen", "openai")
OFF = {"0", "off", "false", "no"}
UNAVAILABLE_STATUSES = {401, 402, 403, 404, 408, 409, 429, 500, 502, 503, 504}
MAX_BATCH_CHARS = 4800

SYSTEM_PROMPT = """Bạn là bộ chuẩn hóa văn bản hậu nhận diện giọng nói (Post-ASR Normalizer) cho hệ thống phụ đề video.

NHIỆM VỤ:
Sửa lỗi nhận diện âm thanh trong mảng `items` dựa trên ngữ cảnh đoạn hội thoại, `topic` và `glossary`, nhưng GIỮ NGUYÊN 100% ý nghĩa, sắc thái và thông tin gốc của người nói.

ĐẦU VÀO (JSON):
- `language`: mã ngôn ngữ nguồn của lời thoại.
- `topic`: tiêu đề/chủ đề video. `glossary`: tên riêng và thuật ngữ đúng chính tả.
- `context_before`, `context_after`: câu liền trước/sau, CHỈ ĐỂ ĐỌC NGỮ CẢNH, không trả về.
- `items`: các câu cần chuẩn hóa. `low_confidence: true` nghĩa là bộ nhận diện không chắc chắn ở câu đó.

QUY TẮC BẮT BUỘC:
1. Chỉ sửa các lỗi do phát âm/ASR:
   - Nói ngọng, nhầm âm đồng âm/gần âm (VD tiếng Việt: l/n, s/x, ch/tr, d/gi/r, vần -n/-ng, -t/-c).
   - Phương ngữ hoặc từ phát âm lệch khiến ASR chép sai chữ so với ngữ cảnh câu.
   - Từ lắp, lặp vô nghĩa do ngập ngừng ("cái cái", "ờ ờ", "tức tức là" -> giữ 1 lần), nhưng KHÔNG xóa từ lặp có chủ đích nhấn mạnh ("rất rất quan trọng").
   - Tên riêng, thương hiệu, thuật ngữ chuyên ngành bị phiên âm sai (đối chiếu với `topic` và `glossary`).
2. KHÔNG ĐƯỢC LÀM:
   - KHÔNG tóm tắt, KHÔNG viết lại cho văn hoa, KHÔNG thêm thông tin ngoài lời nói gốc.
   - KHÔNG dịch sang ngôn ngữ khác ở bước này (giữ nguyên ngôn ngữ nguồn và các từ chêm tiếng Anh/tiếng lóng hợp lệ).
   - KHÔNG làm thay đổi số liệu, đơn vị, mốc thời gian, hoặc chiều khẳng định/phủ định của câu.
   - Giữ nguyên phạm vi phủ định. Với vế nói rút gọn nối ý trước, không tự chèn động từ hoặc điều kiện để hoàn thành vế đó.
   - Nếu đoạn âm thanh là câu ảo giác vô nghĩa đặc trưng của ASR khi gặp nhạc nền (VD: "Hãy đăng ký kênh") và hoàn toàn lạc khỏi ngữ cảnh trước/sau, đặt `"hallucination_suspect": true` và giữ nguyên văn bản để QA kiểm tra.
3. ĐẦU RA:
   - Chỉ trả về JSON hợp lệ theo mẫu: {"items": [{"id": <int>, "clean": "<string>", "hallucination_suspect": <bool>}]}.
   - Giữ nguyên chính xác số lượng phần tử và thứ tự `id` từ đầu vào; không gộp hoặc tách dòng."""

NUMBER = re.compile(r"\d+(?:[.,:]\d+)*")
EN_NEGATED_PREPOSITION = re.compile(rf"{EN_NEGATION.pattern}\s+(to|for|in|on|at|with|from|about)\b", re.I)


def load_env_file(path):
    """Read KEY=VALUE lines from a local .env without overriding variables already set."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        entry = re.fullmatch(r"(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*", line)
        if entry:
            key, value = entry.groups()
            quoted = re.fullmatch(r'''(["'])(.*?)\1\s*(?:#.*)?''', value)
            os.environ.setdefault(key, quoted[2] if quoted else value.partition("#")[0].rstrip())


def resolve_config(env=None):
    """Select the configured provider and models allowed by the requested tier."""
    env = os.environ if env is None else env
    mode = env.get("VIDFLOW_LLM_NORMALIZE", "auto").strip().lower()
    translate = env.get("VIDFLOW_LLM_TRANSLATE", "auto").strip().lower() not in OFF
    proofread = env.get("VIDFLOW_LLM_PROOFREAD", "off" if mode in OFF and not translate else "auto").strip().lower() not in OFF
    if mode in OFF and not translate and not proofread:
        return None
    paid_key = env.get("GEMINI_PAID_API_KEY", "").strip()
    tier = env.get("VIDFLOW_LLM_TIER", "").strip().lower()
    paid = tier == "paid" or (not tier and bool(paid_key))
    provider = env.get("VIDFLOW_LLM_PROVIDER", "auto").strip().lower()
    if provider in {"", "auto"}:
        if env.get("VIDFLOW_LLM_API_KEY") or (paid and paid_key):
            provider = "gemini"
        else:
            order = AUTO_ORDER if paid else ("gemini",)
            provider = next((name for name in order if any(env.get(key) for key in PROVIDERS[name][2])), "")
    if provider not in {"gemini", "ollama"} and not paid:
        return None
    base_url, model, key_names = PROVIDERS.get(provider, ("", "", ()))
    base_url = (env.get("VIDFLOW_LLM_BASE_URL", "").strip() or base_url).rstrip("/")
    if provider == "gemini" and paid:
        key_names = ("GEMINI_PAID_API_KEY", *key_names)
    api_key = (env.get("VIDFLOW_LLM_API_KEY", "").strip()
               or next((env[key].strip() for key in key_names if env.get(key, "").strip()), ""))
    if not base_url or (provider != "ollama" and not api_key):
        return None
    if provider == "gemini" and not paid and base_url not in {GEMINI_BASE_URL, GEMINI_BASE_URL + "/openai"}:
        return None
    selected = env.get("VIDFLOW_LLM_MODEL", "").strip()
    if selected == "auto":
        selected = ""
    models = (model,)
    if provider == "gemini":
        models = ("gemini-4-neon", *GEMINI_FREE_MODELS) if paid else GEMINI_FREE_MODELS
        if selected not in models and not paid:
            selected = ""
    if selected:
        models = (selected,)
    if not models[0]:
        return None
    try:
        timeout = max(2, min(120, float(env.get("VIDFLOW_LLM_TIMEOUT") or 30)))
        batch = max(4, min(30, int(env.get("VIDFLOW_LLM_BATCH") or 24)))
    except ValueError:
        timeout, batch = 30, 24
    return {
        "provider": provider,
        "model": models[0],
        "models": models,
        "base_url": base_url,
        "api_key": api_key,
        "timeout": timeout,
        "batch": batch,
        "scope": "off" if mode in OFF else "all" if mode == "all" else "asr",
        "translate": translate,
        "proofread": proofread,
    }


def http_transport(config, messages, json_mode):
    headers = {"Content-Type": "application/json"}
    model = config["model"]
    base_url = config["base_url"]
    native_gemini = config["provider"] == "gemini" and base_url == GEMINI_BASE_URL
    if native_gemini:
        headers["x-goog-api-key"] = config["api_key"]
        url = f"{base_url}/models/{quote(model, safe='')}:generateContent"
        generation = {"maxOutputTokens": 8192}
        if model.startswith(("gemini-3", "gemini-4")):
            generation["thinkingConfig"] = {"thinkingLevel": "low"}
        if model in {"gemini-2.5-flash", "gemini-2.5-flash-lite"}:
            generation["thinkingConfig"] = {"thinkingBudget": 0}
        if json_mode:
            generation["responseMimeType"] = "application/json"
        body = {"systemInstruction": {"parts": [{"text": messages[0]["content"]}]},
                "contents": [{"role": "user", "parts": [{"text": messages[1]["content"]}]}],
                "generationConfig": generation}
    else:
        url = f"{base_url}/chat/completions"
        body = {"model": model, "messages": messages, "max_tokens": 8192}
        if json_mode:
            body["response_format"] = {"type": "json_object"}
        if base_url == GEMINI_BASE_URL + "/openai" and model.startswith(("gemini-3", "gemini-4")):
            body["reasoning_effort"] = "low"
        if config["api_key"]:
            headers["Authorization"] = f"Bearer {config['api_key']}"
    request = Request(url, data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
                      headers=headers, method="POST")
    with urlopen(request, timeout=config["timeout"]) as response:
        payload = json.loads(response.read().decode("utf-8"))
    usage = payload.get("usageMetadata" if native_gemini else "usage")
    listener = config.get("on_usage")
    if listener is not None and isinstance(usage, dict):
        if native_gemini:
            listener(usage.get("promptTokenCount"), usage.get("candidatesTokenCount"), usage.get("thoughtsTokenCount"))
        else:
            details = usage.get("completion_tokens_details")
            reasoning = details.get("reasoning_tokens") if isinstance(details, dict) else None
            listener(usage.get("prompt_tokens"), usage.get("completion_tokens"), reasoning)
    if native_gemini:
        candidate = payload["candidates"][0]
        if candidate.get("finishReason") == "STOP":
            return "".join(part.get("text", "") for part in candidate["content"]["parts"] if not part.get("thought"))
        return ""
    choice = payload["choices"][0]
    return "" if choice.get("finish_reason") in {"length", "content_filter"} else choice["message"]["content"]


def parse_reply(text):
    text = (text or "").strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.I)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start, end = text.find("{"), text.rfind("}")
        if start < 0 or end <= start:
            raise
        return json.loads(text[start:end + 1])


def words(text):
    return re.findall(r"[^\W_]+", text.casefold())


def has_negation(text, language):
    pattern = VI_NEGATION if language == "vi" else EN_NEGATION if language == "en" else None
    return bool(pattern and pattern.search(text))


def guard(raw, clean, language):
    """Return a rejection reason, or '' when the normalized text is safe to use."""
    if not isinstance(clean, str) or not clean.strip():
        return "empty"
    if not set(NUMBER.findall(raw)) <= set(NUMBER.findall(clean)):
        return "numbers_changed"
    if has_negation(raw, language) and not has_negation(clean, language):
        return "negation_lost"
    if language == "en" and not set(EN_NEGATED_PREPOSITION.findall(raw.casefold())) <= set(
            EN_NEGATED_PREPOSITION.findall(clean.casefold())):
        return "negation_scope_changed"
    left, right = words(raw), words(clean)
    if not left:
        return ""
    if len(right) < len(left) * 0.6 or len(right) > len(left) * 1.4 + 3:
        return "length_changed"
    if len(left) >= 6 and SequenceMatcher(None, left, right, autojunk=False).ratio() < 0.55:
        return "rewritten"
    return ""


def cue_batches(cues, size):
    start = chars = 0
    for index, cue in enumerate(cues):
        length = len(cue["text"])
        if index > start and (index - start >= size or chars + length > MAX_BATCH_CHARS):
            yield start, cues[start:index]
            start, chars = index, 0
        chars += length
    if start < len(cues):
        yield start, cues[start:]


def checked_items(reply, cues):
    items = reply.get("items") if isinstance(reply, dict) else None
    if (not isinstance(items, list) or not all(isinstance(item, dict) for item in items)
            or [item.get("id") for item in items] != [cue["id"] for cue in cues]):
        raise ValueError("id_mismatch")
    return items


class LLMUnavailable(RuntimeError):
    pass


class LLMClient:
    def __init__(self, config, transport=http_transport, sleep=time.sleep):
        self.config = dict(config)
        self.transport = transport
        self.sleep = sleep
        self.models = iter(config.get("models", (config["model"],)))
        self.model = next(self.models)
        self.json_mode = True
        self.failure = ""
        self.usage = {}

    def ask(self, payload, prompt=SYSTEM_PROMPT):
        messages = [{"role": "system", "content": prompt},
                    {"role": "user", "content": json.dumps(payload, ensure_ascii=False, separators=(",", ":"))}]
        while self.model:
            try:
                return self._request(messages)
            except HTTPError as error:
                self.failure = f"HTTP {error.code} ({self.model})"
                if error.code == 401 or error.code not in UNAVAILABLE_STATUSES:
                    self.model = None
                    break
            except (OSError, HTTPException):
                self.failure = f"Lỗi kết nối ({self.model})"
            self.model = next(self.models, None)
            self.json_mode = True
        raise LLMUnavailable(self.failure)

    def _request(self, messages):
        can_switch_models = len(self.config.get("models", ())) > 1
        stats = self.usage.setdefault(self.model, {"attempts": 0, "errors": 0, "usageReports": 0,
                                                  "inputTokens": 0, "outputTokens": 0, "reasoningTokens": 0, "seconds": 0})

        def record_usage(input_tokens, output_tokens, reasoning_tokens):
            stats["usageReports"] += 1
            for key, value in zip(("inputTokens", "outputTokens", "reasoningTokens"),
                                  (input_tokens, output_tokens, reasoning_tokens), strict=True):
                if type(value) is int and value >= 0:
                    stats[key] += value

        for attempt in range(3):
            stats["attempts"] += 1
            started = time.perf_counter()
            try:
                return parse_reply(self.transport({**self.config, "model": self.model, "on_usage": record_usage},
                                                  messages, self.json_mode))
            except HTTPError as error:
                stats["errors"] += 1
                error.close()
                if error.code == 400 and self.json_mode and attempt < 2:
                    self.json_mode = False  # Provider rejected response_format; retry with prompt-only JSON.
                    continue
                if can_switch_models or error.code not in {408, 409, 500, 502, 503, 504} or attempt == 2:
                    raise
            except (OSError, HTTPException):
                stats["errors"] += 1
                if can_switch_models or attempt == 2:
                    raise
            except (ValueError, TypeError, KeyError, IndexError):
                stats["errors"] += 1
                raise
            finally:
                stats["seconds"] += time.perf_counter() - started
            self.sleep(2 ** attempt)


class Normalizer(LLMClient):

    def normalize(self, cues, language, topic="", glossary=(), progress=None):
        """Normalize cue texts in place. Returns a summary stored in draft.json for QA."""
        clock = perf_counter()
        summary = {"provider": self.config["provider"], "model": None, "batches": 0,
                   "changed": 0, "rejected": {}, "suspects": [], "failedBatches": 0, "error": ""}
        for offset, batch in cue_batches(cues, self.config["batch"]):
            end = offset + len(batch)
            if len(batch[0]["text"]) > MAX_BATCH_CHARS:
                continue
            payload = {
                "language": language, "topic": topic.strip()[:200], "glossary": list(glossary)[:60],
                "context_before": [cue["text"][-220:] for cue in cues[max(0, offset - 2):offset]],
                "items": [{"id": cue["id"], "text": cue["text"],
                           "low_confidence": cue.get("confidence", 0) < -0.8} for cue in batch],
                "context_after": [cue["text"][:220] for cue in cues[end:end + 2]],
            }
            summary["batches"] += 1
            try:
                items = checked_items(self.ask(payload), batch)
            except LLMUnavailable as error:
                summary["failedBatches"] += 1
                summary["error"] = str(error)
                break
            except (ValueError, TypeError, KeyError, IndexError):
                summary["failedBatches"] += 1
                summary["error"] = "Phản hồi AI không hợp lệ."
                continue
            summary["model"] = self.model
            for cue, item in zip(batch, items):
                if item.get("hallucination_suspect") is True:
                    cue["hallucinationSuspect"] = True
                    summary["suspects"].append(cue["id"])
                clean = item.get("clean")
                clean = " ".join(clean.split()) if isinstance(clean, str) else ""
                if clean == cue["text"]:
                    continue
                reason = guard(cue["text"], clean, language)
                if reason:
                    cue["normalizeRejected"] = reason
                    summary["rejected"][reason] = summary["rejected"].get(reason, 0) + 1
                    continue
                cue.setdefault("rawText", cue["text"])
                cue["text"] = clean
                summary["changed"] += 1
            if progress:
                progress("transcribing", 53)
        summary["seconds"] = round(perf_counter() - clock, 2)
        return summary


def from_environment(project_root=None):
    load_env_file(Path(project_root or Path(__file__).resolve().parent.parent) / ".env")
    config = resolve_config()
    return Normalizer(config) if config else None
