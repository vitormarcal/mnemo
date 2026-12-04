"""Native Anki package exchange; replacement is staged and backed up first."""

import hashlib
import json
import shutil
import sqlite3
import tempfile
import time
import uuid
import zipfile
from contextlib import closing, suppress
from pathlib import Path

from anki import _backend

if __package__:
    from .backups import MAX_EXPANDED, validate_profile
    from .errors import Error
else:
    from backups import MAX_EXPANDED, validate_profile
    from errors import Error


def clear_transport(folder):
    path = folder / "mnemo.sqlite3"
    if path.exists():
        with closing(sqlite3.connect(path)) as database:
            for table in ("previews", "requests", "undo_intents"):
                if database.execute(
                    "SELECT 1 FROM sqlite_master WHERE name=?", (table,)
                ).fetchone():
                    database.execute(f"DELETE FROM {table}")
            database.commit()


def export_collection(backend, learner):
    folder = backend.root / "transfers"
    folder.mkdir(exist_ok=True)
    for path in folder.glob("*.colpkg"):
        if path.stat().st_mtime < time.time() - 3600:
            path.unlink()
    destination = folder / f"mnemo-{uuid.uuid4().hex}.colpkg"
    profile = backend.profile(learner)
    try:
        profile.col.export_collection_package(
            str(destination), include_media=True, legacy=False
        )
    except Exception as error:
        destination.unlink(missing_ok=True)
        raise Error(503, "export_failed", "Could not export the collection") from error
    finally:
        # Export disconnects DBProxy even when native export fails. Reopen a
        # clean connection so an I/O failure cannot poison subsequent reviews.
        profile.col.close()
        with suppress(Exception):
            profile.col._backend.close_collection(downgrade_to_schema11=False)
        profile.col.reopen()
        profile.latest_review = None
        profile.meta.execute("DELETE FROM previews")
    return {"path": str(destination), "filename": destination.name}


def import_collection(backend, learner, path):
    source = Path(path)
    try:
        with zipfile.ZipFile(source) as package:
            entries = package.infolist()
            if (
                len(entries) > 100000
                or sum(e.file_size for e in entries) > MAX_EXPANDED
            ):
                raise ValueError("Package too large")
            if any(
                e.filename.startswith(("/", "\\")) or ".." in Path(e.filename).parts
                for e in entries
            ):
                raise ValueError("Unsafe package entry")
    except Exception as error:
        raise Error(
            422, "invalid_archive", "Invalid Anki collection package"
        ) from error
    name = hashlib.sha256(learner.encode()).hexdigest()
    with tempfile.TemporaryDirectory(dir=backend.root, prefix=".import-") as directory:
        staging = Path(directory) / "profiles"
        folder = staging / name
        folder.mkdir(parents=True)
        try:
            native = _backend.RustBackend()
            native.import_collection_package(
                col_path=str(folder / "collection.anki2"),
                backup_path=str(source),
                media_folder=str(folder / "collection.media"),
                media_db=str(folder / "collection.media.db2"),
            )
            validate_profile(folder)
        except Error:
            raise
        except Exception as error:
            raise Error(
                422, "invalid_archive", "Could not import Anki package"
            ) from error
        safety = backend.backups.create(backend.close_profiles, "before_import")
        current = backend.root / name / "mnemo.sqlite3"
        if current.exists():
            shutil.copy2(current, folder / "mnemo.sqlite3")
            clear_transport(folder)
        independent_audio = backend.root / name / "audio-library"
        if independent_audio.exists():
            shutil.copytree(independent_audio, folder / "audio-library", symlinks=True)
        (folder / "profile.json").write_text(json.dumps({"learner_id": learner}))
        backend.backups.install(staging, replace_all=False)
    dashboard = backend.profile(learner).dashboard()
    return {
        "imported": True,
        "phrases": dashboard["phrases"],
        "safety_backup": safety["id"],
    }
