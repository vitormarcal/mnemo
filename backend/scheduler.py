"""Initial FSRS preset, configured exclusively through the native Anki API."""

from anki.deck_config_pb2 import UpdateDeckConfigsRequest

DESIRED_RETENTION = 0.9
LEARNING_MINUTES = 10


def configure_fsrs(collection, deck_id):
    current = collection.decks.get_deck_configs_for_update(deck_id)
    config = next(
        item.config
        for item in current.all_config
        if item.config.id == current.current_deck.config_id
    )
    config.config.desired_retention = DESIRED_RETENTION
    # Keep native short learning steps; fully automatic short-term scheduling
    # with empty steps is still experimental in this Anki version.
    del config.config.learn_steps[:]
    config.config.learn_steps.append(LEARNING_MINUTES)
    del config.config.relearn_steps[:]
    config.config.relearn_steps.append(LEARNING_MINUTES)
    collection.decks.update_deck_configs(
        UpdateDeckConfigsRequest(
            target_deck_id=deck_id,
            configs=[config],
            limits=current.current_deck.limits,
            new_cards_ignore_review_limit=current.new_cards_ignore_review_limit,
            apply_all_parent_limits=current.apply_all_parent_limits,
            card_state_customizer=current.card_state_customizer,
            fsrs=True,
            fsrs_health_check=current.fsrs_health_check,
            fsrs_reschedule=False,
        )
    )
