"""Offline provider inside the real speech subprocess/cache implementation."""

import asyncio
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from backend import speech  # noqa: E402


class OfflineProvider:
    async def voices(self):
        return [
            {
                "ShortName": voice,
                "FriendlyName": voice,
                "Locale": locale,
                "Gender": gender,
            }
            for voice, locale, gender in [
                ("en-US-AvaNeural", "en-US", "Female"),
                ("en-US-AndrewNeural", "en-US", "Male"),
                ("en-GB-SoniaNeural", "en-GB", "Female"),
            ]
        ]

    async def chunks(self, text, voice, rate):
        if text.startswith("Speech unavailable"):
            raise RuntimeError("Provider failure fixture")
        if text.startswith("Slow speech"):
            cache = Path(os.environ["MNEMO_SPEECH_CACHE"])
            (cache / "paused").write_text("")
            while not (cache / "release").exists():
                await asyncio.sleep(0.01)
        yield Path(__file__).with_name("speech.mp3").read_bytes()
        yield b"TAG" + f"{voice}:{rate}".encode()[:125].ljust(125, b"\0")


speech.EdgeProvider = OfflineProvider
speech.main()
