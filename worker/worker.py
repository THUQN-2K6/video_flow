"""Local speech recognition, translation and timed speech synthesis."""

import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from shutil import copyfileobj
from tempfile import NamedTemporaryFile
from time import perf_counter, sleep
from urllib.parse import quote
from urllib.request import urlopen

from asr_normalizer import from_environment, guard
from narration import (
    LANGUAGES, SOURCE_SAMPLE_RATE, _synthesize_edge_mp3, _synthesize_edge_pcm, draft_plan, profile_for, read_json,
    render_plan, source_captions, write_burned_captions, write_json,
)


WHISPER = ("Systran/faster-whisper-base", "ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66")
M2M = ("gn64/M2M100_418M_CTranslate2", "18e406c615ef2991fa74d53734bf66b0a6b10cb4")
PIPER = ("rhasspy/piper-voices", "5ec43b186ef915a195d3ddbcfd9916e76c503c3f")


def download_model(models, repo, folder, remote):
    name, revision = repo
    target = models / folder / Path(remote).name
    if target.is_file() and target.stat().st_size:
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    url = f"https://huggingface.co/{name}/resolve/{revision}/{quote(remote)}?download=true&vidflow=1"
    for attempt in range(3):
        partial = None
        try:
            print(f"Downloading {folder}/{target.name}", flush=True)
            with urlopen(url, timeout=60) as response:
                if response.status != 200:
                    raise OSError(f"Unexpected download status {response.status}")
                with NamedTemporaryFile(dir=target.parent, prefix=target.name + "-", suffix=".part", delete=False) as stream:
                    partial = Path(stream.name)
                    copyfileobj(response, stream, length=1024 * 1024)
                    length = response.headers.get("Content-Length")
                    if stream.tell() == 0 or (length and stream.tell() != int(length)):
                        raise OSError("Incomplete model download")
            partial.replace(target)
            return
        except OSError:
            if attempt == 2:
                raise
            sleep(2 ** attempt)
        finally:
            if partial is not None:
                partial.unlink(missing_ok=True)


def setup(models):
    voice_path = profile_for("vi")["voicePath"]
    files = [
        (WHISPER, "whisper", name)
        for name in ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt")
    ] + [
        (M2M, "translation", name)
        for name in ("config.json", "model.bin", "sentencepiece.bpe.model", "shared_vocabulary.json")
    ] + [
        (PIPER, "voice", remote)
        for remote in (voice_path, voice_path + ".json")
    ]

    def download(item):
        download_model(models, *item)

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(download, files))
    models.joinpath("ready").write_text("1\n", encoding="utf-8")
    print("VidFlow media models are ready.", flush=True)


def progress(stage, percent, **details):
    print(json.dumps(dict(stage=stage, progress=percent, **details)), flush=True)


def build_asr_hints(options):
    parts = []
    seen = set()

    def add(value):
        clean = " ".join(str(value or "").split()).strip(" ,.;:-")
        if clean and clean.casefold() not in seen:
            seen.add(clean.casefold())
            parts.append(clean)

    for entry in options.get("glossary", []):
        add(entry.get("source"))
    topic = "" if options.get("inferredTopic") else " ".join(str(options.get("topic") or "").split()).strip()
    if topic:
        add(topic[:120])
    return ", ".join(parts)[:220], topic[:160]


def timed_cues(segment, offset, start, end):
    chunks = []
    for word in segment.words or ():
        if not chunks or word.start - chunks[-1][-1].end >= 1.25:
            chunks.append([])
        chunks[-1].append(word)
    cues = []
    for words in chunks:
        left = max(start, offset + words[0].start - .08)
        right = min(end, offset + words[-1].end + .1)
        text = "".join(word.word for word in words).strip()
        if text and right - left >= .075:
            cues.append({"start": left, "end": right, "text": text, "confidence": segment.avg_logprob})
    # Preserve the original text if word timing is absent or collapses to the boundary.
    if not cues or len(cues) != len(chunks):
        return [{"start": start, "end": end, "text": segment.text.strip(), "confidence": segment.avg_logprob}]
    return cues


def recover_speech(model, waveform, cues, offset, start, end, language):
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    rate = SOURCE_SAMPLE_RATE
    gaps = []
    left = start
    for cue in cues:
        if cue["start"] - left >= 1.5:
            gaps.append((left, min(cue["start"], end)))
        left = max(left, cue["end"])
    if end - left >= 1.5:
        gaps.append((left, end))
    if not gaps or not language:
        return [], []

    speech = get_speech_timestamps(waveform, VadOptions(threshold=.65, min_speech_duration_ms=420,
                                                      min_silence_duration_ms=700, speech_pad_ms=100,
                                                      max_speech_duration_s=18))
    candidates = []
    gap_index = 0
    for region in speech:
        region_start, region_end = (offset + region[key] / rate for key in ("start", "end"))
        while gap_index < len(gaps) and gaps[gap_index][1] <= region_start:
            gap_index += 1
        for index in range(gap_index, len(gaps)):
            gap_start, gap_end = gaps[index]
            if gap_start >= region_end:
                break
            first, last = max(gap_start, region_start), min(gap_end, region_end)
            if last - first >= 1.1:
                candidates.append((first, last))

    retry_budget = min(32, max(6, int((end - start) / 35)))
    recovered, unresolved = [], []
    for index, (first, last) in enumerate(sorted(candidates, key=lambda item: item[0] - item[1])):
        found = []
        if index < retry_budget:
            begin, finish = (round((value - offset) * rate) for value in (first, last))
            retry, _ = model.transcribe(waveform[begin:finish], language=language, beam_size=5, temperature=0,
                                       vad_filter=False, word_timestamps=True, condition_on_previous_text=False)
            chunk_offset = offset + begin / rate
            for segment in retry:
                if (not segment.text.strip() or segment.avg_logprob < -1.0 or segment.no_speech_prob >= .55
                        or segment.compression_ratio > 2.6):
                    continue
                left = max(first, chunk_offset + segment.start)
                right = min(last, chunk_offset + segment.end)
                if right - left >= .18:
                    found.extend(timed_cues(segment, chunk_offset, left, right))
        cursor = first
        for cue in found:
            if cue["start"] - cursor >= 1.5:
                unresolved.append({"start": cursor, "end": cue["start"]})
            cursor = max(cursor, cue["end"])
        if last - cursor >= (1.5 if found else 1.1):
            unresolved.append({"start": cursor, "end": last})
        recovered.extend({**cue, "asrRetry": "recovered"} for cue in found)
    return recovered, sorted(unresolved, key=lambda item: item["start"])


def transcribe(path, model_dir, source, duration, hints="", initial_prompt=""):
    import numpy as np
    from faster_whisper import WhisperModel

    model = WhisperModel(str(model_dir), device="cpu", compute_type="int8", cpu_threads=4)
    rate = SOURCE_SAMPLE_RATE
    window = 20 * 60 * rate
    overlap = 2 * rate
    frames = path.stat().st_size // 2
    language = None if source == "auto" else source
    cues = []
    speech_review = []
    last_progress = 28
    retries_left = min(48, max(4, 4 * ((frames + window - 1) // window)))
    with path.open("rb") as stream:
        for first in range(0, frames, window):
            stop = min(first + window, frames)
            padded_start = max(0, first - overlap)
            padded_end = min(stop + overlap, frames)
            stream.seek(padded_start * 2)
            waveform = np.fromfile(stream, dtype="<i2", count=padded_end - padded_start).astype(np.float32)
            waveform /= 32768.0
            speech, info = model.transcribe(
                waveform, language=language, beam_size=5, vad_filter=True, condition_on_previous_text=False,
                word_timestamps=True, hotwords=hints or None, initial_prompt=initial_prompt or None,
            )
            language = info.language
            window_start = max(first / rate, cues[-1]["end"] if cues else 0)
            previous_end = window_start
            offset = padded_start / rate
            window_cues = []
            for segment in speech:
                text = segment.text.strip()
                midpoint = offset + (segment.start + segment.end) / 2
                start = max(previous_end, offset + segment.start)
                end = min(offset + segment.end, duration)
                # Each overlapping segment belongs to the window containing its midpoint.
                if not text or end <= start or not first / rate <= midpoint < stop / rate:
                    continue
                cue = {"start": start, "end": end, "text": text, "confidence": segment.avg_logprob}
                if (retries_left and .8 <= end - start <= 12 and segment.avg_logprob < -1.15
                        and segment.no_speech_prob < .60):
                    retries_left -= 1
                    cue["asrRetry"] = "kept"
                    chunk = waveform[round((start - offset) * rate):round((end - offset) * rate)]
                    if len(chunk):
                        peak = float(np.max(np.abs(chunk)))
                        gain = min(2, .5 / max(peak, .01))
                        boosted = chunk * max(1, gain)
                        retry, _ = model.transcribe(boosted, language=language, beam_size=5, temperature=0,
                                                   vad_filter=False, condition_on_previous_text=False,
                                                   hotwords=hints or None, initial_prompt=initial_prompt or None)
                        speech_retry = [item for item in retry if item.text.strip()]
                        candidate = " ".join(item.text.strip() for item in speech_retry)
                        score = min((item.avg_logprob for item in speech_retry), default=-10)
                        if (score >= max(-.9, cue["confidence"] + .25) and candidate != text
                                and all(item.no_speech_prob < .6 for item in speech_retry)
                                and not guard(text, candidate, language)):
                            cue.update(rawText=text, text=candidate, confidence=score, asrRetry="changed")
                if cue.get("asrRetry") == "changed":
                    window_cues.append(cue)
                else:
                    window_cues.extend({**cue, **part} for part in timed_cues(segment, offset, start, end))
                value = min(53, 28 + int(25 * end / duration))
                if value > last_progress:
                    progress("transcribing", value, detectedLanguage=language)
                    last_progress = value
            recovered, unresolved = recover_speech(model, waveform, window_cues, offset, window_start,
                                                   min(stop / rate, duration), language)
            speech_review.extend(unresolved)
            cues.extend(sorted(window_cues + recovered, key=lambda item: item["start"]))
    if not cues:
        raise ValueError("Không tìm thấy lời thoại rõ ràng trong video.")
    return language, cues, speech_review


def prepare(models, work, source, duration):
    clock = perf_counter()
    options = read_json(work / "options.json")
    if options.get("narrationMode") == "voiceover":
        from storyteller import prepare_voiceover_draft

        cuts_path = work / "cuts.txt"
        cuts = []
        if cuts_path.is_file():
            for line in cuts_path.read_text(encoding="utf-8").splitlines():
                if "pts_time:" in line:
                    cuts.append(float(line.split("pts_time:")[-1]))
        draft = prepare_voiceover_draft(work, options, duration, cuts, progress, Path(__file__).resolve().parent.parent)
        draft["sourceSeconds"] = 0.0
        draft["draftSeconds"] = perf_counter() - clock
        write_json(work / "draft.json", draft)
        return
    caption_file = next((work / name for name in ("source.srt", "source.vtt", "embedded.srt")
                         if (work / name).is_file()), None)
    progress("transcribing", 28)
    cues = None
    speech_review = []
    if caption_file is not None:
        embedded = caption_file.name == "embedded.srt"
        try:
            candidates = source_captions(caption_file, duration)
        except ValueError:
            if not embedded:
                raise
        else:
            # A short tagged caption track may cover only an intro or a single scene.
            if not embedded or (candidates[0]["start"] <= duration * .15 and max(cue["end"] for cue in candidates) >= duration * .8):
                language, cues = options.get("captionLanguage", source), candidates
                method = "embedded_srt" if embedded else f"provided_{caption_file.suffix[1:]}"
    if cues is None:
        hints, initial_prompt = build_asr_hints(options)
        language, cues, speech_review = transcribe(work / "source.pcm", models / "whisper", source, duration,
                                                    hints, initial_prompt)
        method = "whisper"
    asr_seconds = perf_counter() - clock
    cuts_path = work / "cuts.txt"
    cuts = []
    if cuts_path.is_file():
        for line in cuts_path.read_text(encoding="utf-8").splitlines():
            if "pts_time:" in line:
                cuts.append(float(line.split("pts_time:")[-1]))
    normalizer = from_environment(Path(__file__).resolve().parent.parent)
    draft = draft_plan(cues, cuts, options, duration, language, method, models / "translation", progress,
                       normalizer=normalizer)
    if not draft["rows"]:
        raise ValueError("Không tạo được các cụm lời thoại hợp lệ.")
    draft["sourceSeconds"] = asr_seconds
    draft["draftSeconds"] = perf_counter() - clock - asr_seconds
    if method == "whisper":
        draft["asrRetry"] = {"attempted": sum("asrRetry" in cue for cue in cues),
                             "changed": sum(cue.get("asrRetry") == "changed" for cue in cues),
                             "recovered": sum(cue.get("asrRetry") == "recovered" for cue in cues)}
        draft["quality"]["speechReview"] = speech_review
    if normalizer is not None:
        draft["llmUsage"] = normalizer.usage
    write_json(work / "draft.json", draft)


def render(models, work, ffmpeg, audio_mode="mix", caption_aspect=None):
    review = work / "approved.json"
    approval = read_json(review) if review.is_file() else None
    approved = approval["rows"] if isinstance(approval, dict) else approval
    gaps = approval.get("unresolvedSpeech", []) if isinstance(approval, dict) else []
    keep_source = isinstance(approval, dict) and approval.get("gapAction") == "keep-source"
    draft = read_json(work / "draft.json")
    profile = profile_for(draft["targetLanguage"], draft.get("voice"))
    if profile.get("engine") != "edge":
        remote = profile["voicePath"]
        voice_files = (remote, remote + ".json")
        if any(not (models / "voice" / Path(name).name).is_file() for name in voice_files):
            progress("loading_voice", 71)
            try:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    list(pool.map(lambda name: download_model(models, PIPER, "voice", name), voice_files))
            except OSError as error:
                raise ValueError("Không tải được giọng đọc đã chọn. Hãy kiểm tra kết nối mạng và thử lại.") from error
    try:
        render_plan(draft, approved, work, models, ffmpeg, progress, mix_original=audio_mode == "mix" or keep_source,
                    caption_aspect=float(caption_aspect) if caption_aspect else None,
                    unresolved_speech=gaps, keep_source_for_gaps=keep_source)
    except ImportError as error:
        raise ValueError("Thiếu thư viện giọng đọc. Chạy npm run setup:media để cập nhật mô hình.") from error


VOICE_GREETINGS_VI = {
    "vi/vi_VN/vais1000/medium": "Xin chào mọi người, mình là Thanh Mai. Rất vui được đồng hành lồng tiếng rõ ràng cho video của bạn.",
    "vi/vi_VN/HoaiMyNeural/edge": "Xin chào mọi người, mình là Hoài My. Mình sẽ giúp video của bạn có giọng kể chuyện tự nhiên và cuốn hút nhé.",
    "vi/vi_VN/NamMinhNeural/edge": "Xin chào mọi người, mình là Nam Minh. Rất vui được đồng hành thuyết minh cho video của bạn hôm nay.",
    "vi/vi_VN/25hours_single/low": "Xin chào mọi người, mình là Ngọc Lan. Rất vui được đọc lời dẫn nhẹ nhàng cho video của bạn.",
}

VOICE_GREETING_TEMPLATES = {
    "vi": "Xin chào mọi người, mình là {name}. Rất vui được đồng hành lồng tiếng cho video của bạn.",
    "en": "Hello everyone, I am {name}. I would be happy to narrate your video today.",
    "zh": "大家好，我是{name}，很高兴为您的视频配音。",
    "ja": "皆さんこんにちは、{name}です。動画のナレーションを担当します。",
    "ko": "안녕하세요 여러분, 저는 {name}입니다. 영상 더빙을 도와드리겠습니다.",
    "es": "Hola a todos, soy {name}. Encantado de poner voz a tu video.",
    "fr": "Bonjour à tous, je suis {name}. Ravi de prêter ma voix à votre vidéo.",
    "de": "Hallo zusammen, ich bin {name} und vertone gerne Ihr Video.",
    "pt": "Olá a todos, eu sou {name} e terei prazer em narrar o seu vídeo.",
    "it": "Ciao a tutti, sono {name} e sarò felice di doppiare il tuo video.",
    "id": "Halo semuanya, saya {name}, siap mengisi suara untuk video Anda.",
    "ru": "Всем привет, меня зовут {name}. С радостью озвучу ваше видео.",
}


def voice_greeting_text(language, voice_id):
    if voice_id in VOICE_GREETINGS_VI:
        return VOICE_GREETINGS_VI[voice_id]
    label = LANGUAGES.get(language, {}).get("voices", {}).get(voice_id, "")
    speaker = label.split("·")[0].strip() or voice_id.split("/")[2]
    template = VOICE_GREETING_TEMPLATES.get(language)
    if template:
        return template.format(name=speaker)
    native = LANGUAGES.get(language, {}).get("native", language)
    return f"{speaker} — {native}."


def preview_voice(models, language, voice_id, destination, ffmpeg):
    import numpy as np
    import subprocess
    import wave

    profile = profile_for(language, voice_id or None)
    resolved_id = profile["voiceId"]
    text = voice_greeting_text(language, resolved_id)
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    want_mp3 = destination.suffix.lower() == ".mp3"

    if profile.get("engine") == "edge":
        try:
            mp3_bytes = _synthesize_edge_mp3(text, profile["edgeVoice"], retries=5)
        except Exception as error:
            raise ValueError("Dịch vụ giọng đọc AI Online đang bận. Hãy bấm nghe thử lại sau giây lát.") from error
        if want_mp3:
            with NamedTemporaryFile(dir=destination.parent, prefix=destination.stem + "-", suffix=".tmp.mp3", delete=False) as tmp:
                temp_path = Path(tmp.name)
                tmp.write(mp3_bytes)
            try:
                temp_path.replace(destination)
            finally:
                temp_path.unlink(missing_ok=True)
            return
        rate = 24000
        decoded = subprocess.run(
            [ffmpeg, "-v", "error", "-i", "pipe:0", "-f", "s16le", "-ar", str(rate), "-ac", "1", "pipe:1"],
            input=mp3_bytes, capture_output=True, check=True,
        )
        pcm = np.frombuffer(decoded.stdout, dtype="<i2")
    else:
        remote = profile["voicePath"]
        voice_files = (remote, remote + ".json")
        if any(not (models / "voice" / Path(name).name).is_file() for name in voice_files):
            try:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    list(pool.map(lambda name: download_model(models, PIPER, "voice", name), voice_files))
            except OSError as error:
                raise ValueError("Không tải được gói giọng đọc lần đầu. Hãy kiểm tra kết nối mạng.") from error
        from piper import PiperVoice, SynthesisConfig

        voice = PiperVoice.load(str(models / "voice" / profile["voice"]))
        config = SynthesisConfig(volume=.88, noise_scale=.5, noise_w_scale=.333)
        rate = voice.config.sample_rate
        chunks = [chunk.audio_int16_array for chunk in voice.synthesize(text, config) if len(chunk.audio_int16_array)]
        if not chunks:
            raise ValueError("Không tạo được mẫu âm thanh cho giọng đọc này.")
        pause = np.zeros(round(rate * 0.12), dtype="<i2")
        pcm = chunks[0] if len(chunks) == 1 else np.concatenate([piece for chunk in chunks for piece in (chunk, pause)])
        if want_mp3:
            encoded = subprocess.run(
                [ffmpeg, "-v", "error", "-f", "s16le", "-ar", str(rate), "-ac", "1", "-i", "pipe:0",
                 "-c:a", "libmp3lame", "-b:a", "64k", "-f", "mp3", "pipe:1"],
                input=pcm.astype("<i2", copy=False).tobytes(), capture_output=True, check=True,
            )
            with NamedTemporaryFile(dir=destination.parent, prefix=destination.stem + "-", suffix=".tmp.mp3", delete=False) as tmp:
                temp_path = Path(tmp.name)
                tmp.write(encoded.stdout)
            try:
                temp_path.replace(destination)
            finally:
                temp_path.unlink(missing_ok=True)
            return

    with NamedTemporaryFile(dir=destination.parent, prefix=destination.stem + "-", suffix=".tmp.wav", delete=False) as tmp:
        temp_path = Path(tmp.name)
    try:
        with wave.open(str(temp_path), "wb") as wav_out:
            wav_out.setnchannels(1)
            wav_out.setsampwidth(2)
            wav_out.setframerate(rate)
            wav_out.writeframes(pcm.astype("<i2", copy=False).tobytes())
        temp_path.replace(destination)
    finally:
        temp_path.unlink(missing_ok=True)


if __name__ == "__main__":
    action, folder, *arguments = sys.argv[1:]
    try:
        if action == "setup":
            setup(Path(folder))
        elif action == "draft":
            work_dir, source, duration = arguments
            prepare(Path(folder), Path(work_dir), source, float(duration))
        elif action == "render":
            work_dir, ffmpeg, *options = arguments
            render(Path(folder), Path(work_dir), ffmpeg, *options)
        elif action == "preview":
            language, voice_id, destination, ffmpeg = arguments
            preview_voice(Path(folder), language, voice_id, destination, ffmpeg)
        elif action == "captions":
            work_dir, duration, aspect, bottom_inset, output, *language = arguments
            work = Path(work_dir)
            cues = source_captions(work / "vietnamese.srt", float(duration))
            write_burned_captions(((cue["start"], cue["end"], cue["text"]) for cue in cues),
                                  work / output, float(aspect), float(bottom_inset),
                                  profile=profile_for(language[0] if language else "vi"))
    except ValueError as error:
        print(json.dumps({"error": str(error)}), flush=True)
        raise SystemExit(1) from error
