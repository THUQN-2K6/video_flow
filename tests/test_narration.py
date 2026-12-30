import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "worker"))

from narration import (
    accepted_short_line,
    apply_glossary,
    draft_plan,
    group_source,
    grounded_review,
    normalize_asr_text,
    profile_for,
    preserves_identifiers,
    proofread_narration,
    punctuate,
    shorten,
    source_captions,
    split_caption_chunks,
    split_long_cues,
    spoken_form,
    write_captions,
)
from narration_quality import findings, validate_review
from worker import build_asr_hints, recover_speech, timed_cues


class NarrationTests(unittest.TestCase):
    def setUp(self):
        self.profile = profile_for("vi")
        self.terms = self.profile["terms"]

    def test_word_timing_exposes_a_gap_for_speech_recovery(self):
        segment = SimpleNamespace(text="First. Last.", avg_logprob=-.3, words=[
            SimpleNamespace(start=0, end=1, word=" First."),
            SimpleNamespace(start=8, end=9, word=" Last."),
        ])
        cues = timed_cues(segment, 10, 10, 19)
        self.assertEqual([cue["text"] for cue in cues], ["First.", "Last."])
        self.assertLess(cues[0]["end"], 12)
        self.assertGreater(cues[1]["start"], 17)

        spoken = SimpleNamespace(start=.2, end=2.1, text="The missing sentence.",
                                 avg_logprob=-.4, no_speech_prob=.1, compression_ratio=1, words=[])
        recognizer = Mock()
        recognizer.transcribe.side_effect = [(iter([spoken]), None), (iter([]), None)]
        with patch("faster_whisper.vad.get_speech_timestamps", return_value=[
            {"start": 2 * 16000, "end": 5 * 16000},
            {"start": 6 * 16000, "end": 8 * 16000},
        ]):
            recovered, unresolved = recover_speech(recognizer, [0] * (9 * 16000), cues, 10, 10, 19, "en")
        self.assertEqual(len(recovered), 1)
        self.assertEqual(recovered[0]["asrRetry"], "recovered")
        self.assertAlmostEqual(recovered[0]["start"], 12.2)
        self.assertEqual(len(unresolved), 1)
        self.assertEqual(unresolved[0]["start"], 16)
        self.assertLess(unresolved[0]["end"], cues[1]["start"] + .01)

    def test_shorter_suggestion_preserves_negation_and_numbers(self):
        text = "In my own personal opinion, we should not remove the 3 backups."
        row = {"text": text, "source": text, "context": ""}
        shorter = "In my opinion, we should not remove the 3 backups."
        self.assertEqual(accepted_short_line(shorter, row, "en", "en", []), shorter)
        self.assertEqual(accepted_short_line(shorter.replace("3", "2"), row, "en", "en", []), "")
        self.assertEqual(accepted_short_line(shorter.replace(" not", ""), row, "en", "en", []), "")

    def test_automatic_shorter_line_requires_semantic_review(self):
        before = "In my own personal opinion, we should not remove the 3 backups."
        shorter = "In my opinion, we should not remove the 3 backups."
        for issue in (None, {"issue": "omission", "sourceQuote": "the 3 backups"}):
            client = Mock(config={"provider": "test", "batch": 4}, model="test")
            client.ask.side_effect = [
                {"items": [{"id": 1, "text": before, "review": None, "short": shorter}]},
                {"items": [{"id": 1, "text": shorter, "review": issue}]},
            ]
            rows = [{"id": 1, "text": before, "source": before, "seconds": 1, "context": ""}]
            proofread_narration(rows, client, "en", profile_for("en"), "QA", [], lambda *args, **kwargs: None)
            self.assertEqual(client.ask.call_count, 2)
            self.assertEqual(rows[0].get("suggestedShort"), shorter if issue is None else None)

    def test_technical_glossary_and_literal_context(self):
        self.assertEqual(
            apply_glossary("Luôn luôn trên đại lý.", "Always-on agent", self.terms),
            "AI agent luôn sẵn sàng.",
        )

        self.assertEqual(
            apply_glossary("Hộp đăng ký sự kiện có một dòng.", "Event inbox has one row.", self.terms),
            "Hàng đợi sự kiện có một dòng.",
        )
        self.assertEqual(
            apply_glossary("Nó sẽ đốt cháy sau này.", "It will fire later.", self.terms, "The timer schedules this."),
            "Nó sẽ kích hoạt khi đến giờ.",
        )
        self.assertEqual(
            apply_glossary("Nó sẽ đốt cháy sau này.", "It will fire later.", self.terms, "The wood is dry."),
            "Nó sẽ đốt cháy sau này.",
        )

    def test_thinking_glossary_preserves_the_psychology_context(self):
        self.assertEqual(apply_glossary(
            "Tiếp theo là ẩn náu vô thức, rồi đến kiến thức đột ngột.",
            "Followed by unconscious incubation, followed by sudden insight.", self.terms),
            "Tiếp theo là ủ ý tưởng trong tiềm thức, rồi đến ý tưởng bất chợt lóe lên.")
        self.assertEqual(apply_glossary(
            "Ông viết An Essay on the Psychology of Invention.", "He wrote An Essay on the Psychology of Invention.", self.terms),
            "Ông viết Tiểu luận về tâm lý học phát minh.")

    def test_source_references_and_scene_boundary(self):
        raw = [{"id": 1, "start": 3, "end": 4, "text": "Your answer becomes"},
               {"id": 2, "start": 4, "end": 5, "text": "a new event."}]
        self.assertEqual(group_source(raw)[0]["sourceIds"], [1, 2])
        self.assertEqual(len(group_source(raw, [4])), 2)

    def test_permission_sequence_and_pronunciation(self):
        saved = "Nếu phải xin quyền, AI agent tạm dừng. Nhận phản hồi rồi chạy tiếp. Không bỏ qua bước này."
        self.assertEqual(shorten(saved, self.profile), saved)
        self.assertIn("ây ai ây giần", spoken_form(saved, self.profile))
        self.assertEqual(spoken_form("Claude Duet", self.profile), "clót đu ét")
        self.assertEqual(spoken_form("18:56", self.profile), "18 giờ 56")

    def test_vietnamese_technical_readings_use_whole_terms(self):
        text = "Backend, back-end và front end dùng REST APIs, JSON và SDK. Ai gọi apiClient?"
        hints = [{"term": "Backend", "reading": "bách"}, {"term": "apiClient", "reading": "ây pi ai clai ần"}]
        self.assertEqual(
            spoken_form(text, self.profile, hints),
            "béc en, béc en và phờ rân ten dùng rét ây pi ai, chây sần và ét đi cây. Ai gọi ây pi ai clai ần?",
        )
        self.assertEqual(spoken_form("Ai gọi apiClient?", self.profile), "Ai gọi apiClient?")
        self.assertEqual(spoken_form(text, profile_for("en")), text)

    def test_backend_design_pattern_keeps_the_technical_meaning(self):
        raw = [{"start": 0, "end": 2, "text": "Đây là một Backend Design Pattern."}]
        draft = draft_plan(raw, [], {}, 3, "vi", "provided_srt", None, lambda *a, **k: None)
        row = draft["rows"][0]
        self.assertEqual(row["text"], "Đây là một mẫu thiết kế backend.")
        self.assertEqual(spoken_form(row["text"], self.profile), "Đây là một mẫu thiết kế béc en.")

        options = {"glossary": [{"source": "Backend Design Pattern", "target": "mẫu kiến trúc backend"}]}
        custom = draft_plan(raw, [], options, 3, "vi", "provided_srt", None, lambda *a, **k: None)
        self.assertEqual(custom["rows"][0]["text"], "Đây là một mẫu kiến trúc backend.")

    def test_supplied_caption_keeps_source_milliseconds(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "source.srt")
            path.write_text("1\n00:00:01,250 --> 00:00:03,150\n<i>Event inbox</i>\n", encoding="utf-8")
            self.assertEqual(source_captions(path, 3), [{"start": 1.25, "end": 3, "text": "Event inbox"}])

    def test_webvtt_with_settings(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "source.vtt")
            path.write_text("WEBVTT\n\n00:01.250 --> 00:03.150 align:start\n<c>Hello</c>\n", encoding="utf-8")
            self.assertEqual(source_captions(path, 4), [{"start": 1.25, "end": 3.15, "text": "Hello"}])

    def test_clock_and_weekday(self):
        source = "Every Friday at 6:56 p.m. and at 1.30 p.m."
        self.assertEqual(findings(source, "Thứ Sáu lúc 18:56 và 13 giờ 30.", "en", "vi"), [])
        self.assertIn("Giờ hoặc buổi sáng/chiều khác lời nguồn.",
                      findings(source, "Thứ Sáu lúc 18:56 và 1.30 giờ sáng.", "en", "vi"))
        self.assertIn("Cách ghi giờ trong lời nguồn chưa rõ. Đối chiếu âm thanh hoặc chữ trên hình.",
                      findings("Run at 6.5pm.", "Chạy lúc 17:00.", "en", "vi"))

    def test_counts_and_permission_condition(self):
        source = "Unless you approve, it won't schedule five meetings."
        edited = "Trừ khi bạn đồng ý, hệ thống sẽ không xếp lịch năm cuộc họp."
        self.assertEqual(findings(source, edited, "en", "vi"), [])
        self.assertTrue(findings(source, "Nếu bạn đồng ý, hệ thống sẽ lên lịch nhiều cuộc họp.", "en", "vi"))
        self.assertTrue(findings("We could combine this with the router.",
                                 "Chúng ta không thể kết hợp với bộ điều phối.", "en", "vi"))

    def test_rejects_source_surviving_inside_a_mixed_draft(self):
        source = "The event inbox will start the saved call and the same agent session will resume."
        text = "Hàng đợi gọi lại thao tác. The same agent session will resume."
        self.assertTrue(findings(source, text, "en", "vi"))
        with self.assertRaisesRegex(ValueError, "Đoạn 1"):
            validate_review([{"source": source, "text": text}], {"sourceLanguage": "en", "targetLanguage": "vi"})
        self.assertEqual(findings("Use Claude Duet and GitHub.", "Dùng Claude Duet và GitHub.", "en", "vi"), [])

    def test_improved_terminology_asr_and_punctuation(self):
        self.assertEqual(
            normalize_asr_text("When we choose Auto, Clawed uses play in mode with in Tropic.",
                               self.profile["asrCorrections"], "Build Your FIRST AI Agent in Claude Code"),
            "When we choose Auto, Claude uses plan mode with Anthropic.",
        )
        self.assertEqual(
            apply_glossary("Hơn 150 AI agent AI với hộp nhanh và danh sách để làm.",
                           "Over 150 AI agents with a prompt box and a to-do list.", self.terms),
            "Hơn 150 AI agent với ô nhập lệnh và danh sách việc cần làm.",
        )
        self.assertEqual(
            apply_glossary("Nó có con đường bảo vệ an ninh mạnh.",
                           "It has strong safety guard rails.", self.terms, "Claude auto mode"),
            "Nó có hàng rào an toàn mạnh.",
        )
        self.assertEqual(punctuate("Tôi nhớ nghĩ đến bản thân mình,", "vi"), "Tôi nhớ nghĩ đến bản thân mình.")

    def test_untranslated_short_english_and_pronoun_one(self):
        self.assertTrue(findings("A AI agent is different.", "A AI agent is different.", "en", "vi"))
        self.assertEqual(findings("This one looks really good.", "Cái này trông rất ổn.", "en", "vi"), [])
        self.assertEqual(findings("Each one runs in its own Docker sandbox. So tell one to check the project.",
                                  "Mỗi tác nhân chạy trong sandbox Docker riêng. Bảo tác nhân kiểm tra dự án.",
                                  "en", "vi"), [])
        self.assertIn("Đối chiếu số liệu với nguồn.",
                      findings("Tell one story and ask one to verify it.", "Kể chuyện rồi nhờ người đó xác minh.",
                               "en", "vi"))
        self.assertEqual(findings("This is the only one we haven't covered.",
                                  "Đây là phần duy nhất chúng ta chưa nói tới.", "en", "vi"), [])
        self.assertEqual(apply_glossary("Phá vỡ mọi thứ thành các điều kiện đơn giản.",
                                        "Break things down into simple terms.", self.terms), "Giải thích cho dễ hiểu.")

    def test_group_source_keeps_lowercase_negation_continuation(self):
        raw = [
            {"id": 1, "start": 0.0, "end": 7.5, "text": "It blocks anything risky. So what that means is that it's not"},
            {"id": 2, "start": 7.6, "end": 13.0, "text": "going to ask for permission every five seconds."},
        ]
        grouped = group_source(raw)
        self.assertEqual(len(grouped), 1)
        self.assertEqual(grouped[0]["sourceIds"], [1, 2])

    def test_smart_vietnamese_caption_splitting(self):
        text = "Vì vậy tôi đã hợp tác với Anthropic người đang tài trợ cho video này và tôi rất hào hứng về điều này."
        chunks = split_caption_chunks(text, 44)
        self.assertEqual(len(chunks), 2)
        for chunk in chunks:
            lines = chunk.split("\n")
            self.assertLessEqual(len(lines), 2)
            for line in lines:
                self.assertLessEqual(len(line), 44)
        self.assertTrue(any("hào hứng" in chunk for chunk in chunks))

        text2 = "Nhưng khi chọn chế độ tự động, Claude sẽ tự động chấp thuận những điều an toàn, và sau đó sẽ chặn bất cứ thứ gì nguy hiểm."
        chunks2 = split_caption_chunks(text2, 44)
        self.assertTrue(any("an toàn" in chunk for chunk in chunks2))

    def test_asr_hints_exclude_the_inferred_video_title(self):
        hints, prompt = build_asr_hints({"topic": "An automatically fetched title", "inferredTopic": True,
                                         "glossary": [{"source": "Hadamard", "target": "Hadamard"}]})
        self.assertEqual((hints, prompt), ("Hadamard", ""))

    def test_build_asr_hints_includes_topic_and_glossary(self):
        hints, prompt = build_asr_hints({
            "topic": "Build Your FIRST AI Agent in Claude Code.",
            "glossary": [{"source": "Anthropic", "target": "Anthropic"}],
        })
        self.assertIn("Anthropic", hints)
        self.assertIn("Claude Code", hints)
        self.assertIn("Claude Code", prompt)

    def test_split_long_cues_prevents_30s_truncation(self):
        long_cue = [{
            "start": 175.1,
            "end": 205.1,
            "text": (
                "But when we select Auto, Claude is going to automatically approve the things that it knows is safe, "
                "and then it's going to block anything that it deems risky. "
                "So what that means is that it's not going to ask for permission every 5 seconds, "
                "but it also has really strong safety guard rails in place. "
                "Now there is one thing you should do first if this is the first time that you've ever made an AI agent. "
                "If you've never used Claude before, it doesn't know anything about you yet."
            ),
        }]
        parts = split_long_cues(long_cue)
        self.assertGreaterEqual(len(parts), 3)
        self.assertAlmostEqual(parts[0]["start"], 175.1, places=3)
        self.assertAlmostEqual(parts[-1]["end"], 205.1, places=3)
        self.assertIn("doesn't know anything about you yet.", parts[-1]["text"])
        for part in parts:
            self.assertLessEqual(len(part["text"]), 240)

    def test_proofreading_keeps_pronunciations_out_of_subtitles_and_protects_numbers(self):
        class Client:
            config = {"provider": "test", "scope": "off", "translate": False, "proofread": True, "batch": 4}
            model = "test-model"

            def ask(self, payload, prompt):
                if payload["locale"] != "fr-FR":
                    raise AssertionError(payload)
                return {"items": [
                    {"id": 1, "text": "Bonjour GitHub.", "pronunciations": [
                        {"term": "GitHub", "reading": "guite heub"}, {"term": "Absente", "reading": "a"}]},
                    {"id": 2, "text": "Il y a 9 projets.", "pronunciations": []},
                ]}

        raw = [{"start": 0, "end": 2, "text": "Bonjor GitHub."},
               {"start": 3, "end": 5, "text": "Il y a 8 projets."}]
        draft = draft_plan(raw, [], {"target": "fr"}, 6, "fr", "provided_srt", None,
                           lambda *a, **k: None, normalizer=Client())
        first, second = draft["rows"]
        self.assertEqual(first["text"], "Bonjour GitHub.")
        self.assertEqual(spoken_form(first["text"], profile_for("fr"), first["pronunciations"]), "Bonjour guite heub.")
        self.assertEqual(first["pronunciations"], [{"term": "GitHub", "reading": "guite heub"}])
        self.assertEqual(second["text"], "Il y a 8 projets.")
        self.assertEqual(draft["proofreading"]["correctedRows"], 1)

    def test_japanese_subtitles_wrap_and_keep_written_script(self):
        self.assertEqual(findings("Edit 10 subtitles.", "字幕を１０件編集します。", "en", "ja"), [])
        profile = profile_for("ja")
        text = "これは字幕の改行と時間を調べるための長い日本語のテスト文章です。" * 3
        chunks = split_caption_chunks(text, profile["captionWidth"], "ja")
        self.assertGreater(len(chunks), 1)
        self.assertEqual("".join(chunks).replace("\n", ""), text)
        self.assertTrue(all(len(line) <= profile["captionWidth"] for chunk in chunks for line in chunk.splitlines()))
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            rows = [{"label": "", "finalText": text, "speechStart": 1, "speechEnd": 7}]
            write_captions(rows, path, profile["captionWidth"], 16 / 9, profile)
            self.assertIn("MS Gothic", (path / "captions.ass").read_text("utf-8"))
            self.assertIn("これは字幕", (path / "vietnamese.vtt").read_text("utf-8"))

    def test_semantic_review_retries_only_cited_rows_and_keeps_the_source(self):
        class Client:
            config = {"provider": "test", "scope": "off", "translate": False, "proofread": True, "batch": 8}
            model = "test"
            calls = []

            def ask(self, payload, prompt):
                self.calls.append([row["id"] for row in payload["items"]])
                if len(self.calls) == 1:
                    issue = {"issue": "wrong_meaning", "sourceQuote": "Le fichier"}
                    return {"items": [
                        {"id": 1, "text": "Le fichier charge.", "review": issue},
                        {"id": 2, "text": "Il y a 8 éléments.", "review": {"issue": "addition", "sourceQuote": "absent"}},
                    ]}
                if len(self.calls) == 2:
                    return {"items": [{"id": 1, "text": "Le fichier se charge."}]}
                return {"items": [{"id": 1, "text": "Le fichier se charge.", "review": None}]}

        raw = [{"start": 0, "end": 2, "text": "Le fichier charge."},
               {"start": 3, "end": 5, "text": "Il y a 8 éléments."}]
        client = Client()
        draft = draft_plan(raw, [], {"target": "fr"}, 6, "fr", "provided_srt", None,
                           lambda *a, **k: None, normalizer=client)
        self.assertEqual(client.calls, [[1, 2], [1], [1]])
        self.assertEqual(draft["rows"][0]["text"], "Le fichier se charge.")
        self.assertEqual(draft["rows"][0]["source"], "Le fichier charge.")
        self.assertTrue(draft["rows"][0]["qualityReview"]["repaired"])
        self.assertEqual(draft["proofreading"]["repairedRows"], 1)
        self.assertIsNone(grounded_review({"review": {"issue": [], "sourceQuote": "abc"}}, "abc"))

    def test_semantic_repair_cannot_invent_domains_or_remove_written_names(self):
        self.assertFalse(preserves_identifiers("Try Waku.1 or Azure.", "Dùng Waku.1 hoặc Azure.",
                                               "Dùng Waku.ai hoặc Azure.", "vi"))
        self.assertFalse(preserves_identifiers("Try Waku.1 or Azure.", "Dùng Waku.1 hoặc Azure.",
                                               "Dùng Waku.1.", "vi"))
        self.assertTrue(preserves_identifiers("The router opens a ticket.", "Router mở một vé.",
                                              "Bộ định tuyến mở một yêu cầu.", "vi"))


if __name__ == "__main__":
    unittest.main()
