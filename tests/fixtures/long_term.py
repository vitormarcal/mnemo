"""Runs under the test wall clock. Assertions use the actual native scheduler."""

import os
from pathlib import Path

from backend.worker import Backend

clock = Path(os.environ["MNEMO_TEST_CLOCK"])


def set_time(value):
    temporary = clock.with_suffix(".tmp")
    temporary.write_text(str(value))
    temporary.replace(clock)


def answer(card, rating, key):
    preview = backend.call("preview", "study", {"card_id": card})
    return backend.call(
        "review",
        "study",
        {
            "card_id": card,
            "rating": rating,
            "expected_version": preview["version"],
            "review_token": preview["review_token"],
            "key": key,
        },
    )


backend = Backend(os.environ["MNEMO_TEST_DATA"])
try:
    one = backend.call("create_phrase", "study", {"question": "One", "answer": "Um"})[
        "card"
    ]["id"]
    two = backend.call("create_phrase", "study", {"question": "Two", "answer": "Dois"})[
        "card"
    ]["id"]
    profile = backend.profile("study")
    config = profile.col.decks.config_dict_for_deck_id(profile.default_deck)
    config["new"]["perDay"] = 1
    profile.col.decks.update_config(config)
    first = answer(one, "easy", "day-one")
    assert first["card"]["state"] == "review"
    assert first["card"]["memory_state"] is None
    assert not backend.call("queue", "study", {})["items"], (
        "New-card daily limit must apply"
    )
    cutoff = profile.col.sched.day_cutoff
    set_time(cutoff + 60)
    queue = backend.call("queue", "study", {})
    assert queue["counts"]["new"] == 1, (
        "Daily limit must reset at the native day boundary"
    )
    assert any(p["card"]["id"] == two for p in queue["items"])
    second = answer(two, "again", "learning")
    assert second["card"]["state"] == "learning"
    set_time(cutoff + 60 + 11 * 60)
    learning = answer(two, "good", "second-learning-step")
    assert learning["card"]["state"] == "learning"
    set_time(cutoff + 60 + 22 * 60)
    graduated = answer(two, "good", "graduate")
    assert graduated["card"]["state"] == "review"
    old_version = graduated["card"]["version"]
    # A real wall-clock jump also changes SystemTime inside Anki's Rust backend.
    set_time(cutoff + 60 + 60 * 86400)
    backend.close_profiles()
    queue = backend.call("queue", "study", {})
    assert queue["counts"]["review"] == 2
    overdue = answer(two, "again", "overdue")
    assert overdue["card"]["state"] == "relearning"
    assert overdue["card"]["version"] == old_version + 1
    assert overdue["interval_seconds"] == 600
    assert overdue["card"]["lapses"] == 1
    assert len(backend.call("history", "study", {"card_id": two})["items"]) == 4
    backup = backend.call("backup_create", None, {})
    backend.call("backup_restore", None, {"id": backup["id"]})
    assert (
        backend.call("card", "study", {"card_id": two})["memory_state"]
        == overdue["card"]["memory_state"]
    )
finally:
    backend.close()
