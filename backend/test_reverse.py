import tempfile
import unittest

from backend.worker import Backend, Error


class ReverseCardTests(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.backend = Backend(self.root.name)

    def tearDown(self):
        self.backend.close()
        self.root.cleanup()

    def call(self, operation, **args):
        return self.backend.call(operation, "reverse", args)

    def test_opt_in_creates_two_native_cards_with_independent_reviews(self):
        ordinary = self.call("create_phrase", question="One.", answer="Um.")
        phrase = self.call(
            "create_phrase",
            question="Hello.",
            answer="Olá.",
            reverse=True,
            explanation="A greeting.",
        )
        profile = self.backend.profile("reverse")
        self.assertFalse(ordinary["note"]["reverse_enabled"])
        self.assertEqual(len(profile.get_note(ordinary["note"]["id"]).card_ids()), 1)
        note = profile.get_note(phrase["note"]["id"])
        cards = sorted(note.cards(), key=lambda card: card.ord)
        self.assertEqual(len(cards), 2)
        self.assertEqual(cards[0].nid, cards[1].nid)
        self.assertNotEqual(cards[0].id, cards[1].id)
        self.assertIn("Olá.", cards[1].question())
        self.assertNotIn("Hello.", cards[1].question())
        self.assertNotIn("{{Audio}}", profile.model["tmpls"][1]["qfmt"])
        summary = self.call("dashboard")
        self.assertEqual(summary["phrases"], 2)
        self.assertEqual(summary["total_cards"], 3)
        self.assertEqual(summary["unique_words"], 2)
        listed = self.call("list_phrases")["items"]
        self.assertEqual(sum(item["card"]["reverse"] for item in listed), 1)
        self.call("suspend_card", card_id=ordinary["card"]["id"], suspended=True)
        preview = self.call("preview", card_id=str(cards[0].id))
        self.call(
            "review",
            card_id=str(cards[0].id),
            rating="easy",
            expected_version=0,
            review_token=preview["review_token"],
            key="forward",
        )
        self.assertEqual(profile.get_card(str(cards[0].id)).reps, 1)
        self.assertEqual(profile.get_card(str(cards[1].id)).reps, 0)
        updated = self.call(
            "edit_note",
            note_id=str(note.id),
            question="Good morning.",
            answer="Bom dia.",
            expected_revision=self.call("note", note_id=str(note.id))["revision"],
        )
        self.assertTrue(updated["reverse_enabled"])
        self.assertIn("Bom dia.", profile.get_card(str(cards[1].id)).question())
        self.assertEqual(
            set(profile.get_note(str(note.id)).card_ids()), {c.id for c in cards}
        )
        self.assertEqual(profile.get_card(str(cards[0].id)).reps, 1)

    def test_reverse_survives_backup_restore_and_anki_exchange(self):
        phrase = self.call(
            "create_phrase", question="Two.", answer="Dois.", reverse=True
        )
        backup = self.backend.call("backup_create", None, {})
        self.backend.call("backup_restore", None, {"id": backup["id"]})
        self.assertEqual(self.call("dashboard")["phrases"], 1)
        self.assertEqual(self.call("dashboard")["total_cards"], 2)
        package = self.call("export_collection")
        self.call("import_collection", path=package["path"])
        self.assertEqual(self.call("dashboard")["phrases"], 1)
        self.assertEqual(self.call("dashboard")["total_cards"], 2)
        items = self.call("list_phrases")["items"]
        self.assertEqual({item["card"]["reverse"] for item in items}, {False, True})
        self.assertTrue(
            all(item["note"]["id"] == phrase["note"]["id"] for item in items)
        )

    def test_legacy_model_upgrade_does_not_add_reverse_cards(self):
        phrase = self.call("create_phrase", question="Legacy.", answer="Anterior.")
        preview = self.call("preview", card_id=phrase["card"]["id"])
        self.call(
            "review",
            card_id=phrase["card"]["id"],
            rating="easy",
            expected_version=0,
            review_token=preview["review_token"],
            key="legacy-review",
        )
        profile = self.backend.profile("reverse")
        model = profile.model
        profile.col.models.remove_template(model, model["tmpls"][1])
        profile.col.models.remove_field(model, model["flds"][-1])
        profile.col.models.save(model)
        self.backend.close()
        self.backend = Backend(self.root.name)
        self.assertEqual(self.call("dashboard")["phrases"], 1)
        card = self.call("card", card_id=phrase["card"]["id"])
        self.assertFalse(card["reverse"])
        self.assertEqual(card["version"], 1)
        self.assertFalse(
            self.call("note", note_id=phrase["note"]["id"])["reverse_enabled"]
        )
        profile = self.backend.profile("reverse")
        self.assertEqual(len(profile.model["tmpls"]), 2)
        self.backend.close()
        self.backend = Backend(self.root.name)
        self.assertEqual(self.call("dashboard")["phrases"], 1)

    def test_unique_counts_respect_deck_filters_when_siblings_are_separated(self):
        phrase = self.call(
            "create_phrase", question="Hello world.", answer="Olá mundo.", reverse=True
        )
        cards = self.call("list_phrases")["items"]
        reverse = next(item for item in cards if item["card"]["reverse"])
        deck = self.call("create_deck", name="Other")
        self.call("move_card", card_id=reverse["card"]["id"], deck_id=deck["id"])
        total = self.call("dashboard")
        self.assertEqual(
            (total["phrases"], total["total_cards"], total["unique_words"]), (1, 2, 2)
        )
        for deck_id in (phrase["card"]["deck_id"], deck["id"]):
            summary = self.call("dashboard", deck_id=deck_id)
            self.assertEqual(
                (summary["phrases"], summary["total_cards"], summary["unique_words"]),
                (1, 1, 2),
            )
        self.call(
            "delete_note",
            note_id=phrase["note"]["id"],
            expected_revision=phrase["note"]["revision"],
        )
        empty = self.call("dashboard")
        self.assertEqual(
            (empty["phrases"], empty["total_cards"], empty["unique_words"]), (0, 0, 0)
        )

    def test_reverse_rejects_non_boolean_without_creating_notes(self):
        for value in ("true", 1, None):
            with self.assertRaises(Error):
                self.call(
                    "create_phrase",
                    question="Invalid.",
                    answer="Inválido.",
                    reverse=value,
                )
        self.assertEqual(self.call("dashboard")["phrases"], 0)
