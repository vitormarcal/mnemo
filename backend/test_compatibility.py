"""Frozen native package: future Anki upgrades must keep this readable."""

import base64
import hashlib
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from backend.worker import Backend


class CompatibilityTests(unittest.TestCase):
    def test_frozen_anki_26_9_4_collection_keeps_scheduling_history_and_media(self):
        folder = Path(__file__).resolve().parents[1] / "tests/fixtures/collections"
        expected = json.loads((folder / "anki-26.9.4.json").read_text())
        source = folder / "anki-26.9.4.colpkg"
        self.assertEqual(
            hashlib.sha256(source.read_bytes()).hexdigest(), expected["sha256"]
        )
        with tempfile.TemporaryDirectory() as directory:
            backend = Backend(directory)
            try:
                backend.call("import_collection", "restored", {"path": str(source)})
                card = backend.call(
                    "card", "restored", {"card_id": expected["card_id"]}
                )
                self.assertEqual(card["memory_state"], expected["memory_state"])
                self.assertEqual(card["version"], 1)
                self.assertEqual(card["state"], "review")
                history = backend.call(
                    "history", "restored", {"card_id": expected["card_id"]}
                )
                self.assertEqual(history["items"][0]["id"], expected["review_id"])
                audio = backend.call(
                    "audio", "restored", {"note_id": expected["note_id"]}
                )
                self.assertEqual(
                    hashlib.sha256(base64.b64decode(audio["data"])).hexdigest(),
                    expected["audio_sha256"],
                )
                backend.close_profiles()
                self.assertEqual(
                    backend.call("dashboard", "restored", {})["phrases"], 1
                )
            finally:
                backend.close()

    def test_old_transport_schema_upgrades_without_reapplying_a_review(self):
        with tempfile.TemporaryDirectory() as directory:
            backend = Backend(directory)
            try:
                phrase = backend.call(
                    "create_phrase", "study", {"question": "Hello", "answer": "Olá"}
                )
                cid = phrase["card"]["id"]
                preview = backend.call("preview", "study", {"card_id": cid})
                args = {
                    "card_id": cid,
                    "rating": "easy",
                    "expected_version": 0,
                    "review_token": preview["review_token"],
                    "key": "old-operation",
                }
                reviewed = backend.call("review", "study", args)
                backend.close_profiles()
                path = next(Path(directory).glob("*/mnemo.sqlite3"))
                db = sqlite3.connect(path)
                try:
                    db.executescript(
                        "DROP INDEX requests_completed_at; ALTER TABLE requests DROP COLUMN invalidated; ALTER TABLE requests DROP COLUMN completed_at; DROP TABLE undo_intents;"
                    )
                finally:
                    db.close()
                self.assertEqual(backend.call("review", "study", args), reviewed)
                self.assertEqual(
                    len(backend.call("history", "study", {"card_id": cid})["items"]), 1
                )
            finally:
                backend.close()
