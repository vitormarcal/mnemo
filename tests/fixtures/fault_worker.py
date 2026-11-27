"""Real Anki worker with test-only barriers around its native answer commit."""

import importlib
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend.worker import main  # noqa: E402

Scheduler = importlib.import_module("anki.scheduler.v3").Scheduler

root = Path(os.environ["MNEMO_DATA_DIR"])
original_answer = Scheduler.answer_card


def barrier(stage):
    instruction = root / "fault.json"
    if (
        not instruction.exists()
        or json.loads(instruction.read_text())["stage"] != stage
    ):
        return
    instruction.unlink()  # Only the first attempt pauses; retries use the real worker.
    (root / "paused.json").write_text(json.dumps({"stage": stage, "pid": os.getpid()}))
    while not (root / "release").exists():
        time.sleep(0.01)


def answer(self, *args, **kwargs):
    barrier("before_commit")
    result = original_answer(self, *args, **kwargs)
    barrier("after_commit")
    return result


Scheduler.answer_card = answer
main()
