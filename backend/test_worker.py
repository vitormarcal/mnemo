import base64
import html
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.worker import Backend, Error


class AnkiBackendTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.backend = Backend(self.directory.name)

    def tearDown(self):
        self.backend.close()
        self.directory.cleanup()

    def call(self, operation, **args):
        return self.backend.call(operation, "pessoal", args)

    def phrase(self, text="Hello world!", **args):
        return self.call("create_phrase", question=text, answer="Olá mundo!", **args)

    def answer(self, card, rating, key):
        preview = self.call("preview", card_id=card)
        return self.call(
            "review",
            card_id=card,
            rating=rating,
            expected_version=preview["version"],
            review_token=preview["review_token"],
            key=key,
        )

    def test_native_states_labels_and_real_revlog(self):
        phrase = self.phrase()
        card = phrase["card"]["id"]
        preview = self.call("preview", card_id=card)
        profile = self.backend.profiles["pessoal"]
        native = profile.col.sched.get_queued_cards(fetch_limit=100).cards[0].states
        for choice in preview["choices"]:
            expected = profile.col.sched._interval_for_state(
                getattr(native, choice["rating"])
            )
            self.assertEqual(choice["interval_seconds"], expected)
        result = self.answer(card, "again", "native-review")
        self.assertEqual(result["card"]["state"], "learning")
        self.assertEqual(result["version"], 1)
        self.assertTrue(result["engine"].startswith("anki/"))
        log = profile.col.db.first(
            "SELECT id,ease,ivl FROM revlog WHERE cid=?", int(card)
        )
        self.assertEqual(str(log[0]), result["review_id"])
        self.assertEqual(log[1:], [1, -60])
        self.assertEqual(self.call("queue")["items"][0]["card"]["id"], card)

    def test_desktop_preset_and_native_first_review_intervals(self):
        phrase = self.phrase()
        profile = self.backend.profiles["pessoal"]
        settings = profile.col.decks.get_deck_configs_for_update(profile.default_deck)
        self.assertFalse(settings.fsrs)
        config = profile.col.decks.config_dict_for_deck_id(profile.default_deck)
        self.assertEqual(config["new"]["delays"], [1, 10])
        self.assertEqual(config["lapse"]["delays"], [10])
        self.assertEqual(config["new"]["ints"], [1, 4, 0])
        self.assertEqual(config["new"]["perDay"], 100)
        self.assertEqual(config["rev"]["perDay"], 500)
        self.assertEqual(config["new"]["initialFactor"], 2500)
        preview = self.call("preview", card_id=phrase["card"]["id"])
        self.assertEqual(
            [c["interval_seconds"] for c in preview["choices"][:3]], [60, 330, 600]
        )
        self.assertEqual(
            [c["label"] for c in preview["choices"][:3]], ["<1m", "<6m", "<10m"]
        )
        # Easy is configured as four days; Anki's native fuzz still applies.
        self.assertTrue(
            3 * 86400 <= preview["choices"][3]["interval_seconds"] <= 5 * 86400
        )
        result = self.answer(phrase["card"]["id"], "again", "desktop-answer")
        self.assertIsNone(result["card"]["memory_state"])
        self.assertIn("scheduler=sm2", result["engine"])
        self.backend.close()
        self.backend = Backend(self.directory.name)
        reopened = self.call("card", card_id=phrase["card"]["id"])
        self.assertEqual(reopened["version"], 1)
        self.assertIsNone(reopened["memory_state"])

    def test_nonempty_collection_keeps_native_scheduler_configuration(self):
        self.phrase()
        self.backend.profiles["pessoal"].col.set_config("fsrs", True)
        self.backend.close()
        self.backend = Backend(self.directory.name)
        self.assertIn("scheduler=fsrs", self.call("dashboard")["engine"])
        self.assertEqual(self.backend.backups.list(), [])

    def test_duplicate_phrase_across_decks_is_rejected_before_media_write(self):
        self.phrase("Hello   world!")
        deck = self.call("create_deck", name="Outro baralho")
        profile = self.backend.profiles["pessoal"]
        before = set(Path(profile.col.media.dir()).iterdir())
        for question in ("Hello   world!", "  Hello   world!  "):
            with self.assertRaises(Error) as duplicate:
                self.phrase(
                    question,
                    deck_id=deck["id"],
                    audio={
                        "data": base64.b64encode(b"audio").decode(),
                        "content_type": "audio/mpeg",
                    },
                )
            self.assertEqual(duplicate.exception.status, 409)
            self.assertEqual(duplicate.exception.code, "duplicate_phrase")
        self.assertEqual(self.call("dashboard")["phrases"], 1)
        self.assertEqual(set(Path(profile.col.media.dir()).iterdir()), before)
        self.phrase("Hello world?")
        self.phrase("Olá mundo!")
        with self.assertRaises(Error):
            self.phrase("Olá mundo!")
        other = self.backend.call(
            "create_phrase",
            "outro",
            {"question": "hello world!", "answer": "Outra resposta."},
        )
        self.assertEqual(other["card"]["state"], "new")

    def test_check_first_field_returns_match_without_creating_a_note(self):
        self.assertFalse(self.call("check_phrase", question="Hello world!")["exists"])
        self.assertEqual(self.call("dashboard")["phrases"], 0)
        phrase = self.phrase()
        found = self.call("check_phrase", question="  Hello world!  ")
        self.assertTrue(found["exists"])
        self.assertEqual(found["note_id"], phrase["note"]["id"])
        self.assertEqual(found["card_id"], phrase["card"]["id"])
        self.assertEqual(found["deck_name"], "Geral")
        self.assertFalse(self.call("check_phrase", question="Hello world?")["exists"])
        self.assertFalse(self.call("check_phrase", question="")["exists"])
        self.assertEqual(self.call("dashboard")["phrases"], 1)

    def test_duplicate_checks_match_native_rules_and_live_collection(self):
        from anki.notes import NoteFieldsCheckResult

        self.phrase("Hello   world!")
        self.phrase("Olá mundo!")
        profile = self.backend.profiles["pessoal"]
        for question in (
            "Hello   world!",
            "hello   world!",
            "Hello world!",
            "Hello\nworld!",
            "Hello\u00a0world!",
            "Olá mundo!",
            "Ola\u0301 mundo!",
            'Quotes " and : (deck:*)',
            "<b>Hello</b>",
            "A & B",
        ):
            with self.subTest(question=question):
                probe = profile.col.new_note(profile.model)
                probe["Question"] = html.escape(question)
                expected = probe.fields_check() == NoteFieldsCheckResult.DUPLICATE
                self.assertEqual(
                    self.call("check_phrase", question=question)["exists"], expected
                )
                if expected:
                    with self.assertRaises(Error):
                        self.phrase(question)
                else:
                    created = self.phrase(question)
                    self.assertTrue(
                        self.call("check_phrase", question=question)["exists"]
                    )
                    # Editing the same note must exclude itself, even when only
                    # the answer changes, and must preserve its native history.
                    edited = self.call(
                        "edit_note",
                        note_id=created["note"]["id"],
                        question=question,
                        answer="Updated",
                        expected_revision=created["note"]["revision"],
                    )
                    self.assertEqual(edited["id"], created["note"]["id"])
        # A direct native edit must be visible without reloading derived indexes.
        note = profile.col.new_note(profile.model)
        note["Question"] = "<b>Native HTML</b>"
        note["Answer"] = "Answer"
        profile.col.add_note(note, profile.default_deck)
        found = self.call("check_phrase", question="Native HTML")
        self.assertTrue(found["exists"])
        self.assertEqual(found["note_id"], str(note.id))

    def test_queue_counts_are_not_limited_by_the_returned_batch(self):
        for index in range(120):
            self.phrase(f"Phrase {index}")
        profile = self.backend.profiles["pessoal"]
        config = profile.col.decks.config_dict_for_deck_id(profile.default_deck)
        config["new"]["perDay"] = 200
        profile.col.decks.update_config(config)
        queue = self.call("queue", limit=10)
        self.assertEqual(len(queue["items"]), 10)
        self.assertEqual(queue["counts"], {"new": 120, "learning": 0, "review": 0})

    def test_six_cards_survive_thirty_again_then_graduate(self):
        ids = {self.phrase(f"Phrase {index}")["card"]["id"] for index in range(6)}
        seen = set()
        for attempt in range(30):
            queue = self.call("queue")["items"]
            self.assertTrue(queue, f"Ended after {attempt} failures")
            card = queue[0]["card"]["id"]
            seen.add(card)
            self.answer(card, "again", f"failed-{attempt}")
        self.assertEqual(seen, ids)
        self.assertEqual(self.call("dashboard")["phrases"], 6)
        passed = 0
        for attempt in range(24):
            queue = self.call("queue")["items"]
            if not queue:
                break
            self.answer(queue[0]["card"]["id"], "good", f"passed-{attempt}")
            passed += 1
        self.assertEqual(self.call("queue")["items"], [])
        count = self.backend.profiles["pessoal"].col.db.scalar(
            "SELECT count(*) FROM revlog"
        )
        self.assertEqual(count, 30 + passed)
        self.assertGreaterEqual(passed, 6)

    def test_idempotency_stale_versions_and_restart_recovery(self):
        card = self.phrase()["card"]["id"]
        preview = self.call("preview", card_id=card)
        args = dict(
            card_id=card,
            rating="again",
            expected_version=0,
            review_token=preview["review_token"],
            key="stable-key",
        )
        result = self.call("review", **args)
        self.assertEqual(result, self.call("review", **args))
        with self.assertRaises(Error) as reused:
            self.call("review", **{**args, "rating": "good"})
        self.assertEqual(reused.exception.status, 409)
        profile = self.backend.profiles["pessoal"]
        # Simulate process failure after native commit, before saving the reply.
        profile.meta.execute("UPDATE requests SET response=NULL WHERE key='stable-key'")
        self.backend.close()
        self.backend = Backend(self.directory.name)
        self.assertEqual(result, self.call("review", **args))
        profile = self.backend.profiles["pessoal"]
        self.assertEqual(profile.col.db.scalar("SELECT count(*) FROM revlog"), 1)
        with self.assertRaises(Error) as stale:
            self.call("review", **{**args, "key": "new-key"})
        self.assertEqual(stale.exception.status, 409)

    def test_uncommitted_intent_does_not_block_later_answers(self):
        card = self.phrase()["card"]["id"]
        profile = self.backend.profiles["pessoal"]
        profile.meta.execute(
            "INSERT INTO requests (key,fingerprint,card_id,version,previous_log,rating,interval_seconds,response) VALUES (?,?,?,?,?,?,?,NULL)",
            ("abandoned", json.dumps([]), int(card), 0, 0, "again", 600),
        )
        self.backend.close()
        self.backend = Backend(self.directory.name)
        result = self.answer(card, "good", "fresh-intent")
        self.assertEqual(result["version"], 1)
        profile = self.backend.profiles["pessoal"]
        self.assertEqual(profile.col.db.scalar("SELECT count(*) FROM revlog"), 1)

    def test_preview_survives_worker_restart(self):
        card = self.phrase()["card"]["id"]
        preview = self.call("preview", card_id=card)
        self.backend.close()
        self.backend = Backend(self.directory.name)
        result = self.call(
            "review",
            card_id=card,
            rating="again",
            expected_version=0,
            review_token=preview["review_token"],
            key="after-restart",
        )
        self.assertEqual(result["version"], 1)
        self.assertEqual(self.call("queue")["items"][0]["card"]["id"], card)

    def test_decks_profile_isolation_move_and_persistence(self):
        deck = self.call("create_deck", name="Inglês")
        card = self.phrase(deck_id=deck["id"])["card"]["id"]
        self.assertEqual(self.call("dashboard", deck_id=deck["id"])["phrases"], 1)
        self.assertEqual(self.backend.call("dashboard", "outro", {})["phrases"], 0)
        result = self.answer(card, "again", "before-move")
        other = self.call("create_deck", name="Viagens")
        moved = self.call("move_card", card_id=card, deck_id=other["id"])
        self.assertEqual(moved["version"], result["version"])
        self.assertEqual(self.call("dashboard", deck_id=deck["id"])["phrases"], 0)
        self.assertEqual(self.call("dashboard", deck_id=other["id"])["phrases"], 1)
        self.backend.close()
        self.backend = Backend(self.directory.name)
        self.assertEqual(self.call("card", card_id=card)["version"], 1)
        self.assertEqual(
            self.call("queue", deck_id=other["id"])["items"][0]["card"]["id"], card
        )

    def test_native_media_and_examples_are_persistent(self):
        data = b"RIFF" + bytes(4) + b"WAVE" + bytes(64)
        phrase = self.phrase(
            audio={"data": base64.b64encode(data).decode(), "content_type": "audio/wav"}
        )
        stored = self.call("audio", note_id=phrase["note"]["id"])
        self.assertEqual(base64.b64decode(stored["data"]), data)
        self.backend.close()
        self.backend = Backend(self.directory.name)
        self.assertEqual(self.call("audio", note_id=phrase["note"]["id"]), stored)
        self.call("examples")
        self.call("examples")
        self.assertEqual(self.call("dashboard")["phrases"], 7)

    def test_library_pages_are_bounded_and_stable_when_new_notes_arrive(self):
        originals = {self.phrase(f"Phrase {i}")["card"]["id"] for i in range(52)}
        page = self.call("list_phrases", limit=20)
        seen = [item["card"]["id"] for item in page["items"]]
        self.assertEqual(len(seen), 20)
        newcomer = self.phrase("New arrival")["card"]["id"]
        while page["next_cursor"]:
            page = self.call("list_phrases", limit=20, before=page["next_cursor"])
            self.assertLessEqual(len(page["items"]), 20)
            seen.extend(item["card"]["id"] for item in page["items"])
        self.assertEqual(len(seen), 52)
        self.assertEqual(set(seen), originals)
        self.assertNotIn(newcomer, seen)
        self.assertNotIn("items", self.call("dashboard"))

    def test_derived_indexes_follow_creation_moves_and_native_changes_on_reopen(self):
        self.assertFalse(self.call("check_phrase", question="Hello world!")["exists"])
        first = self.phrase()
        self.assertTrue(self.call("check_phrase", question="Hello world!")["exists"])
        deck = self.call("create_deck", name="Outro")
        self.assertEqual(self.call("dashboard", deck_id=deck["id"])["unique_words"], 0)
        self.call("move_card", card_id=first["card"]["id"], deck_id=deck["id"])
        summary = self.call("dashboard", deck_id=deck["id"])
        self.assertEqual((summary["phrases"], summary["unique_words"]), (1, 2))
        self.assertEqual(len(self.call("list_phrases", deck_id=deck["id"])["items"]), 1)
        self.phrase("Different words", external_id="external-1")
        self.assertEqual(self.call("dashboard")["unique_words"], 4)
        with self.assertRaises(Error) as duplicate:
            self.phrase("Unique question", external_id="external-1")
        self.assertEqual(duplicate.exception.status, 409)
        self.backend.close()
        # Simulate an offline edit through the native API, as in Anki Desktop.
        from anki.collection import Collection

        path = next(Path(self.directory.name).glob("*/collection.anki2"))
        col = Collection(str(path))
        try:
            note = col.get_note(int(first["note"]["id"]))
            note["Question"] = "Edited offline"
            col.update_note(note)
        finally:
            col.close()
        self.backend = Backend(self.directory.name)
        self.assertFalse(self.call("check_phrase", question="Hello world!")["exists"])
        self.assertTrue(self.call("check_phrase", question="Edited offline")["exists"])
        self.assertEqual(self.call("dashboard")["unique_words"], 4)

    def test_preview_cannot_be_used_for_another_card_or_after_expiration(self):
        first = self.phrase("First card")["card"]["id"]
        second = self.phrase("Second card")["card"]["id"]
        preview = self.call("preview", card_id=first)
        args = dict(
            rating="again",
            expected_version=0,
            review_token=preview["review_token"],
            key="invalid-preview",
        )
        with self.assertRaises(Error) as wrong_card:
            self.call("review", card_id=second, **args)
        self.assertEqual(
            (wrong_card.exception.status, wrong_card.exception.code),
            (409, "invalid_preview"),
        )
        import time

        with patch("backend.worker.time.time", return_value=time.time() + 901):
            with self.assertRaises(Error) as expired:
                self.call("review", card_id=first, **args)
        self.assertEqual(
            (expired.exception.status, expired.exception.code), (409, "invalid_preview")
        )
        for card in (first, second):
            self.assertEqual(self.call("card", card_id=card)["version"], 0)
            self.assertEqual(self.call("history", card_id=card)["items"], [])
        # Rejection must not reserve the key or prevent a fresh legitimate answer.
        self.assertEqual(self.answer(first, "again", "invalid-preview")["version"], 1)

    def test_moving_card_invalidates_its_old_preview(self):
        card = self.phrase()["card"]["id"]
        preview = self.call("preview", card_id=card)
        deck = self.call("create_deck", name="Viagens")
        self.call("move_card", card_id=card, deck_id=deck["id"])
        with self.assertRaises(Error) as moved:
            self.call(
                "review",
                card_id=card,
                rating="again",
                expected_version=0,
                review_token=preview["review_token"],
                key="after-move",
            )
        self.assertEqual(moved.exception.code, "invalid_preview")
        self.assertEqual(self.call("history", card_id=card)["items"], [])
        fresh = self.call("preview", card_id=card, deck_id=deck["id"])
        result = self.call(
            "review",
            card_id=card,
            rating="again",
            expected_version=0,
            review_token=fresh["review_token"],
            key="after-move",
        )
        self.assertEqual(result["version"], 1)

    def test_voice_defaults_persist_per_deck_and_do_not_modify_existing_media(self):
        first = self.call("decks")[0]
        second = self.call("create_deck", name="Outro")
        phrase = self.phrase(
            audio={
                "data": base64.b64encode(b"ID3original").decode(),
                "content_type": "audio/mpeg",
            }
        )
        self.call(
            "speech_settings", deck_id=first["id"], voice="en-GB-SoniaNeural", rate=-15
        )
        self.backend.close()
        self.backend = Backend(self.directory.name)
        decks = {deck["id"]: deck for deck in self.call("decks")}
        self.assertEqual(
            decks[first["id"]]["speech"], {"voice": "en-GB-SoniaNeural", "rate": -15}
        )
        self.assertEqual(
            decks[second["id"]]["speech"], {"voice": "en-US-AvaNeural", "rate": 0}
        )
        self.assertEqual(
            base64.b64decode(self.call("audio", note_id=phrase["note"]["id"])["data"]),
            b"ID3original",
        )

    def test_audio_replacement_preserves_reviews_and_rejects_concurrent_changes(self):
        phrase = self.phrase()
        card, note = phrase["card"]["id"], phrase["note"]["id"]
        reviewed = self.answer(card, "again", "before-audio")
        context = self.call("audio_context", note_id=note)
        audio = {
            "data": base64.b64encode(b"ID3generated").decode(),
            "content_type": "audio/mpeg",
        }
        self.call(
            "replace_audio",
            note_id=note,
            question=context["question"],
            expected_audio=context["expected_audio"],
            expected_revision=phrase["note"]["revision"],
            audio=audio,
        )
        with self.assertRaises(Error) as conflict:
            self.call(
                "replace_audio",
                note_id=note,
                question=context["question"],
                expected_audio=context["expected_audio"],
                audio=audio,
            )
        self.assertEqual(conflict.exception.code, "audio_changed")
        self.assertEqual(self.call("card", card_id=card), reviewed["card"])
        self.assertEqual(len(self.call("history", card_id=card)["items"]), 1)
        self.assertEqual(
            base64.b64decode(self.call("audio", note_id=note)["data"]), b"ID3generated"
        )

    def test_exclusive_collection_owner(self):
        with self.assertRaises(Error) as owned:
            Backend(self.directory.name)
        self.assertEqual(owned.exception.status, 503)


if __name__ == "__main__":
    unittest.main()
