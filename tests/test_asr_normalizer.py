import json
import sys
import unittest
from io import BytesIO
from pathlib import Path
from urllib.error import HTTPError
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "worker"))

from asr_normalizer import Normalizer, guard, http_transport, parse_reply, resolve_config
from narration import draft_plan

CONFIG = {"provider": "test", "model": "fake", "base_url": "http://x", "api_key": "k",
          "timeout": 5, "batch": 15, "scope": "asr"}


def cues(*texts):
    return [{"id": i, "start": i * 3.0, "end": i * 3.0 + 2.5, "text": text, "confidence": -0.3}
            for i, text in enumerate(texts, 1)]


def fake(answer):
    """Transport returning a fixed mapping id -> (clean, suspect), or raising when answer is an exception."""
    calls = []

    def transport(config, messages, json_mode):
        calls.append((json.loads(messages[1]["content"]), json_mode))
        if isinstance(answer, Exception):
            raise answer
        items = calls[-1][0]["items"]
        return json.dumps({"items": [{"id": item["id"], "clean": answer.get(item["id"], (item["text"], False))[0],
                                      "hallucination_suspect": answer.get(item["id"], ("", False))[1]}
                                     for item in items]}, ensure_ascii=False)
    transport.calls = calls
    return transport


class NormalizerTests(unittest.TestCase):
    def test_tc01_lisp_is_fixed_and_raw_kept_for_audit(self):
        data = cues("Hôm lay chúng ta xẽ nàm bài kiểm cha về năng nượng mặt trời.")
        clean = "Hôm nay chúng ta sẽ làm bài kiểm tra về năng lượng mặt trời."
        summary = Normalizer(CONFIG, fake({1: (clean, False)})).normalize(data, "vi")
        self.assertEqual(data[0]["text"], clean)
        self.assertEqual(data[0]["rawText"], "Hôm lay chúng ta xẽ nàm bài kiểm cha về năng nượng mặt trời.")
        self.assertEqual(summary["changed"], 1)

    def test_tc03_disfluency_removed_but_negation_must_survive(self):
        raw = "Ờ thì cái cái tính năng tự động này nó... nó không không hề xóa dữ liệu gốc của bạn đâu."
        good = "Tính năng tự động này nó không hề xóa dữ liệu gốc của bạn đâu."
        data = cues(raw)
        Normalizer(CONFIG, fake({1: (good, False)})).normalize(data, "vi")
        self.assertEqual(data[0]["text"], good)
        data = cues(raw)
        summary = Normalizer(CONFIG, fake({1: ("Tính năng tự động này nó hề xóa dữ liệu gốc của bạn đâu.", False)})).normalize(data, "vi")
        self.assertEqual(data[0]["text"], raw)
        self.assertEqual(summary["rejected"], {"negation_lost": 1})

    def test_tc04_hallucination_is_flagged_and_blocks_export(self):
        data = cues("Cảm ơn các bạn đã xem và đăng ký kênh.", "Bấm nút lưu ở góc phải.")
        normalizer = Normalizer(CONFIG, fake({1: ("Cảm ơn các bạn đã xem và đăng ký kênh.", True)}))
        draft = draft_plan(data, [], {"topic": "Hướng dẫn"}, 10, "vi", "whisper", None, lambda *a, **k: None,
                           normalizer=normalizer)
        self.assertEqual(draft["normalization"]["suspects"], [1])
        flagged = [row for row in draft["rows"] if any("ảo giác" in item for item in row["blockers"])]
        self.assertEqual(len(flagged), 1)
        self.assertEqual(draft["quality"]["flaggedRows"], 1)

    def test_tc05_terms_from_topic_and_glossary_are_sent(self):
        data = cues("First open Clawed Code and run the container.")
        transport = fake({1: ("First open Claude Code and run the container.", False)})
        Normalizer(CONFIG, transport).normalize(data, "en", "Claude Code with Docker", ["Kubernetes", "Claude Code"])
        payload = transport.calls[0][0]
        self.assertEqual(payload["topic"], "Claude Code with Docker")
        self.assertIn("Kubernetes", payload["glossary"])
        self.assertEqual(data[0]["text"], "First open Claude Code and run the container.")

    def test_tc07_numbers_and_ids_are_invariant(self):
        data = cues("It saved me 9.5 hours and cost 10,000 USD at 18:30.")
        summary = Normalizer(CONFIG, fake({1: ("It saved me 9 hours and cost 10,000 USD at 18:30.", False)})).normalize(data, "en")
        self.assertEqual(summary["rejected"], {"numbers_changed": 1})
        self.assertEqual(data[0]["text"], "It saved me 9.5 hours and cost 10,000 USD at 18:30.")

        data = cues("one", "two")

        def wrong_ids(config, messages, json_mode):
            return json.dumps({"items": [{"id": 2, "clean": "two"}, {"id": 1, "clean": "one"}]})
        summary = Normalizer(CONFIG, wrong_ids).normalize(data, "en")
        self.assertEqual(summary["failedBatches"], 1)
        self.assertNotIn("rawText", data[0])

    def test_rewrite_and_summary_are_rejected(self):
        raw = "So what that means is that it is going to block anything that it deems risky for you"
        self.assertEqual(guard(raw, "It blocks risky things.", "en"), "length_changed")
        self.assertEqual(guard(raw, "Basically the tool will stop each dangerous action you might attempt today", "en"), "rewritten")

    def test_normalization_preserves_scope_of_an_elliptical_negation(self):
        raw = "It's not to anything that matters. Each one runs in its own Docker sandbox."
        changed = "It's not restricted to anything that matters. Each one runs in its own Docker sandbox."
        data = cues(raw)
        summary = Normalizer(CONFIG, fake({1: (changed, False)})).normalize(data, "en")
        self.assertEqual(data[0]["text"], raw)
        self.assertEqual(summary["rejected"], {"negation_scope_changed": 1})
        self.assertEqual(guard(raw, raw.replace("It's", "It is"), "en"), "")

    def test_batches_use_context_and_fallback_on_network_errors(self):
        data = cues(*[f"Sentence number {i} here." for i in range(1, 21)])
        transport = fake({})
        Normalizer({**CONFIG, "batch": 8}, transport).normalize(data, "en")
        self.assertEqual(len(transport.calls), 3)
        self.assertEqual(transport.calls[1][0]["context_before"], ["Sentence number 7 here.", "Sentence number 8 here."])
        self.assertEqual(transport.calls[0][0]["context_after"], ["Sentence number 9 here.", "Sentence number 10 here."])

        data = cues("Keep me.")
        summary = Normalizer(CONFIG, fake(TimeoutError("slow")), sleep=lambda s: None).normalize(data, "en")
        self.assertEqual((summary["failedBatches"], data[0]["text"]), (1, "Keep me."))

    def test_json_mode_rejected_retries_without_response_format(self):
        modes = []

        def transport(config, messages, json_mode):
            modes.append(json_mode)
            if json_mode:
                raise HTTPError("u", 400, "bad", {}, BytesIO(b""))
            return '```json\n{"items": [{"id": 1, "clean": "Hello there.", "hallucination_suspect": false}]}\n```'
        data = cues("Hello their.")
        Normalizer(CONFIG, transport).normalize(data, "en")
        self.assertEqual(modes, [True, False])
        self.assertEqual(data[0]["text"], "Hello there.")

    def test_config_resolution(self):
        self.assertIsNone(resolve_config({}))
        config = resolve_config({"GOOGLE_API_KEY": "x", "VIDFLOW_LLM_NORMALIZE": "off"})
        self.assertEqual((config["scope"], config["translate"]), ("off", True))
        self.assertIsNone(resolve_config({"GEMINI_API_KEY": "x", "VIDFLOW_LLM_NORMALIZE": "off",
                                          "VIDFLOW_LLM_TRANSLATE": "off"}))
        config = resolve_config({"GEMINI_API_KEY": "x"})
        self.assertEqual((config["provider"], config["model"]), ("gemini", "gemini-4-hydrogen"))
        self.assertNotIn("gemini-4-neon", config["models"])
        self.assertEqual(resolve_config({"GEMINI_API_KEY": "x", "VIDFLOW_LLM_TIER": "paid"})["model"], "gemini-4-neon")
        config = resolve_config({"GEMINI_API_KEY": "x", "GEMINI_PAID_API_KEY": "y"})
        self.assertEqual((config["model"], config["api_key"]), ("gemini-4-neon", "y"))
        config = resolve_config({"GEMINI_API_KEY": "x", "GEMINI_PAID_API_KEY": "y", "VIDFLOW_LLM_TIER": "free"})
        self.assertEqual((config["model"], config["api_key"]), ("gemini-4-hydrogen", "x"))
        self.assertIsNone(resolve_config({"DEEPSEEK_API_KEY": "y"}))
        self.assertEqual(resolve_config({"DEEPSEEK_API_KEY": "y", "VIDFLOW_LLM_TIER": "paid"})["base_url"],
                         "https://api.deepseek.com")
        self.assertEqual(resolve_config({"VIDFLOW_LLM_PROVIDER": "ollama"})["api_key"], "")
        self.assertEqual(parse_reply('Here: {"items": []} done'), {"items": []})

    def test_native_gemini_sends_key_in_header_and_excludes_thoughts(self):
        result = {"candidates": [{"finishReason": "STOP", "content": {"parts": [
            {"text": "internal", "thought": True}, {"text": '{"items": []}'},
        ]}}]}
        with patch("asr_normalizer.urlopen", return_value=BytesIO(json.dumps(result).encode())) as send:
            config = resolve_config({"GEMINI_API_KEY": "example"})
            messages = [{"role": "system", "content": "Translate"}, {"role": "user", "content": "Hello"}]
            self.assertEqual(http_transport(config, messages, True), '{"items": []}')
        request = send.call_args.args[0]
        self.assertTrue(request.full_url.endswith("/gemini-4-hydrogen:generateContent"))
        self.assertEqual(request.get_header("X-goog-api-key"), "example")
        self.assertEqual(json.loads(request.data)["generationConfig"]["thinkingConfig"], {"thinkingLevel": "low"})

    def test_draft_reuses_available_gemini_and_translates_failed_rows_locally(self):
        models = []

        def transport(config, messages, json_mode):
            models.append(config["model"])
            if config["model"] == "gemini-4-hydrogen":
                raise HTTPError("u", 429, "quota", {}, BytesIO(b""))
            batch = json.loads(messages[1]["content"])["items"]
            texts = {1: "Mở bảng điều khiển.", 2: "Chi phí là 8 đô la Mỹ.", 3: "Lưu thay đổi.",
                     4: "Đóng cửa sổ.", 5: "Chào buổi sáng."}
            return json.dumps({"items": [{"id": row["id"], "translation": texts[row["id"]]} for row in batch]})

        def local(groups, path, language, profile, topic, terms, progress, indices):
            self.assertEqual(indices, [1])
            return [{**groups[1], "translation": "Chi phí là 9 đô la Mỹ.", "method": "plain"}]

        data = cues("Open the dashboard.", "It costs 9 USD.", "Save changes.", "Close the window.", "Good morning.")
        config = resolve_config({"GEMINI_API_KEY": "x", "VIDFLOW_LLM_BATCH": "4", "VIDFLOW_LLM_PROOFREAD": "off"})
        with patch("narration.contextual_translation", side_effect=local):
            draft = draft_plan(data, [], {}, 20, "en", "provided_srt", None, lambda *a, **k: None,
                               normalizer=Normalizer(config, transport))
        self.assertEqual(models, ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.8-flash"])
        self.assertEqual([row["method"] for row in draft["rows"]], ["llm", "plain", "llm", "llm", "llm"])
        self.assertEqual(draft["translationSummary"]["localRows"], 1)

    def test_draft_corrects_technical_terms_and_flags_lost_roles(self):
        def transport(config, messages, json_mode):
            payload = json.loads(messages[1]["content"])
            self.assertEqual(payload["glossary"]["push code"], "đẩy mã nguồn")
            self.assertEqual(payload["glossary"]["code freeze"], "đóng băng mã nguồn")
            self.assertEqual(payload["glossary"]["agent orchestrator"], "công cụ điều phối AI agent")
            return json.dumps({"items": [
                {"id": 1, "translation": "Đừng nhấn mã nguồn lúc mã đóng băng."},
                {"id": 2, "translation": "Đây là một AI agent."},
                {"id": 3, "translation": "Công cụ này điều phối các tác nhân."},
            ]})

        def local(groups, path, language, profile, topic, terms, progress, indices):
            self.assertEqual(indices, [1])
            return [{**groups[1], "translation": "Đây là một AI agent.", "method": "plain"}]

        data = cues("Do not push code during a code freeze.", "This is an agent orchestrator.",
                    "This tool is an agent orchestrator.")
        config = resolve_config({"GEMINI_API_KEY": "example"})
        with patch("narration.contextual_translation", side_effect=local):
            draft = draft_plan(data, [], {}, 20, "en", "provided_srt", None, lambda *a, **k: None,
                               normalizer=Normalizer(config, transport))
        self.assertEqual(draft["rows"][0]["text"], "Đừng đẩy mã nguồn lúc đóng băng mã nguồn.")
        self.assertEqual(draft["rows"][1]["blockers"], ["Kiểm tra thuật ngữ: công cụ điều phối AI agent."])
        self.assertEqual(draft["rows"][2]["blockers"], [])
        self.assertEqual((draft["translationSummary"]["llmRows"], draft["translationSummary"]["localRows"]), (2, 1))


if __name__ == "__main__":
    unittest.main()
