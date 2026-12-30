import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "worker"))

from narration import profile_for
from narration_quality import validate_review
from worker import preview_voice, voice_greeting_text
from storyteller import (
    STORY_STYLES,
    build_all_demo_templates,
    build_scene_slots,
    map_user_script_to_slots,
    prepare_voiceover_draft,
)


class StorytellerTests(unittest.TestCase):
    def test_default_piper_model_is_untouched_and_edge_voices_are_additive(self):
        default_vi = profile_for("vi")
        self.assertEqual(default_vi["voice"], "vi_VN-vais1000-medium.onnx")
        self.assertEqual(default_vi["engine"], "piper")

        hoai_my = profile_for("vi", "vi/vi_VN/HoaiMyNeural/edge")
        self.assertEqual(hoai_my["engine"], "edge")
        self.assertEqual(hoai_my["edgeVoice"], "vi-VN-HoaiMyNeural")

        nam_minh = profile_for("vi", "vi/vi_VN/NamMinhNeural/edge")
        self.assertEqual(nam_minh["engine"], "edge")
        self.assertEqual(nam_minh["edgeVoice"], "vi-VN-NamMinhNeural")

    def test_voice_greetings_introduce_each_persona_name(self):
        self.assertIn("mình là Thanh Mai", voice_greeting_text("vi", "vi/vi_VN/vais1000/medium"))
        self.assertIn("mình là Hoài My", voice_greeting_text("vi", "vi/vi_VN/HoaiMyNeural/edge"))
        self.assertIn("mình là Nam Minh", voice_greeting_text("vi", "vi/vi_VN/NamMinhNeural/edge"))
        self.assertIn("mình là Ngọc Lan", voice_greeting_text("vi", "vi/vi_VN/25hours_single/low"))
        self.assertIn("I am Jenny", voice_greeting_text("en", "en/en_US/JennyNeural/edge"))

        models_dir = Path(__file__).resolve().parent.parent / ".data" / "models"
        if (models_dir / "voice" / "vi_VN-vais1000-medium.onnx").is_file():
            with tempfile.TemporaryDirectory() as tmp:
                wav_path = Path(tmp) / "thanh-mai.wav"
                preview_voice(models_dir, "vi", "vi/vi_VN/vais1000/medium", wav_path, "ffmpeg")
                data = wav_path.read_bytes()
                self.assertTrue(data.startswith(b"RIFF"))
                self.assertGreater(len(data), 10_000)

    def test_scene_slots_are_monotonic_and_respect_cuts(self):
        slots = build_scene_slots(28.0, cuts=[5.2, 11.4, 19.0])
        self.assertGreaterEqual(len(slots), 4)
        previous_end = 0.0
        for slot in slots:
            self.assertGreaterEqual(slot["start"], previous_end)
            self.assertGreater(slot["end"], slot["start"])
            self.assertLessEqual(slot["end"], 28.0)
            previous_end = slot["end"]

    def test_demo_templates_cover_all_styles_and_pass_review_validation(self):
        slots = build_scene_slots(24.0, cuts=[6.0, 12.5, 18.0])
        templates = build_all_demo_templates(slots, topic="Vẽ tranh tường quán cà phê Nam Định", language="vi")
        self.assertEqual(set(templates.keys()), set(STORY_STYLES.keys()))
        for style, entry in templates.items():
            self.assertEqual(len(entry["rows"]), len(slots), style)
            self.assertTrue(all(row["text"].strip() for row in entry["rows"]))

    def test_user_script_mapping_preserves_custom_lines(self):
        slots = build_scene_slots(18.0)
        script = "Bức tường trắng trước khi bắt đầu.\nPhác thảo từng nét cọ đầu tiên.\nThành quả hoàn thiện sau hai ngày."
        mapped = map_user_script_to_slots(script, slots, language="vi")
        self.assertEqual(len(mapped), 3)
        self.assertIn("Bức tường trắng", mapped[0]["text"])
        self.assertIn("Thành quả hoàn thiện", mapped[2]["text"])
        self.assertLessEqual(mapped[-1]["end"], 18.0)

    def test_prepare_voiceover_draft_offline_demo_and_vision_ai(self):
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            frames = work / "frames"
            frames.mkdir()
            (frames / "frame_01.jpg").write_bytes(b"\xff\xd8\xff\xe0demojpeg")

            # 1. Offline / no API key falls back cleanly to editable demo template
            with patch("storyteller.resolve_config", return_value=None), patch("storyteller.load_env_file"):
                draft = prepare_voiceover_draft(
                    work,
                    {
                        "narrationMode": "voiceover",
                        "storyStyle": "storytelling",
                        "topic": "Vẽ tranh tường đồng quê",
                        "target": "vi",
                    },
                    16.0,
                    [5.0, 10.5],
                    lambda *a, **k: None,
                )
            self.assertEqual(draft["narrationMode"], "voiceover")
            self.assertEqual(draft["sourceMethod"], "demo_template")
            self.assertEqual(draft["sourceCues"], [])
            self.assertGreaterEqual(len(draft["rows"]), 3)
            self.assertIn("storytelling", draft["demoTemplates"])
            validate_review(draft["rows"], draft)

            # 2. Gemini Multimodal Vision path when API key is configured
            fake_config = {
                "provider": "gemini",
                "model": "gemini-4-hydrogen",
                "models": ("gemini-4-hydrogen",),
                "base_url": "https://generativelanguage.googleapis.com/v1beta",
                "api_key": "test-key",
                "timeout": 15,
                "batch": 12,
            }
            slot_count = len(draft["rows"])
            fake_reply = {
                "items": [
                    {
                        "id": idx + 1,
                        "sceneNote": f"Cảnh vẽ bước {idx + 1}",
                        "text": f"Lời bình AI nhìn khung hình cảnh {idx + 1} rất tự nhiên.",
                        "short": f"Lời bình gọn cảnh {idx + 1}.",
                    }
                    for idx in range(slot_count)
                ]
            }
            with (
                patch("storyteller.resolve_config", return_value=fake_config),
                patch("storyteller.load_env_file"),
                patch("storyteller._gemini_multimodal_request", return_value=(fake_reply, {"promptTokenCount": 120, "candidatesTokenCount": 45})),
            ):
                ai_draft = prepare_voiceover_draft(
                    work,
                    {
                        "narrationMode": "voiceover",
                        "storyStyle": "storytelling",
                        "storyPrompt": "Vẽ tranh tường Nam Định",
                        "target": "vi",
                    },
                    16.0,
                    [5.0, 10.5],
                    lambda *a, **k: None,
                )
            self.assertEqual(ai_draft["sourceMethod"], "ai_vision")
            self.assertEqual(ai_draft["translationSummary"]["visionFrames"], slot_count)
            self.assertTrue(ai_draft["rows"][0]["text"].startswith("Lời bình AI"))
            validate_review(ai_draft["rows"], ai_draft)


if __name__ == "__main__":
    unittest.main()

