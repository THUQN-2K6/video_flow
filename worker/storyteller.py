"""AI visual voiceover & editable demo script builder for silent/unvoiced videos.

Additive module: does not alter the existing speech-recognition & translation pipeline.
"""

import base64
import json
import re
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

from asr_normalizer import (
    GEMINI_BASE_URL,
    LLMClient,
    LLMUnavailable,
    UNAVAILABLE_STATUSES,
    load_env_file,
    parse_reply,
    resolve_config,
)
from narration import COMPACT_LANGUAGES, SENTENCE_SPLIT, needs_shorter_line, polish_vietnamese, profile_for

STORY_STYLES = {
    "storytelling": "Kể chuyện / Tâm sự nghề TikTok",
    "showcase": "Giới thiệu quy trình & Thành quả",
    "review": "Review & Trải nghiệm thực tế",
    "educational": "Thuyết minh kiến thức / Hướng dẫn",
    "humorous": "Vui vẻ / Dí dỏm bắt trend",
}

STYLE_GUIDES = {
    "storytelling": (
        "Giọng kể chuyện đời thường, gần gũi như tâm sự làm nghề trên TikTok. "
        "Câu đầu tạo sự tò mò (hook tự nhiên), các câu giữa kể hành trình tỉ mỉ theo cảnh quay, "
        "câu cuối ấm áp và gợi cảm xúc về thành quả."
    ),
    "showcase": (
        "Giọng giới thiệu cuốn hút, làm nổi bật sự thay đổi qua từng công đoạn, "
        "nhấn mạnh độ chi tiết, chất lượng và vẻ đẹp của thành quả cuối video."
    ),
    "review": (
        "Giọng chia sẻ trải nghiệm chân thực, tự nhiên, nhận xét khách quan các điểm ấn tượng "
        "nhìn thấy trong từng phân cảnh."
    ),
    "educational": (
        "Giọng thuyết minh rõ ràng, mạch lạc, giải thích từng bước hoặc thông tin hữu ích "
        "khớp với hành động diễn ra trên màn hình."
    ),
    "humorous": (
        "Giọng vui vẻ, dí dỏm, trẻ trung kiểu TikTok nhưng lịch sự, duyên dáng và bám sát hình ảnh."
    ),
}

VOICEOVER_SYSTEM_PROMPT = """Bạn là biên kịch thuyết minh video ngắn chuyên nghiệp (TikTok, Reels, YouTube Shorts).
Video nguồn KHÔNG có lời thoại. Nhiệm vụ của bạn là viết lời dẫn thuyết minh cho giọng đọc AI khớp chính xác với từng phân cảnh thời gian trong `slots` (và ảnh khung hình đính kèm nếu có).

QUY TẮC BẮT BUỘC:
1. Viết bằng ngôn ngữ `target_language` (theo vùng `target_locale`). Với tiếng Việt, dùng văn nói tự nhiên, mượt mà, giàu hình ảnh, dễ nghe khi đọc thành tiếng, không dùng ký hiệu markdown, emoji hay ngoặc kép thừa.
2. Bám sát phong cách `style_guide`, chủ đề `topic`, gợi ý `story_prompt` và diễn biến thực tế trong ảnh khung hình của từng đoạn (nếu được cung cấp).
3. KIỂM SOÁT ĐỘ DÀI CHẶT CHẼ THEO THỜI LƯỢNG:
   - Mỗi đoạn `id` có thời lượng `seconds` giây, mức từ mục tiêu `target_words` và trần tối đa `max_words`.
   - TUYỆT ĐỐI không viết vượt quá `max_words` để giọng đọc AI đọc thong thả, tự nhiên, không bị tua nhanh.
   - Cung cấp thêm `short` là phiên bản rút gọn hơn khoảng 15-25% (giữ nguyên ý chính) để dự phòng căn nhịp.
4. Mạch nội dung liền lạc từ đoạn đầu đến đoạn cuối (Mở đầu thu hút -> Diễn biến/Chi tiết -> Hoàn thiện/Kết thúc), không lặp ý sáo rỗng.
5. Cung cấp `sceneNote` ngắn gọn (dưới 90 ký tự) mô tả cảnh hoặc ý chính của phân đoạn đó để người dùng dễ đối chiếu khi chỉnh sửa.
6. Chỉ trả về JSON hợp lệ theo đúng mẫu:
{"items":[{"id":1,"sceneNote":"Mô tả ngắn phân cảnh","text":"Lời thuyết minh chính thức","short":"Lời rút gọn dự phòng"}]}
Giữ nguyên chính xác số lượng phần tử và thứ tự `id` trong `slots`."""


def _word_rate(language):
    if language in COMPACT_LANGUAGES:
        return 4.8, 6.2
    if language == "vi":
        return 2.8, 3.5
    return 2.4, 3.1


def _slot_role(index, total):
    if total == 1:
        return "Trọn vẹn video"
    if index == 0:
        return "Mở đầu thu hút (Hook)"
    if index == total - 1:
        return "Thành quả & Lời kết"
    if index == 1 and total >= 4:
        return "Bối cảnh & Bắt đầu"
    if index == total - 2 and total >= 5:
        return "Hoàn thiện điểm nhấn"
    return f"Diễn biến cảnh {index + 1}"


def build_scene_slots(duration, cuts=()):
    """Partition video duration into comfortable, scene-aligned narration windows."""
    duration = max(0.5, float(duration))
    if duration <= 4.2:
        start = 0.1 if duration > 1.2 else 0.0
        end = max(start + 0.35, duration - (0.1 if duration > 1.2 else 0.0))
        return [{"id": 1, "start": round(start, 3), "end": round(end, 3)}]

    lead = 0.2 if duration >= 3.0 else 0.0
    tail = max(lead + 1.0, duration - (0.18 if duration >= 4.0 else 0.0))
    min_seg = 3.2 if duration >= 10 else 2.2
    ideal_seg = 5.6 if duration <= 90 else 6.8
    max_seg = 8.2 if duration <= 90 else 9.6
    pause = 0.28

    valid_cuts = sorted({round(float(c), 3) for c in cuts if lead + min_seg <= float(c) <= tail - min_seg})
    boundaries = [lead, *valid_cuts, tail]

    merged = [boundaries[0]]
    for point in boundaries[1:]:
        if point - merged[-1] < min_seg and point < tail:
            continue
        merged.append(point)
    if len(merged) >= 3 and merged[-1] - merged[-2] < min_seg * 0.85:
        merged.pop(-2)

    raw_spans = []
    for left, right in zip(merged, merged[1:]):
        span = right - left
        if span <= max_seg:
            raw_spans.append((left, right))
        else:
            parts = max(2, round(span / ideal_seg))
            step = span / parts
            for idx in range(parts):
                raw_spans.append((left + idx * step, left + (idx + 1) * step))

    # Cap excessive slot count on very long videos while keeping comfortable windows
    while len(raw_spans) > 48:
        paired = []
        idx = 0
        while idx < len(raw_spans):
            if idx + 1 < len(raw_spans) and raw_spans[idx + 1][1] - raw_spans[idx][0] <= max_seg * 1.45:
                paired.append((raw_spans[idx][0], raw_spans[idx + 1][1]))
                idx += 2
            else:
                paired.append(raw_spans[idx])
                idx += 1
        if len(paired) == len(raw_spans):
            break
        raw_spans = paired

    slots = []
    total = len(raw_spans)
    for idx, (left, right) in enumerate(raw_spans):
        end = right - (pause if idx + 1 < total and right - left > pause + 0.8 else 0.0)
        if end - left >= 0.4:
            slots.append({
                "id": len(slots) + 1,
                "start": round(left, 3),
                "end": round(end, 3),
            })
    for idx, slot in enumerate(slots):
        slot["seconds"] = round(slot["end"] - slot["start"], 3)
        slot["role"] = _slot_role(idx, len(slots))
    return slots


def _trim_to_budget(text, seconds, language):
    text = " ".join(str(text or "").split()).strip()
    if not text:
        return ""
    return polish_vietnamese(text) if language == "vi" else text


VI_DEMO_LIBRARY = {
    "storytelling": {
        "single": "Đôi khi những điều đẹp đẽ nhất lại bắt đầu từ sự tĩnh lặng và đôi bàn tay kiên nhẫn chăm chút từng chi tiết về {topic}.",
        "hook": "Nhiều bạn hỏi để hoàn thiện {topic} như thế này thì bắt đầu từ đâu, cùng mình xem hết quá trình nhé.",
        "setup": "Lúc mới bắt tay vào làm, mọi thứ nhìn còn rất đơn giản nhưng khâu chuẩn bị luôn cần sự kỹ lưỡng nhất.",
        "middles": [
            "Từng công đoạn nhỏ đều được chăm chút chậm rãi, nhìn vậy thôi chứ phải tập trung cao độ ở từng chi tiết.",
            "Khúc này là lúc hình hài bắt đầu hiện rõ dần, càng làm càng thấy cuốn theo từng đường nét.",
            "Mỗi bước chuyển tiếp đều cần căn chỉnh hài hòa để tổng thể lên màu và chiều sâu tự nhiên nhất.",
            "Làm nghề này vui nhất là khoảnh khắc thấy ý tưởng ban đầu dần bước ra đời thực ngay trước mắt.",
        ],
        "climax": "Giờ thì thêm những nét nhấn nhá cuối cùng để mọi chi tiết trở nên sống động và có hồn hơn.",
        "outro": "Và đây là thành quả sau bao tâm huyết, mọi người chấm mấy điểm cho màn hoàn thiện này?",
    },
    "showcase": {
        "single": "Cận cảnh quá trình thực hiện và hoàn thiện {topic} với độ tỉ mỉ cao trong từng chi tiết.",
        "hook": "Cùng theo dõi toàn bộ quá trình biến đổi ấn tượng của {topic} chỉ trong ít phút ngắn ngủi.",
        "setup": "Bước đầu tiên là định hình bố cục tổng thể để đảm bảo mọi tỷ lệ đều cân đối và chuẩn xác.",
        "middles": [
            "Tiếp theo là triển khai các lớp chi tiết chính với kỹ thuật xử lý gọn gàng và đồng đều.",
            "Ở góc máy gần hơn, có thể thấy rõ độ sắc nét và sự chăm chút trên từng bề mặt.",
            "Các mảng khối được kết nối mượt mà giúp không gian trở nên nổi bật và có chiều sâu hơn hẳn.",
            "Từng chi tiết nhỏ tiếp tục được tinh chỉnh kỹ trước khi bước sang công đoạn hoàn thiện.",
        ],
        "climax": "Công đoạn hoàn thiện cuối cùng giúp tổng thể đạt độ chỉn chu và hài hòa cao nhất.",
        "outro": "Thành quả hoàn chỉnh đã sẵn sàng, hãy để lại nhận xét nếu bạn muốn tham khảo thêm mẫu tương tự nhé.",
    },
    "review": {
        "single": "Trải nghiệm thực tế {topic}: nhìn tận mắt từng chi tiết mới thấy hết điểm đáng giá.",
        "hook": "Hôm nay cùng mình xem thực tế {topic} có gì đặc biệt mà được nhiều người quan tâm đến vậy.",
        "setup": "Ấn tượng đầu tiên ngay khi quan sát là cách bố trí rất gọn gàng và tạo cảm giác chỉn chu.",
        "middles": [
            "Đi sâu vào chi tiết mới thấy độ hoàn thiện thực tế nhìn bên ngoài còn ưng ý hơn trên ảnh.",
            "Điểm mình đánh giá cao nhất ở đoạn này là sự mượt mà và tỉ mỉ trong từng thao tác.",
            "Màu sắc và chất liệu lên hình rất tự nhiên, giữ được nét hài hòa khi nhìn ở nhiều góc độ.",
            "Nếu để ý kỹ phần chuyển tiếp này, bạn sẽ thấy sự khác biệt rõ rệt về chất lượng xử lý.",
        ],
        "climax": "Tổng thể khi ghép mọi yếu tố lại với nhau mang đến trải nghiệm rất trọn vẹn và thuyết phục.",
        "outro": "Theo bạn thì kết quả thực tế như thế này đã đủ ấn tượng chưa, bình luận chia sẻ cảm nhận nhé.",
    },
    "educational": {
        "single": "Hướng dẫn quan sát trực quan quy trình {topic} dễ hiểu và rõ ràng qua từng bước.",
        "hook": "Để thực hiện {topic} đạt hiệu quả tốt nhất, chúng ta cần đi theo một quy trình rõ ràng từng bước.",
        "setup": "Trước hết, hãy chuẩn bị nền tảng thật chuẩn xác để các bước xử lý phía sau không bị lệch bố cục.",
        "middles": [
            "Ở giai đoạn tiếp theo, hãy ưu tiên xử lý các mảng chính trước rồi mới đi dần vào chi tiết nhỏ.",
            "Lưu ý giữ nhịp thao tác đều tay để các lớp chi tiết liên kết tự nhiên và bền vững.",
            "Khi phần khung đã ổn định, ta bắt đầu tăng dần độ tương phản và làm rõ điểm nhấn trung tâm.",
            "Cách làm tuần tự từ tổng thể đến chi tiết giúp tiết kiệm thời gian mà vẫn kiểm soát tốt chất lượng.",
        ],
        "climax": "Bước kiểm tra cuối cùng giúp rà soát và cân chỉnh lại các chi tiết chưa đồng đều.",
        "outro": "Chỉ cần nắm vững đúng trình tự này, thành quả cuối cùng sẽ rất sắc nét và đúng ý muốn.",
    },
    "humorous": {
        "single": "Nhìn vậy thôi chứ đằng sau {topic} là cả một bầu trời kiên nhẫn đó mọi người ơi.",
        "hook": "Khúc đầu nhìn tưởng đơn giản, ai ngờ bắt tay vào làm {topic} mới thấy thử thách lòng kiên nhẫn cỡ nào.",
        "setup": "Ban đầu nhìn còn hơi trống trải một chút, nhưng đừng vội lướt qua kẻo bỏ lỡ màn lột xác phía sau nha.",
        "middles": [
            "Đoạn này nhìn tua nhanh mượt vậy thôi chứ ở ngoài là nín thở căn từng chút một luôn đó.",
            "Bắt đầu ra dáng rồi nè, tới khúc này là tinh thần lên cao hẳn, quên luôn cả mỏi tay.",
            "Thêm vài đường quyền tỉ mỉ nữa là nhìn khác bọt ngay so với lúc mới bắt đầu.",
            "Ai bảo làm nhanh là dễ đâu, từng chi tiết nhỏ đều phải dỗ dành kỹ lắm mới chịu vào phom.",
        ],
        "climax": "Chuẩn bị tới khoảnh khắc mong chờ nhất rồi, chỉnh nhẹ thêm chút xíu nữa là chuẩn bài.",
        "outro": "Ta đa, màn biến hình hoàn tất rồi nè, uy tín luôn chứ không làm mọi người thất vọng đúng không!",
    },
}

EN_DEMO_LIBRARY = {
    "storytelling": {
        "single": "Every meaningful creation begins in quiet focus, shaping {topic} one careful detail at a time.",
        "hook": "Many people ask how {topic} comes together from scratch, so let us watch the full journey.",
        "setup": "At the very beginning everything looks simple, yet careful preparation sets the entire foundation.",
        "middles": [
            "Step by step, steady hands bring out the structure and rhythm of the work.",
            "Right here you can see the main form emerging clearly with every careful movement.",
            "Balancing proportions and subtle details makes the whole scene come alive naturally.",
            "The best part of the craft is watching an idea gradually turn into reality right in front of you.",
        ],
        "climax": "Now a few finishing touches add depth, warmth, and character to every corner.",
        "outro": "And here is the completed result after all that dedication. Let me know what you think!",
    },
}


def _fit_demo_sentence(sentence, seconds, language):
    """Adapt demo sentence length so short 2-3s slots never feel overcrowded."""
    _, max_rate = _word_rate(language)
    budget = max(5, int(round(seconds * max_rate)))
    words = sentence.split()
    if len(words) <= budget:
        return _trim_to_budget(sentence, seconds, language)
    clauses = [part.strip(" ,;") for part in re.split(r"[,;–—]", sentence) if part.strip(" ,;")]
    if clauses and len(clauses[0].split()) <= budget:
        acc = clauses[0]
        for extra in clauses[1:]:
            if len((acc + ", " + extra).split()) <= budget:
                acc = f"{acc}, {extra}"
            else:
                break
        return _trim_to_budget(acc + ".", seconds, language)
    trimmed = " ".join(words[:budget]).rstrip(" ,;.") + "."
    return _trim_to_budget(trimmed, seconds, language)


def generate_demo_script_for_slots(slots, topic="", style="storytelling", language="vi"):
    """Create a realistic, editable demo script fitted to the exact scene slots."""
    clean_topic = " ".join(str(topic or "").split()).strip(" .,-_|")
    if not clean_topic or clean_topic.lower() in {"video từ máy", "uploaded.video"}:
        topic_label = "tác phẩm tâm huyết này" if language == "vi" else "this creative project"
    else:
        topic_label = clean_topic[:72]

    if language == "vi":
        pack = VI_DEMO_LIBRARY.get(style) or VI_DEMO_LIBRARY["storytelling"]
    else:
        pack = EN_DEMO_LIBRARY["storytelling"]

    total = len(slots)
    results = []
    middle_idx = 0
    for idx, slot in enumerate(slots):
        if total == 1:
            raw = pack["single"].format(topic=topic_label)
        elif idx == 0:
            raw = pack["hook"].format(topic=topic_label)
        elif idx == total - 1:
            raw = pack["outro"].format(topic=topic_label)
        elif idx == 1 and total >= 4:
            raw = pack["setup"].format(topic=topic_label)
        elif idx == total - 2 and total >= 5:
            raw = pack["climax"].format(topic=topic_label)
        else:
            middles = pack["middles"]
            raw = middles[middle_idx % len(middles)].format(topic=topic_label)
            middle_idx += 1
        fitted = _fit_demo_sentence(raw, slot["seconds"], language)
        short = _fit_demo_sentence(fitted, max(1.5, slot["seconds"] * 0.78), language)
        results.append({
            "id": slot["id"],
            "start": slot["start"],
            "end": slot["end"],
            "sceneNote": f"{slot['role']} · Bản mẫu gợi ý (có thể sửa tự do)",
            "text": fitted,
            "short": short if short != fitted else "",
        })
    return results


def build_all_demo_templates(slots, topic="", language="vi"):
    """Pre-compute demo script variants across styles so users can switch styles in Review UI."""
    templates = {}
    for style_key, label in STORY_STYLES.items():
        items = generate_demo_script_for_slots(slots, topic=topic, style=style_key, language=language)
        templates[style_key] = {
            "label": label,
            "rows": items,
        }
    return templates


def map_user_script_to_slots(script_text, slots, language="vi"):
    """Distribute user-provided lines or paragraph sentences across video timeline slots."""
    raw_lines = [line.strip() for line in re.split(r"\r?\n+", str(script_text or "").strip()) if line.strip()]
    units = []
    for line in raw_lines:
        cleaned = re.sub(r"^\s*(?:[-*•]+|\d+[.)])\s*", "", line).strip()
        if not cleaned:
            continue
        if len(raw_lines) == 1:
            parts = [part.strip() for part in SENTENCE_SPLIT.split(cleaned) if part.strip()]
            units.extend(parts or [cleaned])
        else:
            units.append(cleaned)
    if not units:
        return None

    # If user gave fewer lines than slots, adjust slots to match the user's line count proportionally!
    count = len(units)
    first_start = slots[0]["start"]
    last_end = slots[-1]["end"]
    span = max(0.5, last_end - first_start)
    pause = 0.25 if count > 1 else 0.0

    if count == len(slots):
        mapped_slots = slots
    else:
        weights = [max(4, len(unit)) for unit in units]
        total_weight = sum(weights)
        usable = max(0.4 * count, span - pause * (count - 1))
        cursor = first_start
        mapped_slots = []
        for idx, weight in enumerate(weights):
            seg_len = usable * weight / total_weight
            end = last_end if idx == count - 1 else min(last_end, cursor + seg_len)
            mapped_slots.append({
                "id": idx + 1,
                "start": round(cursor, 3),
                "end": round(max(cursor + 0.35, end), 3),
                "seconds": round(max(0.35, end - cursor), 3),
                "role": _slot_role(idx, count),
            })
            cursor = round(end + pause, 3)

    rows = []
    for slot, text in zip(mapped_slots, units):
        clean = _trim_to_budget(text, slot["seconds"], language)
        rows.append({
            "id": slot["id"],
            "start": slot["start"],
            "end": slot["end"],
            "sceneNote": f"{slot['role']} · Kịch bản bạn đã nhập",
            "text": clean,
            "short": "",
        })
    return rows


def _gemini_multimodal_request(config, model, system_prompt, payload, frame_paths):
    """Call Gemini native generateContent with both scene keyframes (JPEG) and structured slot metadata."""
    url = f"{config['base_url']}/models/{quote(model, safe='')}:generateContent"
    headers = {"Content-Type": "application/json", "x-goog-api-key": config["api_key"]}
    parts = []
    for item in frame_paths:
        slot_id, img_path = item["id"], item["path"]
        if img_path and img_path.is_file() and img_path.stat().st_size <= 512 * 1024:
            encoded = base64.b64encode(img_path.read_bytes()).decode("ascii")
            parts.append({"text": f"Khung hình đại diện cho phân đoạn id={slot_id} ({item['start']}s - {item['end']}s):"})
            parts.append({"inlineData": {"mimeType": "image/jpeg", "data": encoded}})
    parts.append({"text": json.dumps(payload, ensure_ascii=False, separators=(",", ":"))})

    generation = {"maxOutputTokens": 8192, "responseMimeType": "application/json"}
    if model.startswith(("gemini-3", "gemini-4")):
        generation["thinkingConfig"] = {"thinkingLevel": "low"}
    elif model in {"gemini-2.5-flash", "gemini-2.5-flash-lite"}:
        generation["thinkingConfig"] = {"thinkingBudget": 0}

    body = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": generation,
    }
    request = Request(url, data=json.dumps(body, ensure_ascii=False).encode("utf-8"), headers=headers, method="POST")
    with urlopen(request, timeout=max(30, config.get("timeout", 30))) as response:
        reply = json.loads(response.read().decode("utf-8"))
    usage = reply.get("usageMetadata")
    candidate = (reply.get("candidates") or [{}])[0]
    if candidate.get("finishReason") != "STOP":
        raise ValueError("incomplete_vision_reply")
    text = "".join(part.get("text", "") for part in candidate.get("content", {}).get("parts", []) if not part.get("thought"))
    return parse_reply(text), usage


def generate_ai_voiceover(config, slots, options, profile, frame_paths=()):
    """Generate scene-aware narration using Gemini Multimodal Vision (or configured OpenAI-compatible LLM)."""
    language = profile["language"]
    target_rate, max_rate = _word_rate(language)
    style = options.get("storyStyle") if options.get("storyStyle") in STORY_STYLES else "storytelling"
    topic = " ".join(str(options.get("topic") or "").split()).strip()[:160]
    story_prompt = " ".join(str(options.get("storyPrompt") or "").split()).strip()[:600]
    draft_script = " ".join(str(options.get("storyScript") or "").split()).strip()[:1800]

    payload = {
        "target_language": language,
        "target_locale": profile["locale"],
        "topic": topic,
        "story_prompt": story_prompt,
        "user_draft_notes": draft_script,
        "style": STORY_STYLES[style],
        "style_guide": STYLE_GUIDES[style],
        "glossary": {entry["source"]: entry["target"] for entry in options.get("glossary", [])[:20]},
        "slots": [
            {
                "id": slot["id"],
                "start": slot["start"],
                "end": slot["end"],
                "seconds": slot["seconds"],
                "role": slot["role"],
                "target_words": max(4, round(slot["seconds"] * target_rate)),
                "max_words": max(6, round(slot["seconds"] * max_rate)),
            }
            for slot in slots
        ],
    }

    native_gemini = config["provider"] == "gemini" and config["base_url"] == GEMINI_BASE_URL
    usage_report = {}
    reply = None
    used_model = None
    used_vision = False

    if native_gemini:
        for model in config.get("models", (config["model"],)):
            try:
                reply, usage = _gemini_multimodal_request(config, model, VOICEOVER_SYSTEM_PROMPT, payload, frame_paths)
                used_model = model
                used_vision = any(item.get("path") and item["path"].is_file() for item in frame_paths)
                if isinstance(usage, dict):
                    usage_report[model] = {
                        "attempts": 1,
                        "errors": 0,
                        "usageReports": 1,
                        "inputTokens": usage.get("promptTokenCount", 0) or 0,
                        "outputTokens": usage.get("candidatesTokenCount", 0) or 0,
                        "reasoningTokens": usage.get("thoughtsTokenCount", 0) or 0,
                    }
                break
            except HTTPError as error:
                error.close()
                if error.code == 401 or error.code not in UNAVAILABLE_STATUSES:
                    break
            except (OSError, ValueError, KeyError, TypeError):
                continue
    else:
        client = LLMClient(config)
        try:
            reply = client.ask(payload, VOICEOVER_SYSTEM_PROMPT)
            used_model = client.model
            usage_report = client.usage
        except (LLMUnavailable, ValueError, KeyError, TypeError):
            reply = None

    items = reply.get("items") if isinstance(reply, dict) else None
    if (not isinstance(items, list)
            or [item.get("id") for item in items if isinstance(item, dict)] != [slot["id"] for slot in slots]):
        return None, None, usage_report

    rows = []
    for slot, item in zip(slots, items):
        text = item.get("text")
        if not isinstance(text, str) or not text.strip():
            return None, None, usage_report
        clean = _trim_to_budget(text, slot["seconds"], language)
        raw_short = item.get("short")
        short = _trim_to_budget(raw_short, slot["seconds"], language) if isinstance(raw_short, str) and raw_short.strip() else ""
        if len(short) >= len(clean):
            short = ""
        note = " ".join(str(item.get("sceneNote") or slot["role"]).split()).strip()[:120]
        rows.append({
            "id": slot["id"],
            "start": slot["start"],
            "end": slot["end"],
            "sceneNote": note or slot["role"],
            "text": clean,
            "short": short,
        })
    meta = {
        "provider": config["provider"],
        "models": [used_model] if used_model else [],
        "llmRows": len(rows),
        "localRows": 0,
        "visionFrames": sum(1 for item in frame_paths if item.get("path") and item["path"].is_file()) if used_vision else 0,
        "method": "ai_vision" if used_vision else "ai_script",
    }
    return rows, meta, usage_report


def prepare_voiceover_draft(work, options, duration, cuts, progress, project_root=None):
    """Build a complete draft.json for silent/unvoiced videos with AI script + editable demo templates."""
    profile = profile_for(options.get("target", "vi"), options.get("voice"))
    target = profile["language"]
    style = options.get("storyStyle") if options.get("storyStyle") in STORY_STYLES else "storytelling"
    topic = " ".join(str(options.get("topic") or "").split()).strip() or "Video thuyết minh AI"
    story_prompt = " ".join(str(options.get("storyPrompt") or "").split()).strip()
    story_script = str(options.get("storyScript") or "").strip()
    use_ai_polish = options.get("aiPolish", True) is not False

    progress("transcribing", 38, detectedLanguage=target)
    slots = build_scene_slots(duration, cuts)
    demo_templates = build_all_demo_templates(slots, topic=story_prompt or topic, language=target)

    frames_dir = work / "frames"
    frame_paths = []
    if frames_dir.is_dir():
        jpgs = sorted(frames_dir.glob("frame_*.jpg"))
        if jpgs:
            for idx, slot in enumerate(slots):
                pick = jpgs[min(len(jpgs) - 1, round(idx * (len(jpgs) - 1) / max(1, len(slots) - 1)))]
                frame_paths.append({"id": slot["id"], "start": slot["start"], "end": slot["end"], "path": pick})

    load_env_file(Path(project_root or Path(__file__).resolve().parent.parent) / ".env")
    config = resolve_config()

    progress("translating", 56, detectedLanguage=target)
    generated_rows = None
    summary = None
    usage = {}
    method = "demo_template"

    # 1) If user explicitly wrote multi-line script and disabled AI rewrite, map their exact script directly
    if story_script and not use_ai_polish:
        generated_rows = map_user_script_to_slots(story_script, slots, language=target)
        if generated_rows:
            method = "user_script"

    # 2) Try AI Vision / LLM Script Generation when configured (uses storyPrompt + optional storyScript notes + keyframes)
    if generated_rows is None and config is not None:
        generated_rows, summary, usage = generate_ai_voiceover(config, slots, options, profile, frame_paths)
        if generated_rows:
            method = summary["method"]

    # 3) If AI was unavailable/unconfigured and user provided script text, map user's script cleanly to timeline
    if generated_rows is None and story_script:
        generated_rows = map_user_script_to_slots(story_script, slots, language=target)
        if generated_rows:
            method = "user_script"

    # 4) Fallback to rich scene-matched Demo Template so user always gets an editable draft immediately
    if generated_rows is None:
        generated_rows = demo_templates[style]["rows"]
        method = "demo_template"

    rows = []
    for item in generated_rows:
        seconds = max(0.35, item["end"] - item["start"])
        warnings = []
        if needs_shorter_line(item["text"], seconds, target) and not item.get("short"):
            warnings.append("Lời dẫn hơi dài so với cảnh này. Bạn có thể rút gọn nhẹ để giọng đọc thong thả hơn.")
        rows.append({
            "id": len(rows) + 1,
            "start": item["start"],
            "end": item["end"],
            "source": item.get("sceneNote") or f"Phân cảnh {len(rows) + 1}",
            "rawSource": "",
            "sourceIds": [],
            "translation": item["text"],
            "method": method,
            "text": item["text"],
            "short": item.get("short", ""),
            "spoken": "",
            "label": "",
            "warnings": warnings,
            "blockers": [],
            "pronunciations": [],
        })
        if item.get("short"):
            rows[-1]["suggestedShort"] = item["short"]

    progress("proofreading", 68, detectedLanguage=target)
    draft = {
        "version": 1,
        "narrationMode": "voiceover",
        "storyStyle": style,
        "storyStyleLabel": STORY_STYLES[style],
        "storyPrompt": story_prompt,
        "topic": topic,
        "glossary": options.get("glossary", []),
        "sourceLanguage": target,
        "targetLanguage": target,
        "voice": profile["voiceId"],
        "targetLocale": profile["locale"],
        "sourceMethod": method,
        "duration": duration,
        "sourceCues": [],
        "proofreading": None,
        "cuts": cuts,
        "rows": rows,
        "demoTemplates": demo_templates,
        "normalization": None,
        "translationSummary": summary,
        "quality": {
            "flaggedRows": 0,
            "unmappedSourceIds": [],
            "speechReview": [],
        },
    }
    if usage:
        draft["llmUsage"] = usage
    return draft
