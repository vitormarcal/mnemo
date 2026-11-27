#!/usr/bin/env python3
"""Interpreter wrapper; Anki stays real, external speech transport stays offline."""

import os
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
python = str(root / ".venv/bin/python")
args = sys.argv[1:]
if len(args) > 1 and args[0] == "-u" and args[1].endswith("/backend/speech.py"):
    args[1] = str(root / "tests/fixtures/speech_worker.py")
os.execv(python, [python, *args])
