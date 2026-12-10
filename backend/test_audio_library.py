import base64
import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import mutagen

from backend.test_playlist import wav_audio
from backend.worker import Backend, Error


class AudioLibraryTests(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.backend = Backend(self.root.name)

    def tearDown(self):
        self.backend.close()
        self.root.cleanup()

    def call(self, operation, **args):
        return self.backend.call(operation, "listener", args)

    def upload(self, title="Story", seconds=1, **details):
        file = Path(self.root.name) / "upload.wav"
        file.write_bytes(base64.b64decode(wav_audio(seconds)["data"]))
        return self.call(
            "audio_library_upload",
            path=str(file),
            content_type="audio/wav",
            title=title,
            description="Short story · English",
            **details,
        )

    def test_upload_preserves_transcript_and_optional_image(self):
        image = (
            "data:image/png;base64,"
            + base64.b64encode(
                base64.b64decode(
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII="
                )
            ).decode()
        )
        track = self.upload(transcript="First line\r\nSecond line", image=image)
        self.assertEqual(track["transcript"], "First line\nSecond line")
        self.assertEqual(track["image"], image)
        saved = self.call("audio_library")["items"][0]
        self.assertEqual(saved["image"], image)
        self.assertEqual(saved["transcript"], track["transcript"])
        edited = self.call("audio_library_update", audio_id=track["id"], title="Edited")
        self.assertEqual(edited["image"], image)

    def test_image_size_limit_is_five_mib(self):
        from backend.audio_library import image_data

        for size in (600 * 1024, 5 * 1024 * 1024):
            data = b"\xff\xd8\xff" + b"x" * (size - 3)
            image = "data:image/jpeg;base64," + base64.b64encode(data).decode()
            self.assertEqual(image_data(image), image)
        data = b"\xff\xd8\xff" + b"x" * (5 * 1024 * 1024 - 2)
        with self.assertRaises(Error):
            image_data("data:image/jpeg;base64," + base64.b64encode(data).decode())

    def test_card_from_story_preserves_source_and_normal_card_has_none(self):
        story = self.upload()
        card = self.call(
            "create_phrase",
            question="A sentence.",
            answer="Uma frase.",
            source_audio_id=story["id"],
        )
        self.assertEqual(
            card["note"]["source"], {"audio_id": story["id"], "title": "Story"}
        )
        self.assertEqual(
            self.call("list_phrases")["items"][0]["note"]["source"],
            card["note"]["source"],
        )
        self.call("audio_library_delete", audio_id=story["id"], confirm=True)
        self.assertEqual(
            self.call("list_phrases")["items"][0]["note"]["source"]["title"], "Story"
        )
        ordinary = self.call("create_phrase", question="Ordinary.", answer="Comum.")
        self.assertIsNone(ordinary["note"]["source"])

    def test_card_from_missing_story_is_rejected_before_creation(self):
        with self.assertRaises(Error):
            self.call(
                "create_phrase",
                question="Missing.",
                answer="Ausente.",
                source_audio_id="0" * 32,
            )
        self.assertEqual(self.call("dashboard")["phrases"], 0)

    def test_card_audio_is_cut_from_story_without_changing_original(self):
        story = self.upload(seconds=3)
        file = self.call("audio_library_audio", audio_id=story["id"])
        original = Path(file["path"]).read_bytes()
        card = self.call(
            "create_phrase",
            question="A cut.",
            answer="Um trecho.",
            source_audio_id=story["id"],
            source_clip={"start": 0.5, "end": 1.5},
        )
        media = self.backend.profile("listener").audio_name(
            self.backend.profile("listener").get_note(card["note"]["id"])
        )
        data = (
            Path(self.backend.profile("listener").col.media.dir()) / media
        ).read_bytes()
        duration = mutagen.File(io.BytesIO(data)).info.length
        self.assertGreater(duration, 0.9)
        self.assertLess(duration, 1.3)
        self.assertEqual(Path(file["path"]).read_bytes(), original)
        with patch("backend.audio_library.AudioLibrary.clip") as cut:
            with self.assertRaises(Error):
                self.call(
                    "create_phrase",
                    question="A cut.",
                    answer="Duplicado.",
                    source_audio_id=story["id"],
                    source_clip={"start": 0, "end": 1},
                )
            cut.assert_not_called()
        self.call("audio_library_delete", audio_id=story["id"], confirm=True)
        self.assertEqual(
            (
                Path(self.backend.profile("listener").col.media.dir()) / media
            ).read_bytes(),
            data,
        )

    def test_edit_links_legacy_source_without_replacing_audio_or_saved_clip(self):
        story = self.upload(seconds=4, transcript="A story sentence.")
        phrase = self.call(
            "create_phrase",
            question="A story sentence.",
            answer="Uma frase.",
            source_audio_id=story["id"],
            source_clip={"start": 0, "end": 3.5},
        )
        note = phrase["note"]
        anchor = {
            "start": 0,
            "end": 17,
            "text": "A story sentence.",
            "version": story["transcript_version"],
        }
        audio = self.call("audio", note_id=note["id"])
        updated = self.call(
            "edit_note",
            note_id=note["id"],
            question=note["content"]["question"],
            answer=note["content"]["answer"],
            expected_revision=note["revision"],
            preserve_audio=True,
            source_audio_id=story["id"],
            source_anchor=anchor,
        )
        self.assertEqual(updated["source"]["anchor"], anchor)
        self.assertEqual(updated["source"]["clip"], {"start": 0, "end": 3.5})
        self.assertEqual(updated["revision"], note["revision"])
        self.assertEqual(self.call("audio", note_id=note["id"]), audio)
        self.assertEqual(
            self.call("audio_library_annotations", audio_id=story["id"]),
            [
                {
                    "note_id": note["id"],
                    "anchor": anchor,
                    "clip": {"start": 0, "end": 3.5},
                }
            ],
        )

    def test_edit_recuts_existing_note_preserving_reviews_and_anchor(self):
        story = self.upload(seconds=4, transcript="A story sentence.")
        anchor = {
            "start": 0,
            "end": 17,
            "text": "A story sentence.",
            "version": story["transcript_version"],
        }
        phrase = self.call(
            "create_phrase",
            question="A story sentence.",
            answer="Uma frase.",
            reverse=True,
            source_audio_id=story["id"],
            source_anchor=anchor,
            source_clip={"start": 0.5, "end": 1.5},
        )
        note_id, card_id = phrase["note"]["id"], phrase["card"]["id"]
        preview = self.call("preview", card_id=card_id)
        self.call(
            "review",
            card_id=card_id,
            rating="good",
            key="edit-clip-review",
            expected_version=preview["version"],
            review_token=preview["review_token"],
        )
        profile = self.backend.profile("listener")
        cards_before = profile.col.db.all("SELECT * FROM cards ORDER BY id")
        history_before = profile.col.db.all("SELECT * FROM revlog ORDER BY id")
        note = self.call("note", note_id=note_id)
        original = self.call("audio", note_id=note_id)["data"]
        args = dict(
            note_id=note_id,
            question="A revised sentence.",
            answer="Uma tradução revisada.",
            expected_revision=note["revision"],
            preserve_audio=True,
            source_clip={"start": 1, "end": 3},
        )
        with patch(
            "backend.audio_library.AudioLibrary.clip",
            side_effect=Error(422, "audio_clip_failed", "failed"),
        ):
            with self.assertRaises(Error):
                self.call("edit_note", **args)
        self.assertEqual(self.call("note", note_id=note_id), note)
        updated = self.call("edit_note", **args)
        self.assertEqual(updated["id"], note_id)
        self.assertEqual(updated["source"]["anchor"], anchor)
        self.assertEqual(updated["source"]["clip"], {"start": 1, "end": 3})
        self.assertTrue(updated["reverse_enabled"])
        self.assertNotEqual(self.call("audio", note_id=note_id)["data"], original)
        self.assertEqual(
            profile.col.db.all("SELECT * FROM cards ORDER BY id"), cards_before
        )
        self.assertEqual(
            profile.col.db.all("SELECT * FROM revlog ORDER BY id"), history_before
        )
        with patch("backend.audio_library.AudioLibrary.clip") as cut:
            with self.assertRaises(Error) as conflict:
                self.call("edit_note", **args)
            self.assertEqual(conflict.exception.code, "note_changed")
            cut.assert_not_called()
        retained = self.call(
            "edit_note",
            note_id=note_id,
            question="Another text.",
            answer="Outra tradução.",
            expected_revision=updated["revision"],
            preserve_audio=True,
        )
        self.assertEqual(retained["source"]["clip"], {"start": 1, "end": 3})
        replaced = self.call(
            "edit_note",
            note_id=note_id,
            question="Another text.",
            answer="Outra tradução.",
            expected_revision=retained["revision"],
            preserve_audio=True,
            audio=wav_audio(1),
        )
        self.assertNotIn("clip", replaced["source"])
        self.assertEqual(replaced["source"]["anchor"], anchor)

    def test_invalid_clip_intervals_do_not_create_cards(self):
        story = self.upload(seconds=3)
        for clip in (
            {"start": -1, "end": 1},
            {"start": 1, "end": 1},
            {"start": 2, "end": 1},
            {"start": 0, "end": 4},
            {"start": True, "end": 1},
            {"start": 0, "end": float("nan")},
            {"start": 0},
            {"start": 3.01, "end": 3.02},
        ):
            with self.subTest(clip=clip), self.assertRaises(Error):
                self.call(
                    "create_phrase",
                    question="Bad clip.",
                    answer="Inválido.",
                    source_audio_id=story["id"],
                    source_clip=clip,
                )
        with self.assertRaises(Error):
            self.call(
                "create_phrase",
                question="No source.",
                answer="Inválido.",
                source_clip={"start": 0, "end": 1},
            )
        self.assertEqual(self.call("dashboard")["phrases"], 0)

    def test_clip_tool_failure_preserves_library_without_creating_card(self):
        story = self.upload(seconds=3)
        with patch(
            "backend.audio_library.subprocess.run", side_effect=FileNotFoundError
        ):
            with self.assertRaises(Error) as result:
                self.call(
                    "create_phrase",
                    question="Cut failed.",
                    answer="Falhou.",
                    source_audio_id=story["id"],
                    source_clip={"start": 0, "end": 1},
                )
        self.assertEqual(result.exception.code, "audio_clip_failed")
        self.assertEqual(self.call("dashboard")["phrases"], 0)
        self.assertEqual(self.call("audio_library")["total"], 1)

    def test_invalid_image_does_not_create_audio(self):
        with self.assertRaises(Error):
            self.upload(image="data:image/png;base64,bm90IGFuIGltYWdl")
        self.assertEqual(self.call("audio_library")["total"], 0)

    def test_files_are_outside_database_and_never_create_cards(self):
        track = self.upload()
        profile = self.backend.profile("listener")
        stored = self.call("audio_library_audio", audio_id=track["id"])
        path = Path(stored["path"])
        folder = Path(self.root.name) / hashlib.sha256(b"listener").hexdigest()
        self.assertEqual(path.parent, folder / "audio-library")
        self.assertEqual(path.read_bytes(), base64.b64decode(wav_audio()["data"]))
        self.assertAlmostEqual(track["duration"], 1)
        self.assertEqual(self.call("dashboard")["phrases"], 0)
        self.assertEqual(profile.col.db.scalar("SELECT COUNT(*) FROM cards"), 0)
        for table in (
            "audio_library_items",
            "audio_library_progress",
            "audio_library_events",
        ):
            self.assertNotIn(
                "BLOB",
                [
                    row[2].upper()
                    for row in profile.meta.execute(f"PRAGMA table_info({table})")
                ],
            )
        with self.assertRaises(Error) as duplicate:
            self.upload(title="Duplicate")
        self.assertEqual(duplicate.exception.code, "duplicate_audio")
        self.assertEqual(self.call("audio_library")["total"], 1)

    def test_source_and_profile_progress_order_and_removals_are_isolated(self):
        card = self.call(
            "create_phrase", question="Card", answer="Cartão", audio=wav_audio()
        )
        first = self.upload("One")
        second = self.upload("Two", 2)
        event = dict(
            note_id=first["id"],
            version=first["version"],
            event_id="same-event",
            position=0,
            listened=1,
            completed=True,
        )
        self.call("audio_library_progress", **event)
        self.call("audio_library_progress", **event)
        library = self.call("audio_library", goal=1)
        self.assertEqual(library["items"][0]["id"], second["id"])
        self.assertEqual(library["items"][1]["plays"], 1)
        self.assertEqual(library["listened"], 1)
        cards = self.call("playlist")
        self.assertEqual(cards["items"][0]["note_id"], card["note"]["id"])
        self.assertEqual(cards["listened"], 0)
        with self.assertRaises(Error) as private:
            self.backend.call("audio_library_audio", "other", {"audio_id": first["id"]})
        self.assertEqual(private.exception.status, 404)
        with self.assertRaises(Error):
            self.call("playlist_progress", **event)
        self.call(
            "audio_library_edit",
            action="move",
            note_id=first["id"],
            before_note_id=second["id"],
        )
        self.assertEqual(self.call("audio_library")["items"][0]["id"], first["id"])
        self.call("audio_library_edit", action="remove", note_id=first["id"])
        self.assertEqual(self.call("audio_library")["total"], 1)
        self.assertTrue(
            Path(
                self.call("audio_library_audio", audio_id=first["id"])["path"]
            ).exists()
        )
        self.call("audio_library_edit", action="restore")
        self.call(
            "audio_library_update",
            audio_id=first["id"],
            title="Renamed",
            description="New details",
        )
        renamed = self.call("audio_library")["items"][0]
        self.assertEqual(renamed["title"], "Renamed")
        self.assertEqual(renamed["plays"], 1)
        self.assertEqual(renamed["version"], first["version"])
        self.assertEqual(self.call("statistics")["graphs"]["today"]["answer_count"], 0)

    def test_restart_backup_restore_and_anki_import_preserve_audio_files(self):
        track = self.upload()
        path = Path(self.call("audio_library_audio", audio_id=track["id"])["path"])
        event = dict(
            note_id=track["id"],
            version=track["version"],
            event_id="event",
            position=0.5,
            listened=0.5,
        )
        self.call("audio_library_progress", **event)
        self.backend.close()
        self.backend = Backend(self.root.name)
        self.assertEqual(self.call("audio_library")["items"][0]["position"], 0.5)
        backup = self.backend.call("backup_create", None, {})
        self.call("audio_library_delete", audio_id=track["id"], confirm=True)
        self.assertFalse(path.exists())
        self.backend.call("backup_restore", None, {"id": backup["id"]})
        self.assertTrue(path.exists())
        self.assertEqual(self.call("audio_library")["items"][0]["position"], 0.5)
        self.call("create_phrase", question="Export", answer="Exportar")
        package = self.backend.call("export_collection", "listener", {})
        self.backend.call("import_collection", "listener", {"path": package["path"]})
        self.assertTrue(path.exists())
        self.assertEqual(self.call("audio_library")["items"][0]["position"], 0.5)

    def test_transcript_migration_edit_preservation_and_clear(self):
        import sqlite3
        from contextlib import closing

        track = self.upload()
        self.call(
            "audio_library_progress",
            note_id=track["id"],
            version=track["version"],
            event_id="transcript-event",
            position=0.5,
            listened=0.5,
            completed=True,
        )
        profile_path = (
            Path(self.root.name)
            / hashlib.sha256(b"listener").hexdigest()
            / "mnemo.sqlite3"
        )
        self.backend.close()
        with closing(sqlite3.connect(profile_path)) as database:
            database.execute("ALTER TABLE audio_library_items DROP COLUMN transcript")
            database.commit()
        self.backend = Backend(self.root.name)
        migrated = self.call("audio_library")["items"][0]
        self.assertEqual(migrated["transcript"], "")
        self.assertEqual(migrated["plays"], 1)
        story = "One day, they went into the woods.\r\n\r\n<script>Plain text</script>"
        updated = self.call(
            "audio_library_update",
            audio_id=track["id"],
            title="Story",
            transcript=story,
        )
        self.assertEqual(updated["transcript"], story.replace("\r\n", "\n"))
        self.assertEqual(updated["version"], track["version"])
        self.assertEqual(updated["plays"], 1)
        preserved = self.call(
            "audio_library_update", audio_id=track["id"], title="Renamed"
        )
        self.assertEqual(preserved["transcript"], updated["transcript"])
        with self.assertRaises(Error):
            self.call(
                "audio_library_update",
                audio_id=track["id"],
                title="Renamed",
                transcript="x" * 200001,
            )
        cleared = self.call(
            "audio_library_update", audio_id=track["id"], title="Renamed", transcript=""
        )
        self.assertEqual(cleared["transcript"], "")

    def test_invalid_media_deletion_confirmation_and_paging(self):
        track = self.upload()
        file = Path(self.root.name) / "bad.wav"
        file.write_bytes(b"not audio")
        with self.assertRaises(Error):
            self.call(
                "audio_library_upload",
                path=str(file),
                content_type="audio/wav",
                title="Bad",
            )
        with self.assertRaises(Error):
            self.call("audio_library_delete", audio_id=track["id"])
        with self.assertRaises(Error):
            self.call("audio_library_update", audio_id=track["id"], title=" ")
        page = self.call(
            "audio_library", goal=10, limit=1, exclude_note_ids=[track["id"]]
        )
        self.assertEqual(page["items"], [])
        self.assertEqual(page["total"], 1)
        self.call("audio_library_delete", audio_id=track["id"], confirm=True)
        self.assertEqual(self.call("audio_library")["total"], 0)
