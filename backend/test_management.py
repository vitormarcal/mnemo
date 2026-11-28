import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from anki.collection import Collection

from backend.worker import Backend, Error


class ManagementTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.backend = Backend(self.directory.name)
        self.phrase = self.call(
            "create_phrase",
            question="Hello",
            answer="Olá",
            audio={
                "data": base64.b64encode(b"ID3test").decode(),
                "content_type": "audio/mpeg",
            },
        )
        self.card = self.phrase["card"]["id"]
        self.note = self.phrase["note"]["id"]

    def tearDown(self):
        self.backend.close()
        self.directory.cleanup()

    def call(self, operation, **args):
        return self.backend.call(operation, "pessoal", args)

    def answer(self):
        preview = self.call("preview", card_id=self.card)
        self.review_args = dict(
            card_id=self.card,
            rating="easy",
            expected_version=preview["version"],
            review_token=preview["review_token"],
            key="answer",
        )
        return self.call("review", **self.review_args)

    def test_edit_conflict_duplicates_audio_and_suspend(self):
        self.answer()
        old = self.phrase["note"]["revision"]
        edited = self.call(
            "edit_note",
            note_id=self.note,
            question="Goodbye",
            answer="Adeus",
            expected_revision=old,
        )
        self.assertIsNone(edited["content"]["audio_url"])
        self.assertEqual(self.call("card", card_id=self.card)["version"], 1)
        self.assertFalse(self.call("check_phrase", question="Hello")["exists"])
        self.assertTrue(self.call("check_phrase", question="Goodbye")["exists"])
        with self.assertRaises(Error):
            self.call(
                "edit_note",
                note_id=self.note,
                question="Stale",
                answer="Stale",
                expected_revision=old,
            )
        self.call("create_phrase", question="Other", answer="Outra")
        with self.assertRaises(Error):
            self.call(
                "edit_note",
                note_id=self.note,
                question="Other",
                answer="Outra",
                expected_revision=edited["revision"],
            )
        self.call("suspend_card", card_id=self.card, suspended=True)
        self.assertTrue(self.call("card", card_id=self.card)["suspended"])
        self.call("suspend_card", card_id=self.card, suspended=False)
        self.assertFalse(self.call("card", card_id=self.card)["suspended"])
        self.call(
            "delete_note", note_id=self.note, expected_revision=edited["revision"]
        )
        self.assertEqual(self.call("dashboard")["phrases"], 1)
        self.assertEqual(len(self.backend.backups.list()), 1)

    def test_native_undo_restores_fsrs_history_and_rejects_stale_replay(self):
        result = self.answer()
        self.assertEqual(self.call("queue")["undo"]["review_id"], result["review_id"])
        undone = self.call("undo_review", review_id=result["review_id"], key="undo")
        self.assertEqual(undone["card"]["version"], 0)
        self.assertEqual(undone["card"]["state"], "new")
        self.assertIsNone(undone["card"]["memory_state"])
        self.assertEqual(self.call("history", card_id=self.card)["items"], [])
        self.assertEqual(
            self.call("undo_review", review_id=result["review_id"], key="undo"), undone
        )
        with self.assertRaises(Error) as caught:
            self.call("review", **self.review_args)
        self.assertEqual(caught.exception.code, "review_undone")
        self.assertEqual(self.call("queue")["counts"]["new"], 1)

    def test_undo_crash_after_native_commit_recovers_on_restart(self):
        result = self.answer()
        profile = self.backend.profiles["pessoal"]
        with patch.object(
            profile, "finish_undo", side_effect=RuntimeError("power loss")
        ):
            with self.assertRaises(RuntimeError):
                self.call("undo_review", review_id=result["review_id"], key="undo")
        self.backend.close()
        self.backend = Backend(self.directory.name)
        self.assertEqual(
            self.call("undo_review", review_id=result["review_id"], key="undo")["card"][
                "version"
            ],
            0,
        )
        with self.assertRaises(Error):
            self.call("review", **self.review_args)

    def test_edit_and_reopening_invalidate_native_undo(self):
        result = self.answer()
        self.call(
            "edit_note",
            note_id=self.note,
            question="Hello",
            answer="Oi",
            expected_revision=self.phrase["note"]["revision"],
        )
        self.assertIsNone(self.call("queue")["undo"])
        with self.assertRaises(Error):
            self.call("undo_review", review_id=result["review_id"], key="undo")
        self.backend.close_profiles()
        self.assertIsNone(self.call("queue")["undo"])

    def test_native_duplicate_rules_survive_collection_exchange(self):
        for question in ("hello", "Hello  world", "Hello world", "Hello\nworld"):
            self.call("create_phrase", question=question, answer="Resposta")
        exported = self.call("export_collection")
        imported = self.call("import_collection", path=exported["path"])
        self.assertEqual(imported["phrases"], 5)
        self.assertTrue(self.call("check_phrase", question="Hello\nworld")["exists"])
        # Native APIs allow adding duplicates; package validation must reject them.
        profile = self.backend.profiles["pessoal"]
        note = profile.col.new_note(profile.model)
        note["Question"], note["Answer"] = "Hello", "Duplicate"
        profile.col.add_note(note, profile.default_deck)
        exported = self.call("export_collection")
        with self.assertRaises(Error):
            self.call("import_collection", path=exported["path"])

    def test_native_desktop_roundtrip_preserves_media_history_and_other_profiles(self):
        result = self.answer()
        self.backend.call(
            "create_phrase", "other", {"question": "Private", "answer": "Outra"}
        )
        exported = self.call("export_collection")
        # Open exactly as Anki Desktop does, edit and export through its official backend.
        from anki import _backend

        desktop = Path(self.directory.name) / "desktop"
        desktop.mkdir()
        _backend.RustBackend().import_collection_package(
            col_path=str(desktop / "collection.anki2"),
            backup_path=exported["path"],
            media_folder=str(desktop / "collection.media"),
            media_db=str(desktop / "collection.media.db2"),
        )
        col = Collection(str(desktop / "collection.anki2"))
        note = col.get_note(int(self.note))
        note["Answer"] = "<div>Editada no <b>Anki</b></div>"
        filename = col.media.write_data("desktop-audio.mp3", b"ID3desktop")
        note["Audio"] = f"[sound:{filename}]"
        col.update_note(note)
        package = desktop / "back.colpkg"
        col.export_collection_package(str(package), include_media=True, legacy=False)
        col.close()
        self.call("create_phrase", question="Later", answer="Depois")
        imported = self.call("import_collection", path=str(package))
        self.assertEqual(imported["phrases"], 1)
        self.assertEqual(
            self.call("note", note_id=self.note)["content"]["answer"], "Editada no Anki"
        )
        self.assertEqual(
            self.call("card", card_id=self.card)["memory_state"],
            result["card"]["memory_state"],
        )
        self.assertEqual(
            self.call("history", card_id=self.card)["items"][0]["id"],
            result["review_id"],
        )
        self.assertEqual(
            base64.b64decode(self.call("audio", note_id=self.note)["data"]),
            b"ID3desktop",
        )
        self.assertEqual(self.backend.call("dashboard", "other", {})["phrases"], 1)
        self.assertIsNone(self.call("queue")["undo"])
        bad = desktop / "bad.colpkg"
        bad.write_bytes(b"broken")
        with self.assertRaises(Error):
            self.call("import_collection", path=str(bad))
        self.assertEqual(self.call("dashboard")["phrases"], 1)

    def test_export_failure_does_not_leave_the_native_collection_closed(self):
        profile = self.backend.profiles["pessoal"]
        original = profile.col.export_collection_package

        def fail_after_close(*args, **kwargs):
            original(*args, **kwargs)
            raise OSError("Simulated disk error")

        with patch.object(
            profile.col, "export_collection_package", side_effect=fail_after_close
        ):
            with self.assertRaises(Error):
                self.call("export_collection")
        self.assertEqual(self.call("dashboard")["phrases"], 1)
        self.assertEqual(self.answer()["card"]["version"], 1)

    def test_undo_invalidates_tokens_even_when_version_returns_to_zero(self):
        stale = self.call("preview", card_id=self.card)
        result = self.answer()
        self.call("undo_review", review_id=result["review_id"], key="undo")
        with self.assertRaises(Error) as caught:
            self.call(
                "review",
                card_id=self.card,
                rating="easy",
                expected_version=0,
                review_token=stale["review_token"],
                key="stale",
            )
        self.assertEqual(caught.exception.code, "invalid_preview")

    def test_media_path_traversal_and_symlinks_are_not_served(self):
        profile = self.backend.profiles["pessoal"]
        for filename in ("../../mnemo.sqlite3.mp3", "unsafe.mp3"):
            note = profile.col.get_note(int(self.note))
            note["Audio"] = f"[sound:{filename}]"
            profile.col.update_note(note)
            if filename == "unsafe.mp3":
                (Path(profile.col.media.dir()) / filename).symlink_to(
                    Path(self.directory.name) / ".lock"
                )
            with self.assertRaises(Error):
                self.call("audio", note_id=self.note)
