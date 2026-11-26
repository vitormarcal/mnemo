import base64
import json
import tempfile
import unittest
from pathlib import Path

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

    def test_duplicate_phrase_across_decks_is_rejected_before_media_write(self):
        self.phrase("Hello   world!")
        deck = self.call("create_deck", name="Outro baralho")
        profile = self.backend.profiles["pessoal"]
        before = set(Path(profile.col.media.dir()).iterdir())
        for question in ("hello world!", "  HELLO\nworld!  ", "Hello\u00a0world!"):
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
            self.phrase("OLA\u0301 MUNDO!")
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
        found = self.call("check_phrase", question="  HELLO\nworld!  ")
        self.assertTrue(found["exists"])
        self.assertEqual(found["note_id"], phrase["note"]["id"])
        self.assertEqual(found["card_id"], phrase["card"]["id"])
        self.assertEqual(found["deck_name"], "Geral")
        self.assertFalse(self.call("check_phrase", question="Hello world?")["exists"])
        self.assertFalse(self.call("check_phrase", question="")["exists"])
        self.assertEqual(self.call("dashboard")["phrases"], 1)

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
        for attempt in range(12):
            queue = self.call("queue")["items"]
            self.assertTrue(queue, f"Ended early after {attempt} Good answers")
            self.answer(queue[0]["card"]["id"], "good", f"passed-{attempt}")
        self.assertEqual(self.call("queue")["items"], [])
        count = self.backend.profiles["pessoal"].col.db.scalar(
            "SELECT count(*) FROM revlog"
        )
        self.assertEqual(count, 42)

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
            "INSERT INTO requests VALUES (?,?,?,?,?,?,?,NULL)",
            ("abandoned", json.dumps([]), int(card), 0, 0, "again", 60),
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

    def test_exclusive_collection_owner(self):
        with self.assertRaises(Error) as owned:
            Backend(self.directory.name)
        self.assertEqual(owned.exception.status, 503)


if __name__ == "__main__":
    unittest.main()
