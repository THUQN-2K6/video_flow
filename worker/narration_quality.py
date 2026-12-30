"""Conservative checks for source-linked narration."""

import re
from difflib import SequenceMatcher
from unicodedata import decimal


ENGLISH_WORDS = frozenset("a an and are at be been but by can could did do does for from had has have he her here him his how i if in is it its me my not of on or our she so that the their them then there these they this those to was we were what when where which who will with would you your".split())
ENGLISH_MARKERS = ENGLISH_WORDS - set("a an at be by can do in me on so to".split())
NUMBERS_EN = {word: i for i, word in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split())}
NUMBERS_VI = {word: i for i, word in enumerate("không một hai ba bốn năm sáu bảy tám chín mười".split())}
NUMBERS_VI.update({"tư": 4, "lăm": 5, "mốt": 1, "mươi": 10})
CLOCK_PERIODS_VI = {"sáng", "chiều", "tối", "đêm"}
EN_CLOCK = re.compile(r"(?<![\d:.])\b(1[0-2]|0?[1-9])(?:\s*[:.]\s*([0-5]\d))?\s*([ap])\s*\.?\s*m\b\.?", re.I)
EN_AMBIGUOUS_CLOCK = re.compile(r"\b(?:1[0-2]|0?[1-9])\s*[:.]\s*\d\s*[ap]\s*\.?\s*m\b", re.I)
VI_CLOCK = re.compile(r"\b([01]?\d|2[0-3])\s*(?:[:h.]\s*([0-5]\d)|giờ(?:\s+([0-5]?\d))?)\s*(?:giờ|phút)?\s*(?:(sáng|chiều|tối|đêm)\b)?", re.I)
WEEKDAYS = {
    "monday": "thứ hai", "tuesday": "thứ ba", "wednesday": "thứ tư",
    "thursday": "thứ năm", "friday": "thứ sáu", "saturday": "thứ bảy", "sunday": "chủ nhật",
}
VI_NEGATION = re.compile(r"\b(?:không|chưa|cấm|chẳng|đừng|từ chối|từ chối cho phép)\b", re.I)
EN_NEGATION = re.compile(r"\b(?:not|never|cannot|\w+n['’]t)\b", re.I)
EN_PRONOUN_ONE = re.compile(
    r"\b(?:one\s+of|the\s+only\s+one|(?:this|that|which|another|each|every|no|some|any|the|my|your|our|their|good|bad|new|old|big|small|next|last|first|other)\s+one"
    r"|(?:ask(?:s|ed|ing)?|tell(?:s|ing)?|told|instruct(?:s|ed|ing)?)\s+one(?=\s+to\b))\b",
    re.I,
)
EN_CONDITION = re.compile(r"\b(?:if|unless|only if|as long as|provided that)\b", re.I)
VI_CONDITION = re.compile(r"\b(?:nếu|khi|trừ|miễn|với điều kiện|chỉ cần|giả sử)\b", re.I)


def words(text):
    return re.findall(r"[^\W_]+", text.casefold())


VI_DIACRITIC = re.compile(r"[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]", re.I)


def untranslated(source, translation, source_language, target_language):
    if source_language == target_language or not translation.strip():
        return False
    left, right = words(source), words(translation)
    if source_language == "en" and target_language == "vi":
        match = SequenceMatcher(None, left, right, autojunk=False)
        if any(size >= 4 and sum(word in ENGLISH_MARKERS for word in right[j:j + size]) >= 2
               for _, j, size in match.get_matching_blocks()):
            return True
        if (len(right) >= 4 and not VI_DIACRITIC.search(translation)
                and match.ratio() >= 0.85 and any(word in ENGLISH_WORDS for word in right)):
            return True
        return False
    if target_language == "vi" and source_language in {"zh", "ja", "ko", "ru", "ar", "th", "hi"}:
        # Keep short source labels and proper names in translated lines.
        if len(right) >= 4 and left == right:
            return True
    if source_language in {"zh", "ja", "th"} and left == right:
        return len(re.findall(r"[^\x00-\x7f]", "".join(left))) >= 12
    return len(right) >= 6 and left == right


def clocks_en(text):
    return {(int(hour) % 12 + (12 if period.lower() == "p" else 0), int(minute or 0))
            for hour, minute, period in EN_CLOCK.findall(text)}


def clocks_vi(text):
    times = set()
    for hour, minutes_colon, minutes_word, period in VI_CLOCK.findall(text):
        hour = int(hour)
        if period.casefold() in CLOCK_PERIODS_VI and hour <= 12:
            hour = hour % 12 + (12 if period.casefold() in {"chiều", "tối"} else 0)
        times.add((hour, int(minutes_colon or minutes_word or 0)))
    return times


def numeric_values(text, language):
    text = (EN_CLOCK if language == "en" else VI_CLOCK).sub(" ", text)
    values = {int(value) for value in re.findall(r"\b\d+\b", text)}
    if language == "en":
        return values | {NUMBERS_EN[word] for word in words(EN_PRONOUN_ONE.sub(" ", text)) if word in NUMBERS_EN}
    tokens = words(re.sub(r"\bthứ\s+(?:hai|ba|tư|năm|sáu|bảy)\b", " ", text, flags=re.I))
    for i, word in enumerate(tokens):
        if word not in NUMBERS_VI:
            continue
        number = NUMBERS_VI[word]
        # Support the common tens used in narration, including “mười lăm” and “hai mươi”.
        if word in {"mười", "mươi"}:
            tens = NUMBERS_VI.get(tokens[i - 1], 1) if word == "mươi" and i else 1
            unit = NUMBERS_VI.get(tokens[i + 1], 0) if i + 1 < len(tokens) else 0
            values.add(tens * 10 + unit)
        values.add(number)
    return values


def digit_sequences(text):
    return {"".join(str(decimal(char)) for char in number).lstrip("0") or "0"
            for number in re.findall(r"\d+", text)}


def findings(source, text, source_language, target_language):
    """Return reasons that require a person to confirm the draft."""
    if not text.strip() or re.search(r"<unk>|</?b>", text, re.I):
        return ["Bản dịch thiếu lời hoặc còn ký hiệu của mô hình."]
    issues = []
    if untranslated(source, text, source_language, target_language):
        issues.append("Còn cụm từ nguyên văn trong ngôn ngữ nguồn.")
    if source_language == "en" and target_language == "vi":
        if EN_AMBIGUOUS_CLOCK.search(source):
            issues.append("Cách ghi giờ trong lời nguồn chưa rõ. Đối chiếu âm thanh hoặc chữ trên hình.")
        if not clocks_en(source) <= clocks_vi(text):
            issues.append("Giờ hoặc buổi sáng/chiều khác lời nguồn.")
        if not numeric_values(source, "en") <= numeric_values(text, "vi"):
            issues.append("Đối chiếu số liệu với nguồn.")
        if any(re.search(rf"\b{key}\b", source, re.I) and value not in text.casefold()
               for key, value in WEEKDAYS.items()):
            issues.append("Đối chiếu ngày trong tuần với nguồn.")
        if EN_NEGATION.search(source) and not VI_NEGATION.search(text):
            issues.append("Đối chiếu ý phủ định với nguồn.")
        if not EN_NEGATION.search(source) and re.search(r"\b(?:can|could|may|allows?)\b", source, re.I) and re.search(r"\b(?:không thể|không được|không cho phép|cấm)\b", text, re.I):
            issues.append("Bản dịch có thể đã đổi ý cho phép thành phủ định.")
        if re.search(r"\bunless\b", source, re.I) and not re.search(r"\btrừ khi\b|\bnếu\b[^.!?]*\bkhông\b", text, re.I):
            issues.append("Kiểm tra chiều của điều kiện “trừ khi”.")
        if EN_CONDITION.search(source) and not VI_CONDITION.search(text):
            issues.append("Đối chiếu điều kiện với nguồn.")
    elif source_language != target_language and not digit_sequences(source) <= digit_sequences(text):
        issues.append("Đối chiếu số liệu với nguồn.")
    return issues


def validate_review(rows, draft):
    """Block a copied source passage even when a review request was submitted."""
    for index, row in enumerate(rows, 1):
        for key in ("text", "short", "spoken"):
            text = row.get(key, "")
            if text and (re.search(r"<unk>|</?b>", text, re.I) or untranslated(
                    row["source"], text, draft["sourceLanguage"], draft["targetLanguage"])):
                raise ValueError(f"Đoạn {index} còn lời nguyên văn hoặc ký hiệu lỗi. Hãy kiểm tra lời dẫn, câu rút gọn và cách đọc.")
