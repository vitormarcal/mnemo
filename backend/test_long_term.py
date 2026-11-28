import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(
    sys.platform.startswith("linux") and shutil.which("cc"),
    "Linux C compiler required for native wall clock integration",
)
class LongTermTests(unittest.TestCase):
    def test_day_boundary_learning_and_sixty_days_overdue_with_native_clock(self):
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            library = folder / "clock.so"
            subprocess.run(
                [
                    "cc",
                    "-shared",
                    "-fPIC",
                    "-Wall",
                    "-Wextra",
                    "-Werror",
                    str(root / "tests/fixtures/clock.c"),
                    "-o",
                    str(library),
                    "-ldl",
                ],
                check=True,
                capture_output=True,
            )
            clock = folder / "now"
            clock.write_text("1767268800")
            result = subprocess.run(
                [sys.executable, "tests/fixtures/long_term.py"],
                cwd=root,
                env={
                    **os.environ,
                    "PYTHONPATH": str(root),
                    "LD_PRELOAD": str(library),
                    "MNEMO_TEST_CLOCK": str(clock),
                    "MNEMO_TEST_DATA": str(folder / "data"),
                    "TZ": "UTC",
                },
                capture_output=True,
                text=True,
                timeout=30,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
