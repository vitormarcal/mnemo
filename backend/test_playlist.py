import base64
import io
import tempfile
import unittest
import wave
from pathlib import Path

from backend.worker import Backend, Error


def wav_audio(seconds=1):
    output = io.BytesIO()
    with wave.open(output, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(8000)
        writer.writeframes(b"\0\0" * int(8000 * seconds))
    return {
        "data": base64.b64encode(output.getvalue()).decode(),
        "content_type": "audio/wav",
    }


class PlaylistTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.backend = Backend(self.folder.name)

    def tearDown(self):
        self.backend.close()
        self.folder.cleanup()

    def call(self, operation, **args):
        return self.backend.call(operation, "music", args)

    def create(self, question, **args):
        return self.call(
            "create_phrase",
            question=question,
            answer="Resposta",
            audio=wav_audio(),
            **args,
        )

    def event(self, track, **extra):
        return dict(
            note_id=track["note_id"],
            version=track["version"],
            event_id="event-1",
            position=0,
            listened=1,
            completed=True,
            **extra,
        )

    def test_native_audio_listing_duration_pagination_deck_scope_and_no_review_mutation(
        self,
    ):
        parent = self.call("create_deck", name="Parent")
        child = self.call("create_deck", name="Parent::Child")
        self.create("Child", deck_id=child["id"])
        self.create("Other")
        self.call("create_phrase", question="Silent", answer="Sem áudio")
        self.backend.call(
            "create_phrase",
            "private",
            {"question": "Other profile", "answer": "x", "audio": wav_audio()},
        )
        page = self.call("playlist", limit=1)
        self.assertEqual(page["total"], 2)
        self.assertAlmostEqual(page["duration"], 2)
        self.assertEqual(page["next_offset"], 1)
        second = self.call("playlist", offset=1, limit=1)
        self.assertNotEqual(second["items"][0]["note_id"], page["items"][0]["note_id"])
        filtered = self.call("playlist", deck_id=parent["id"])
        self.assertEqual([t["question"] for t in filtered["items"]], ["Child"])
        self.assertEqual(self.call("statistics")["graphs"]["today"]["answer_count"], 0)
        with self.assertRaises(Error):
            self.call("playlist", deck_id="99999999999999")

    def test_progress_is_idempotent_persistent_and_separate_from_anki(self):
        phrase = self.create("Listen")
        track = self.call("playlist")["items"][0]
        before = self.call("card", card_id=phrase["card"]["id"])
        event = self.event(track)
        self.call("playlist_progress", **event)
        self.call("playlist_progress", **event)
        page = self.call("playlist")
        self.assertEqual(page["listened"], 1)
        self.assertEqual(page["items"][0]["plays"], 1)
        self.assertEqual(page["resume_note_id"], track["note_id"])
        after = self.call("card", card_id=phrase["card"]["id"])
        before.pop("next_review_at")
        after.pop("next_review_at")
        self.assertEqual(after, before)
        self.assertEqual(self.call("statistics")["graphs"]["today"]["answer_count"], 0)
        with self.assertRaises(Error) as conflict:
            self.call("playlist_progress", **{**event, "listened": 0.5})
        self.assertEqual(conflict.exception.status, 409)
        self.backend.close()
        self.backend = Backend(self.folder.name)
        self.assertEqual(self.call("playlist")["items"][0]["plays"], 1)
        with self.assertRaises(Error) as private:
            self.backend.call("playlist_progress", "private", event)
        self.assertEqual(private.exception.status, 404)
        self.assertEqual(self.backend.call("playlist", "private", {})["listened"], 0)

    def test_reorder_remove_restore_and_audio_replacement(self):
        one = self.create("One")
        self.create("Two")
        initial = self.call("playlist")["items"]
        nid = initial[1]["note_id"]
        self.call("playlist_edit", action="up", note_id=nid)
        self.assertEqual(self.call("playlist")["items"][0]["note_id"], nid)
        self.call("playlist_edit", action="remove", note_id=nid)
        self.assertEqual(self.call("playlist")["total"], 1)
        self.assertEqual(self.call("note", note_id=nid)["id"], nid)
        self.call("playlist_edit", action="restore")
        track = self.call("playlist")["items"][0]
        self.call("playlist_progress", **self.event(track))
        profile = self.backend.profile("music")
        note = profile.get_note(one["note"]["id"])
        media = Path(profile.col.media.dir()) / profile.audio_name(note)
        media.write_bytes(base64.b64decode(wav_audio(2)["data"]))
        refreshed = self.call("playlist")["items"][0]
        self.assertNotEqual(refreshed["version"], track["version"])
        self.assertEqual(refreshed["plays"], 0)
        self.assertAlmostEqual(refreshed["duration"], 2)
        with self.assertRaises(Error) as changed:
            self.call("playlist_progress", **self.event(track))
        self.assertEqual(changed.exception.code, "audio_changed")

    def test_move_places_track_before_or_after_target_and_rejects_other_decks(self):
        self.create("First")
        self.create("Second")
        self.create("Third")
        original = [t["note_id"] for t in self.call("playlist")["items"]]
        self.call(
            "playlist_edit",
            action="move",
            note_id=original[2],
            before_note_id=original[0],
        )
        self.assertEqual(
            [t["note_id"] for t in self.call("playlist")["items"]],
            [original[2], original[0], original[1]],
        )
        self.call(
            "playlist_edit",
            action="move",
            note_id=original[2],
            after_note_id=original[1],
        )
        self.assertEqual(
            [t["note_id"] for t in self.call("playlist")["items"]], original
        )
        deck = self.call("create_deck", name="Separate")
        foreign = self.create("Foreign", deck_id=deck["id"])["note"]["id"]
        with self.assertRaises(Error):
            self.call(
                "playlist_edit",
                action="move",
                deck_id=deck["id"],
                note_id=foreign,
                before_note_id=original[0],
            )
        for destinations in (
            {},
            {"before_note_id": original[0], "after_note_id": original[1]},
            {"before_note_id": original[2]},
        ):
            with self.assertRaises(Error):
                self.call(
                    "playlist_edit", action="move", note_id=original[2], **destinations
                )

    def test_sorting_filters_and_global_pagination_preserve_manual_order(self):
        for index in range(16):
            self.create(f"Sort {index}")
        tracks = self.call("playlist", limit=100)["items"]
        original = [t["note_id"] for t in tracks]
        for index, track in enumerate(tracks):
            # Partial listening counts as heard even with zero completed plays.
            for play in range(index % 4):
                event = self.event(track)
                event["event_id"] = f"sort-{index}-{play}"
                self.call("playlist_progress", **event)
        partial = tracks[0]
        self.call(
            "playlist_progress",
            note_id=partial["note_id"],
            version=partial["version"],
            event_id="partial-sort",
            listened=0.5,
            position=0.5,
            completed=False,
        )
        newest = self.call("playlist", goal=3, sort="newest", limit=100)
        oldest = self.call("playlist", goal=3, sort="oldest", limit=100)
        pending = [t["note_id"] for t in newest["items"] if t["plays"] < 3]
        self.assertEqual(pending, sorted(pending, key=int, reverse=True))
        oldest_pending = [t["note_id"] for t in oldest["items"] if t["plays"] < 3]
        self.assertEqual(oldest_pending, list(reversed(pending)))
        for mode in ("most_played", "least_played"):
            page = self.call("playlist", goal=3, sort=mode, limit=2)
            remaining = self.call(
                "playlist",
                goal=3,
                sort=mode,
                limit=100,
                exclude_note_ids=[t["note_id"] for t in page["items"]],
            )
            combined = page["items"] + remaining["items"]
            expected = self.call("playlist", goal=3, sort=mode, limit=100)["items"]
            self.assertEqual(combined, expected)
            self.assertTrue(
                all(
                    t["plays"] < 3 and (t["plays"] > 0 or t["listened"] > 0)
                    for t in expected
                )
            )
            counts = [(t["plays"], t["listened"]) for t in expected]
            self.assertEqual(counts, sorted(counts, reverse=mode == "most_played"))
            self.assertEqual(page["excluded"], 0)
            self.assertTrue(any(t["note_id"] == partial["note_id"] for t in expected))
        unheard = self.call("playlist", goal=3, sort="unheard", limit=100)
        self.assertTrue(
            all(t["plays"] == 0 and t["listened"] == 0 for t in unheard["items"])
        )
        self.assertEqual(unheard["total"], 3)
        self.assertEqual(
            [t["note_id"] for t in self.call("playlist", limit=100)["items"]], original
        )
        with self.assertRaises(Error):
            self.call("playlist", goal=3, sort="invalid")

    def test_goal_priority_before_pagination_and_continuation_after_completions(self):
        for index in range(25):
            self.create(f"Track {index}")
        original = self.call("playlist", limit=100)["items"]
        loaded = []
        for batch in (original[:10], original[10:20]):
            page = self.call("playlist", goal=1, limit=10, exclude_note_ids=loaded)
            self.assertEqual(
                [t["note_id"] for t in page["items"]], [t["note_id"] for t in batch]
            )
            for track in page["items"]:
                self.call(
                    "playlist_progress",
                    **{**self.event(track), "event_id": f"done-{track['note_id']}"},
                )
                loaded.append(track["note_id"])
        last = self.call("playlist", goal=1, limit=10, exclude_note_ids=loaded)
        self.assertEqual(
            [t["note_id"] for t in last["items"]], [t["note_id"] for t in original[20:]]
        )
        self.assertIsNone(last["next_offset"])
        self.assertEqual(last["total"], 25)
        refreshed = self.call("playlist", goal=1, limit=10)
        self.assertEqual(
            [t["note_id"] for t in refreshed["items"][:5]],
            [t["note_id"] for t in original[20:]],
        )
        higher_goal = self.call("playlist", goal=2, limit=10)
        self.assertEqual(
            [t["note_id"] for t in higher_goal["items"]],
            [t["note_id"] for t in original[:10]],
        )
        for invalid in (0, -1, 1.5, True):
            with self.assertRaises(Error):
                self.call("playlist", goal=invalid)

    def test_validation_and_missing_media(self):
        self.create("One")
        track = self.call("playlist")["items"][0]
        for patch in (
            {"listened": -1},
            {"listened": 61},
            {"position": float("nan")},
            {"completed": 1},
            {"duration": -2},
        ):
            with self.assertRaises(Error):
                self.call("playlist_progress", **{**self.event(track), **patch})
        with self.assertRaises(Error):
            self.call("playlist_edit", action="delete", note_id=track["note_id"])
        profile = self.backend.profile("music")
        note = profile.get_note(track["note_id"])
        (Path(profile.col.media.dir()) / profile.audio_name(note)).unlink()
        self.assertEqual(self.call("playlist")["total"], 0)
