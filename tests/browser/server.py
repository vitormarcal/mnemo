"""Ephemeral real API/Anki server, owned and cleaned up by Playwright."""

import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend.worker import Backend  # noqa: E402

with tempfile.TemporaryDirectory(prefix="mnemo-browser-") as directory:
    backend = Backend(directory)
    try:
        for learner in ("counts", "library"):
            for index in range(120):
                backend.call(
                    "create_phrase",
                    learner,
                    {"question": f"Phrase {index}", "answer": "Resposta"},
                )
            profile = backend.profiles[learner]
            config = profile.col.decks.config_dict_for_deck_id(profile.default_deck)
            config["new"]["perDay"] = 200
            profile.col.decks.update_config(config)
    finally:
        backend.close()
    process = subprocess.Popen(
        ["target/debug/mnemo"],
        env={
            **os.environ,
            "MNEMO_DATA_DIR": directory,
            "MNEMO_BACKUP_DIR": str(Path(directory) / "backups"),
            "MNEMO_PYTHON": str(Path("tests/fixtures/python_with_speech.py").resolve()),
            "MNEMO_API_KEY": "browser-test-key-with-at-least-32-characters",
            "MNEMO_BIND": "127.0.0.1:" + os.environ.get("MNEMO_TEST_PORT", "3211"),
        },
    )

    def stop(*_):
        process.terminate()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        sys.exit(process.wait())
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
