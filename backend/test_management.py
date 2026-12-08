import base64
import tempfile
import time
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

    def test_explanation_is_styled_in_anki_answer_and_survives_edit_and_exchange(self):
        text = "Far = longe, distante\nEast = leste\n<script>alert(1)</script>"
        phrase = self.call(
            "create_phrase",
            question="Far East",
            answer="Extremo Oriente",
            explanation=text,
        )
        profile = self.backend.profiles["pessoal"]
        note = profile.col.get_note(int(phrase["note"]["id"]))
        self.assertEqual(len(note.fields), 5)
        self.assertEqual(note["AddReverse"], "")
        self.assertIn('data-mnemo-explanation="1"', note["Answer"])
        self.assertIn("background:#e7f3ee", note["Answer"])
        self.assertNotIn("<script>", note["Answer"])
        self.assertEqual(phrase["note"]["content"]["answer"], "Extremo Oriente")
        self.assertEqual(phrase["note"]["content"]["explanation"], text)
        edited = self.call(
            "edit_note",
            note_id=phrase["note"]["id"],
            question="Far East",
            answer="No Extremo Oriente",
            expected_revision=phrase["note"]["revision"],
        )
        self.assertEqual(edited["content"]["explanation"], text)
        package = self.call("export_collection")
        self.call("import_collection", path=package["path"])
        restored = self.call("note", note_id=phrase["note"]["id"])
        self.assertEqual(restored["content"]["explanation"], text)
        cleared = self.call(
            "edit_note",
            note_id=restored["id"],
            question="Far East",
            answer="Extremo Oriente",
            explanation="",
            expected_revision=restored["revision"],
        )
        self.assertEqual(cleared["content"]["explanation"], "")

    def test_explanation_limits_are_independent_from_translation_in_backups(self):
        phrase = self.call(
            "create_phrase",
            question="Long explanation",
            answer="a" * 2000,
            explanation="b" * 2000,
        )
        backup = self.backend.call("backup_create", None, {})
        self.backend.call("backup_restore", None, {"id": backup["id"]})
        self.assertEqual(
            self.call("note", note_id=phrase["note"]["id"])["content"]["explanation"],
            "b" * 2000,
        )
        with self.assertRaises(Error):
            self.call(
                "create_phrase",
                question="Invalid explanation",
                answer="Answer",
                explanation="x" * 2001,
            )

    def test_delete_deck_removes_descendants_and_restores_from_safety_backup(self):
        parent = self.call("create_deck", name="Delete me")
        child = self.call("create_deck", name="Delete me::Child")
        phrases = [
            self.call(
                "create_phrase", question=name, answer="Answer", deck_id=deck["id"]
            )
            for name, deck in [("Parent phrase", parent), ("Child phrase", child)]
        ]
        card = phrases[1]["card"]["id"]
        preview = self.call("preview", card_id=card, deck_id=child["id"])
        self.call(
            "review",
            card_id=card,
            rating="easy",
            expected_version=preview["version"],
            review_token=preview["review_token"],
            key="child-review",
        )
        self.call(
            "speech_settings", deck_id=child["id"], voice="en-US-AvaNeural", rate=10
        )
        other = self.backend.call(
            "create_phrase", "other", {"question": "Private", "answer": "Private"}
        )
        deleted = self.call("delete_deck", deck_id=parent["id"], confirm=True)
        self.assertEqual(set(deleted["deleted_deck_ids"]), {parent["id"], child["id"]})
        self.assertEqual(deleted["deleted_cards"], 2)
        self.assertEqual(self.call("dashboard")["phrases"], 1)
        profile = self.backend.profiles["pessoal"]
        for phrase in phrases:
            self.assertEqual(
                profile.col.db.scalar(
                    "SELECT count(*) FROM notes WHERE id=?", int(phrase["note"]["id"])
                ),
                0,
            )
        with self.assertRaises(Error) as missing_history:
            self.call("history", card_id=card)
        self.assertEqual(missing_history.exception.status, 404)
        self.assertEqual(
            profile.meta.execute("SELECT count(*) FROM speech_settings").fetchone()[0],
            0,
        )
        self.assertEqual(
            self.backend.call("card", "other", {"card_id": other["card"]["id"]})["id"],
            other["card"]["id"],
        )
        self.backend.call("backup_restore", None, {"id": deleted["safety_backup"]})
        self.assertEqual(self.call("dashboard")["phrases"], 3)
        self.assertEqual(len(self.call("history", card_id=card)["items"]), 1)
        self.assertIn(child["id"], [deck["id"] for deck in self.call("decks")])

    def test_delete_deck_rejects_unconfirmed_protected_and_missing_targets(self):
        deck = self.call("create_deck", name="Keep me")
        profile = self.backend.profiles["pessoal"]
        for deck_id, confirm, code in [
            (deck["id"], False, "validation_error"),
            (str(profile.root_deck), True, "protected_deck"),
            (str(profile.default_deck), True, "protected_deck"),
            ("999999999999999", True, "not_found"),
        ]:
            with self.subTest(deck_id=deck_id, confirm=confirm):
                with self.assertRaises(Error) as error:
                    self.call("delete_deck", deck_id=deck_id, confirm=confirm)
                self.assertEqual(error.exception.code, code)
        self.assertEqual(self.backend.backups.list(), [])
        with patch.object(
            self.backend.backups,
            "create",
            side_effect=Error(503, "backup_failed", "Failed"),
        ):
            with self.assertRaises(Error):
                self.call("delete_deck", deck_id=deck["id"], confirm=True)
        self.assertIn(deck["id"], [item["id"] for item in self.call("decks")])
        result = self.call("delete_deck", deck_id=deck["id"], confirm=True)
        self.assertEqual(result["deleted_cards"], 0)
        self.backend.close_profiles()
        self.assertNotIn(deck["id"], [item["id"] for item in self.call("decks")])

    def test_transport_retention_preserves_recent_retries_and_pending_operations(self):
        result = self.answer()
        self.call("undo_review", review_id=result["review_id"], key="undo")
        profile = self.backend.profiles["pessoal"]
        # Cleaning must preserve a completed retry within the seven-day window.
        profile.next_transport_cleanup = 0
        profile.cleanup_transport()
        self.assertEqual(
            self.call("undo_review", review_id=result["review_id"], key="undo")[
                "review_id"
            ],
            result["review_id"],
        )
        for table in ("requests", "undo_intents"):
            self.assertIsNotNone(
                profile.meta.execute(f"SELECT completed_at FROM {table}").fetchone()[0]
            )
        old = time.time() - 8 * 86400
        profile.meta.execute("UPDATE requests SET completed_at=?", (old,))
        profile.meta.execute("UPDATE undo_intents SET completed_at=?", (old,))
        # Pending recovery records remain protected even with an old timestamp.
        profile.meta.execute(
            """INSERT INTO requests SELECT 'pending',fingerprint,card_id,version,
               previous_log,rating,interval_seconds,NULL,invalidated,completed_at
               FROM requests WHERE key='answer'"""
        )
        profile.meta.execute(
            """INSERT INTO undo_intents SELECT 'pending-undo','answer',review_id,
               card_id,version,NULL,completed_at FROM undo_intents WHERE key='undo'"""
        )
        profile.next_transport_cleanup = 0
        profile.cleanup_transport()
        self.assertIsNone(
            profile.meta.execute(
                "SELECT key FROM undo_intents WHERE key='undo'"
            ).fetchone()
        )
        self.assertIsNotNone(
            profile.meta.execute(
                "SELECT key FROM requests WHERE key='pending'"
            ).fetchone()
        )
        self.assertIsNotNone(
            profile.meta.execute(
                "SELECT key FROM undo_intents WHERE key='pending-undo'"
            ).fetchone()
        )
        self.assertIsNotNone(
            profile.meta.execute(
                "SELECT key FROM requests WHERE key='answer'"
            ).fetchone()
        )
        # Once the undo dependency completes, the old review record can expire.
        profile.meta.execute("DELETE FROM undo_intents WHERE key='pending-undo'")
        profile.next_transport_cleanup = 0
        profile.cleanup_transport()
        self.assertIsNone(
            profile.meta.execute(
                "SELECT key FROM requests WHERE key='answer'"
            ).fetchone()
        )

    def test_old_active_undo_is_preserved_then_expired_on_reopen(self):
        result = self.answer()
        profile = self.backend.profiles["pessoal"]
        profile.meta.execute(
            "UPDATE requests SET completed_at=?", (time.time() - 8 * 86400,)
        )
        profile.next_transport_cleanup = 0
        profile.cleanup_transport()
        self.assertEqual(self.call("review", **self.review_args), result)
        self.assertEqual(self.call("queue")["undo"]["review_id"], result["review_id"])
        self.backend.close_profiles()
        # Closing the collection ends native undo. Startup may now prune the
        # expired retry response; the original review must remain in Anki.
        self.assertEqual(len(self.call("history", card_id=self.card)["items"]), 1)
        profile = self.backend.profiles["pessoal"]
        self.assertEqual(
            profile.meta.execute("SELECT count(*) FROM requests").fetchone()[0], 0
        )
        with self.assertRaises(Error):
            self.call("review", **self.review_args)
        self.assertEqual(len(self.call("history", card_id=self.card)["items"]), 1)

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

    def test_native_undo_restores_scheduling_history_and_rejects_stale_replay(self):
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
