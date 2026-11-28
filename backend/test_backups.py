import base64
import tempfile
import unittest
from pathlib import Path

from backend.worker import Backend, Error


class BackupTests(unittest.TestCase):
    def test_complete_backup_restore_and_corruption_leave_data_consistent(self):
        with tempfile.TemporaryDirectory() as directory:
            backend = Backend(Path(directory) / "data", Path(directory) / "backups")
            try:
                phrase = backend.call(
                    "create_phrase",
                    "pessoal",
                    {
                        "question": "Hello",
                        "answer": "Olá",
                        "audio": {
                            "data": base64.b64encode(b"ID3audio").decode(),
                            "content_type": "audio/mpeg",
                        },
                    },
                )
                deck = phrase["card"]["deck_id"]
                backend.call(
                    "speech_settings",
                    "pessoal",
                    {"deck_id": deck, "voice": "en-GB-SoniaNeural", "rate": -15},
                )
                preview = backend.call(
                    "preview", "pessoal", {"card_id": phrase["card"]["id"]}
                )
                backend.call(
                    "review",
                    "pessoal",
                    {
                        "card_id": phrase["card"]["id"],
                        "rating": "again",
                        "expected_version": 0,
                        "review_token": preview["review_token"],
                        "key": "review",
                    },
                )
                backup = backend.call("backup_create", None, {})
                backend.call(
                    "create_phrase",
                    "pessoal",
                    {"question": "Later", "answer": "Depois"},
                )
                result = backend.call("backup_restore", None, {"id": backup["id"]})
                self.assertTrue(result["restored"])
                self.assertEqual(backend.call("dashboard", "pessoal", {})["phrases"], 1)
                self.assertEqual(
                    backend.call("card", "pessoal", {"card_id": phrase["card"]["id"]})[
                        "version"
                    ],
                    1,
                )
                self.assertEqual(
                    base64.b64decode(
                        backend.call(
                            "audio", "pessoal", {"note_id": phrase["note"]["id"]}
                        )["data"]
                    ),
                    b"ID3audio",
                )
                self.assertEqual(
                    backend.call("decks", "pessoal", {})[0]["speech"]["rate"], -15
                )
                backend.backups.path(backup["id"]).write_bytes(b"broken archive")
                with self.assertRaises(Error):
                    backend.call("backup_restore", None, {"id": backup["id"]})
                self.assertEqual(backend.call("dashboard", "pessoal", {})["phrases"], 1)
            finally:
                backend.close()

    def test_automatic_backup_is_throttled_and_path_traversal_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            backend = Backend(directory)
            try:
                backend.call("dashboard", "pessoal", {})
                self.assertIsNotNone(backend.call("backup_due", None, {}))
                self.assertIsNone(backend.call("backup_due", None, {}))
                with self.assertRaises(Error):
                    backend.call("backup_restore", None, {"id": "../../etc/passwd"})
            finally:
                backend.close()

    def test_interrupted_restore_rolls_back_on_next_start(self):
        from unittest.mock import patch

        from backend.backups import write_json

        for phase in ("prepared", "installing", "committed"):
            with self.subTest(phase=phase), tempfile.TemporaryDirectory() as directory:
                backend = Backend(directory)
                backend.call(
                    "create_phrase",
                    "pessoal",
                    {"question": "Original", "answer": "Original"},
                )
                backup = backend.call("backup_create", None, {})
                backend.call(
                    "create_phrase",
                    "pessoal",
                    {"question": "Later", "answer": "Depois"},
                )

                def fail_after_journal(path, value):
                    write_json(path, value)
                    if value["phase"] == phase:
                        raise SystemExit("Simulated process death")

                with patch(
                    "backend.backups.write_json", side_effect=fail_after_journal
                ):
                    with self.assertRaises(SystemExit):
                        backend.call("backup_restore", None, {"id": backup["id"]})
                backend.close()
                backend = Backend(directory)
                try:
                    self.assertEqual(
                        backend.call("dashboard", "pessoal", {})["phrases"],
                        1 if phase == "committed" else 2,
                    )
                    self.assertFalse((Path(directory) / ".restore").exists())
                finally:
                    backend.close()

    def test_archive_path_traversal_is_rejected_before_replacement(self):
        import hashlib
        import io
        import json
        import tarfile

        with tempfile.TemporaryDirectory() as directory:
            backend = Backend(directory)
            try:
                backend.call(
                    "create_phrase",
                    "pessoal",
                    {"question": "Original", "answer": "Original"},
                )
                backup = backend.call("backup_create", None, {})
                profile = next(iter(backend.root.glob("?" * 64))).name
                content = b"unsafe"
                manifest = {
                    "format": 1,
                    "profiles": [profile],
                    "files": {
                        f"{profile}/../escape": {
                            "size": len(content),
                            "sha256": hashlib.sha256(content).hexdigest(),
                        }
                    },
                }
                with tarfile.open(
                    backend.backups.path(backup["id"]), "w:gz"
                ) as archive:
                    for name, data in (
                        ("manifest.json", json.dumps(manifest).encode()),
                        (f"{profile}/../escape", content),
                    ):
                        entry = tarfile.TarInfo(name)
                        entry.size = len(data)
                        archive.addfile(entry, io.BytesIO(data))
                with self.assertRaises(Error):
                    backend.call("backup_restore", None, {"id": backup["id"]})
                self.assertEqual(backend.call("dashboard", "pessoal", {})["phrases"], 1)
                self.assertFalse((backend.root / "escape").exists())
            finally:
                backend.close()
