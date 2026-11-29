"""Preset matching the user's Anki Desktop, applied through native APIs only."""

from anki.deck_config_pb2 import DeckConfig, UpdateDeckConfigsRequest


def configure_anki(collection, deck_id):
    current = collection.decks.get_deck_configs_for_update(deck_id)
    managed = set(collection.decks.deck_and_child_ids(deck_id))
    config_ids = {collection.decks.get(did)["conf"] for did in managed}
    configs = [item for item in current.all_config if item.config.id in config_ids]
    # Read-only snapshot of the Default preset in Anki Desktop, 2026-11-28.
    # Unspecified enum/boolean fields retain their protobuf zero defaults.
    preset = DeckConfig.Config(
        learn_steps=[1, 10],
        relearn_steps=[10],
        new_per_day=100,
        reviews_per_day=500,
        initial_ease=2.5,
        easy_multiplier=1.3,
        hard_multiplier=1.2,
        interval_multiplier=1.0,
        maximum_review_interval=36500,
        minimum_lapse_interval=1,
        graduating_interval_good=1,
        graduating_interval_easy=4,
        leech_action=DeckConfig.Config.LEECH_ACTION_TAG_ONLY,
        leech_threshold=8,
        cap_answer_time_to_secs=60,
        desired_retention=0.9,
        historical_retention=0.9,
    )
    for item in configs:
        item.config.config.CopyFrom(preset)
    collection.decks.update_deck_configs(
        UpdateDeckConfigsRequest(
            target_deck_id=deck_id,
            configs=[item.config for item in configs],
            limits=current.current_deck.limits,
            new_cards_ignore_review_limit=current.new_cards_ignore_review_limit,
            apply_all_parent_limits=current.apply_all_parent_limits,
            card_state_customizer=current.card_state_customizer,
            fsrs=False,
            fsrs_health_check=current.fsrs_health_check,
            fsrs_reschedule=False,
        )
    )
