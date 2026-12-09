import unittest

from backend import test_audio_library as audio_tests
from backend.worker import Backend, Error


class TranscriptAnnotationTests(unittest.TestCase):
    call = audio_tests.AudioLibraryTests.call
    upload = audio_tests.AudioLibraryTests.upload

    def setUp(self):
        audio_tests.AudioLibraryTests.setUp(self)

    def tearDown(self):
        audio_tests.AudioLibraryTests.tearDown(self)

    def anchor(self, story, text, start=None):
        start = story["transcript"].rfind(text) if start is None else start
        return {
            "start": start,
            "end": start + len(text),
            "text": text,
            "version": story["transcript_version"],
        }

    def test_exact_repeated_unicode_selection_and_clip_survive_edit_reopen_backup(self):
        text = "🙂 Repeated words. Middle section. Repeated words."
        story = self.upload(seconds=6, transcript=text)
        anchor = self.anchor(story, "Repeated words.")
        clip = {"start": 1, "end": 2}
        card = self.call(
            "create_phrase",
            question="Edited front.",
            answer="Frente editada.",
            source_audio_id=story["id"],
            source_anchor=anchor,
            source_clip=clip,
            reverse=True,
        )
        source = card["note"]["source"]
        self.assertEqual(source["anchor"], anchor)
        self.assertEqual(source["clip"], clip)
        self.assertGreater(anchor["start"], text.index("Repeated words."))
        annotation = {"note_id": card["note"]["id"], "anchor": anchor, "clip": clip}
        self.assertEqual(
            self.call("audio_library_annotations", audio_id=story["id"]), [annotation]
        )
        self.call(
            "edit_note",
            note_id=card["note"]["id"],
            question="Changed again.",
            answer="Mudou.",
            expected_revision=card["note"]["revision"],
        )
        self.backend.close()
        self.backend = Backend(self.root.name)
        self.assertEqual(
            self.call("audio_library_annotations", audio_id=story["id"]), [annotation]
        )
        backup = self.backend.call("backup_create", None, {})
        self.backend.call("backup_restore", None, {"id": backup["id"]})
        self.assertEqual(
            self.call("audio_library_annotations", audio_id=story["id"]), [annotation]
        )
        current = self.call("note", note_id=card["note"]["id"])
        self.call(
            "delete_note", note_id=current["id"], expected_revision=current["revision"]
        )
        self.assertEqual(
            self.call("audio_library_annotations", audio_id=story["id"]), []
        )

    def test_stale_or_inexact_anchor_is_rejected_without_partial_card(self):
        story = self.upload(transcript="First sentence. Second sentence.")
        anchor = self.anchor(story, "Second sentence.")
        for bad in (
            {**anchor, "start": -1},
            {**anchor, "start": True},
            {**anchor, "end": 99999},
            {**anchor, "text": "Other sentence."},
            {**anchor, "version": "0" * 64},
        ):
            with self.subTest(anchor=bad), self.assertRaises(Error):
                self.call(
                    "create_phrase",
                    question="Bad.",
                    answer="Inválido.",
                    source_audio_id=story["id"],
                    source_anchor=bad,
                )
        self.call(
            "audio_library_update",
            audio_id=story["id"],
            title="Story",
            transcript="Changed text.",
        )
        with self.assertRaises(Error) as result:
            self.call(
                "create_phrase",
                question="Stale.",
                answer="Antigo.",
                source_audio_id=story["id"],
                source_anchor=anchor,
            )
        self.assertEqual(result.exception.code, "transcript_changed")
        self.assertEqual(self.call("dashboard")["total_cards"], 0)

    def test_changed_transcript_hides_old_marks_but_keeps_source_snapshot(self):
        story = self.upload(transcript="Exact sentence.")
        anchor = self.anchor(story, "Exact sentence.")
        card = self.call(
            "create_phrase",
            question="Exact sentence.",
            answer="Frase exata.",
            source_audio_id=story["id"],
            source_anchor=anchor,
        )
        self.assertEqual(
            len(self.call("audio_library_annotations", audio_id=story["id"])), 1
        )
        self.call(
            "audio_library_update",
            audio_id=story["id"],
            title="Story",
            transcript="New prefix. Exact sentence.",
        )
        self.assertEqual(
            self.call("audio_library_annotations", audio_id=story["id"]), []
        )
        self.assertEqual(
            self.call("note", note_id=card["note"]["id"])["source"]["anchor"], anchor
        )

    def test_legacy_sources_are_not_guessed_and_profiles_are_isolated(self):
        story = self.upload(transcript="Repeated. Repeated.")
        self.call(
            "create_phrase",
            question="Repeated.",
            answer="Repetido.",
            source_audio_id=story["id"],
        )
        self.assertEqual(
            self.call("audio_library_annotations", audio_id=story["id"]), []
        )
        with self.assertRaises(Error):
            self.backend.call(
                "audio_library_annotations", "other", {"audio_id": story["id"]}
            )
