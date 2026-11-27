import base64
import os
import tempfile
import unittest
from pathlib import Path

from backend.speech import SpeechError, SpeechService


class Provider:
    def __init__(self):
        self.calls = []
        self.available = True

    async def voices(self):
        if not self.available:
            raise RuntimeError("Offline")
        return [
            {"ShortName": v, "Locale": "en-US", "Gender": "Female"}
            for v in ("Voice-A", "Voice-B")
        ]

    async def chunks(self, text, voice, rate):
        if not self.available:
            raise RuntimeError("Offline")
        self.calls.append((text, voice, rate))
        yield b"ID3" + repr((text, voice, rate)).encode()


class SpeechTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.provider = Provider()
        self.service = SpeechService(self.directory.name, self.provider)

    async def asyncTearDown(self):
        self.directory.cleanup()

    async def test_audio_cache_survives_restart_and_keys_text_voice_and_rate(self):
        first = await self.service.synthesize("Hello", "Voice-A", 0)
        self.assertEqual(first, await self.service.synthesize("Hello", "Voice-A", 0))
        other_voice = await self.service.synthesize("Hello", "Voice-B", 0)
        slower = await self.service.synthesize("Hello", "Voice-A", -15)
        other_text = await self.service.synthesize("Hello!", "Voice-A", 0)
        self.assertEqual(len(self.provider.calls), 4)
        self.assertEqual(
            len({v["data"] for v in (first, other_voice, slower, other_text)}), 4
        )
        self.provider.available = False
        reopened = SpeechService(self.directory.name, self.provider)
        self.assertEqual(first, await reopened.synthesize("Hello", "Voice-A", 0))
        self.assertTrue(base64.b64decode(first["data"]).startswith(b"ID3"))

    async def test_unknown_voice_bad_rates_and_empty_text_are_rejected(self):
        for text, voice, rate in [
            ("", "Voice-A", 0),
            ("x" * 2001, "Voice-A", 0),
            ("Hello", "Voice-A", 51),
            ("Hello", "Voice-A", True),
            ("Hello", "Missing", 0),
        ]:
            with self.assertRaises(SpeechError):
                await self.service.synthesize(text, voice, rate)
        self.assertEqual(self.provider.calls, [])

    async def test_stale_voice_catalog_is_available_during_provider_outage(self):
        voices = await self.service.voices()
        os.utime(Path(self.directory.name) / "voices.json", (0, 0))
        self.provider.available = False
        self.assertEqual(voices, await self.service.voices())
        with self.assertRaises(RuntimeError):
            await self.service.synthesize("Hello", "Voice-A", 0)
        self.assertEqual(list(Path(self.directory.name).glob("*.mp3")), [])
