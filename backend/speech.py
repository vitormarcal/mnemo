"""Bounded, independent TTS subprocess. Never opens an Anki collection."""

import asyncio
import base64
import hashlib
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path

import edge_tts

MAX_AUDIO = 10 * 1024 * 1024
VOICE_TTL = 86400
AUDIO_TTL = 7 * 86400


class SpeechError(Exception):
    def __init__(self, code, message, status=422):
        self.code, self.message, self.status = code, message, status
        super().__init__(message)


class EdgeProvider:
    async def voices(self):
        return await edge_tts.list_voices()

    async def chunks(self, text, voice, rate):
        async for chunk in edge_tts.Communicate(
            text,
            voice=voice,
            rate=f"{rate:+d}%",
            connect_timeout=10,
            receive_timeout=30,
        ).stream():
            if chunk["type"] == "audio":
                yield chunk["data"]


def atomic_write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(data)
            file.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


class SpeechService:
    def __init__(self, directory, provider=None):
        self.root = Path(directory)
        self.root.mkdir(parents=True, exist_ok=True)
        self.provider = provider or EdgeProvider()

    async def voices(self):
        path = self.root / "voices.json"
        cached = None
        try:
            cached = json.loads(path.read_text())
            if path.stat().st_mtime > time.time() - VOICE_TTL:
                return cached
        except (OSError, ValueError):
            pass
        try:
            voices = [
                {
                    "id": v["ShortName"],
                    "name": v.get("FriendlyName", v["ShortName"]),
                    "locale": v["Locale"],
                    "gender": v["Gender"],
                }
                for v in await self.provider.voices()
            ]
            voices.sort(key=lambda v: (v["locale"], v["id"]))
            if not voices:
                raise RuntimeError("Empty voice catalog")
            atomic_write(path, json.dumps(voices).encode())
            return voices
        except Exception:
            if cached:
                return cached
            raise

    async def synthesize(self, text, voice, rate=0):
        if (
            not isinstance(text, str)
            or not text.strip()
            or len(text) > 2000
            or any(ord(c) < 32 and c not in "\n\r\t" for c in text)
        ):
            raise SpeechError(
                "invalid_speech", "Text must contain 1 to 2000 characters"
            )
        if not isinstance(rate, int) or isinstance(rate, bool) or not -50 <= rate <= 50:
            raise SpeechError("invalid_speech", "Rate must be between -50 and 50")
        if not isinstance(voice, str) or not re.fullmatch(
            r"[A-Za-z0-9-]{1,100}", voice
        ):
            raise SpeechError("invalid_speech", "Invalid voice")
        text = text.strip()
        key = hashlib.sha256(
            json.dumps(["edge-tts", text, voice, rate]).encode()
        ).hexdigest()
        path = self.root / f"{key}.mp3"
        try:
            if path.stat().st_mtime > time.time() - AUDIO_TTL:
                data = path.read_bytes()
                if 0 < len(data) <= MAX_AUDIO and (
                    data.startswith(b"ID3") or data[:1] == b"\xff"
                ):
                    return {
                        "data": base64.b64encode(data).decode(),
                        "content_type": "audio/mpeg",
                    }
        except FileNotFoundError:
            pass
        if voice not in {v["id"] for v in await self.voices()}:
            raise SpeechError("voice_unavailable", "Choose an available voice")
        data = bytearray()
        async for chunk in self.provider.chunks(text, voice, rate):
            data.extend(chunk)
            if len(data) > MAX_AUDIO:
                raise SpeechError(
                    "speech_too_large", "Generated audio exceeds 10 MiB", 413
                )
        data = bytes(data)
        if not data or not (data.startswith(b"ID3") or data[:1] == b"\xff"):
            raise RuntimeError("Invalid MP3 from provider")
        atomic_write(path, data)
        # Separate processes may prune the same preview cache concurrently.
        files = []
        for cached in self.root.glob("*.mp3"):
            try:
                stat = cached.stat()
                files.append((stat.st_mtime, stat.st_size, cached))
            except FileNotFoundError:
                continue
        total = 0
        for index, (modified, size, cached) in enumerate(sorted(files, reverse=True)):
            total += size
            if cached != path and (
                index >= 256
                or total > 64 * 1024 * 1024
                or modified < time.time() - AUDIO_TTL
            ):
                cached.unlink(missing_ok=True)
        return {"data": base64.b64encode(data).decode(), "content_type": "audio/mpeg"}


async def dispatch(request, directory):
    service = SpeechService(directory)
    async with asyncio.timeout(40):
        if request["operation"] == "voices":
            return await service.voices()
        if request["operation"] == "synthesize":
            return await service.synthesize(**request["args"])
        raise SpeechError("invalid_speech", "Unknown speech operation")


def main():
    try:
        request = json.load(sys.stdin)
        result = asyncio.run(dispatch(request, os.environ["MNEMO_SPEECH_CACHE"]))
        response = {"result": result}
    except SpeechError as error:
        response = {
            "error": {
                "status": error.status,
                "code": error.code,
                "message": error.message,
            }
        }
    except Exception as error:
        print(f"Speech provider failed: {type(error).__name__}", file=sys.stderr)
        response = {
            "error": {
                "status": 503,
                "code": "speech_unavailable",
                "message": "Speech provider unavailable; retry or attach an audio file",
            }
        }
    print(json.dumps(response, ensure_ascii=False))


if __name__ == "__main__":
    main()
