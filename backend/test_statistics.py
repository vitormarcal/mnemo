import tempfile
import unittest

from google.protobuf.json_format import MessageToDict

from backend.worker import Backend, Error


class StatisticsTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.backend = Backend(self.directory.name)

    def tearDown(self):
        self.backend.close()
        self.directory.cleanup()

    def call(self, operation, **args):
        return self.backend.call(operation, "study", args)

    def test_statistics_match_native_graphs_and_preserve_undo(self):
        phrase = self.call("create_phrase", question="One", answer="Um")
        cid = phrase["card"]["id"]
        preview = self.call("preview", card_id=cid)
        reviewed = self.call(
            "review",
            card_id=cid,
            rating="easy",
            expected_version=0,
            review_token=preview["review_token"],
            key="review",
        )
        profile = self.backend.profile("study")
        before = profile.undo_target()
        result = self.call("statistics", days=30)
        ids = profile.deck_ids()
        expected = MessageToDict(
            profile.col._backend.graphs(
                search="(" + " OR ".join(f"did:{did}" for did in ids) + ")", days=30
            ),
            preserving_proto_field_name=True,
            always_print_fields_with_no_presence=True,
        )
        self.assertEqual(result["graphs"], expected)
        self.assertEqual(result["graphs"]["today"]["answer_count"], 1)
        self.assertEqual(
            result["graphs"]["buttons"]["one_month"]["learning"], [0, 0, 0, 1]
        )
        self.assertEqual(profile.undo_target(), before)
        self.call("undo_review", review_id=reviewed["review_id"], key="undo")
        self.assertEqual(self.call("statistics")["graphs"]["today"]["answer_count"], 0)

    def test_deck_scope_includes_children_without_other_decks_or_profiles(self):
        parent = self.call("create_deck", name="Parent")
        child = self.call("create_deck", name="Parent::Child")
        self.call(
            "create_phrase", question="Child", answer="Filho", deck_id=child["id"]
        )
        self.call("create_phrase", question="Other", answer="Outro")
        self.backend.call(
            "create_phrase", "other", {"question": "Private", "answer": "Private"}
        )
        filtered = self.call("statistics", deck_id=parent["id"], days=0)
        self.assertEqual(
            filtered["graphs"]["card_counts"]["excluding_inactive"]["newCards"], 1
        )
        self.assertEqual(
            self.call("statistics")["graphs"]["card_counts"]["excluding_inactive"][
                "newCards"
            ],
            2,
        )
        with self.assertRaises(Error) as invalid:
            self.call("statistics", deck_id="999999999999999")
        self.assertEqual(invalid.exception.status, 404)

    def test_empty_periods_and_inactive_cards(self):
        for days in [0, 30, 90, 365]:
            result = self.call("statistics", days=days)
            self.assertEqual(result["days"], days)
            self.assertEqual(result["graphs"]["today"]["answer_count"], 0)
        for days in [-1, 7, 31, True]:
            with self.assertRaises(Error):
                self.call("statistics", days=days)
        phrase = self.call("create_phrase", question="Suspended", answer="Suspenso")
        self.call("suspend_card", card_id=phrase["card"]["id"], suspended=True)
        counts = self.call("statistics")["graphs"]["card_counts"]["excluding_inactive"]
        self.assertEqual(counts["suspended"], 1)
        self.assertEqual(counts["newCards"], 0)
