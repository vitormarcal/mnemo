"""Complete, checksummed snapshots and crash-recoverable profile replacement."""

import hashlib
import json
import os
import re
import shutil
import sqlite3
import tarfile
import tempfile
import time
import uuid
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from anki.collection import Collection
from anki.notes import NoteFieldsCheckResult

if __package__:
    from .content import read_answer
    from .errors import Error
    from .library import field_text
else:
    from content import read_answer
    from errors import Error
    from library import field_text

PROFILE = re.compile(r"[0-9a-f]{64}")
BACKUP = re.compile(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{12}\.tar\.gz")
MAX_EXPANDED = 4 * 1024**3


def sync_dir(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def write_json(path, value):
    temporary = path.with_suffix(".tmp")
    with temporary.open("w") as file:
        json.dump(value, file)
        file.flush()
        os.fsync(file.fileno())
    temporary.replace(path)
    sync_dir(path.parent)


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def profiles(root):
    return sorted(
        p
        for p in root.iterdir()
        if PROFILE.fullmatch(p.name) and p.is_dir() and not p.is_symlink()
    )


def validate_profile(folder):
    collection = None
    try:
        collection = Collection(str(folder / "collection.anki2"))
        model = collection.models.by_name("Mnemo Phrase")
        if not model:
            raise ValueError("Not a Mnemo collection")
        if not {"Question", "Answer", "Audio", "ExternalId"}.issubset(
            collection.models.field_map(model)
        ) or not (
            len(model["tmpls"]) == 1
            or (
                len(model["tmpls"]) == 2
                and "AddReverse" in collection.models.field_map(model)
                and model["tmpls"][1]["name"] == "Reverse"
            )
        ):
            raise ValueError("Unsupported note type")
        if collection.db.scalar("PRAGMA integrity_check") != "ok":
            raise ValueError("Invalid collection")
        unsupported = collection.db.scalar(
            "SELECT count(*) FROM notes WHERE mid!=?", model["id"]
        )
        if unsupported:
            raise ValueError("Unsupported note types")
        external_ids = set()
        for note_id in collection.db.list(
            "SELECT id FROM notes WHERE mid=?", model["id"]
        ):
            note = collection.get_note(note_id)
            question = field_text(collection, note["Question"])
            answer, explanation = read_answer(collection, note["Answer"])
            external = field_text(collection, note["ExternalId"])
            if (
                not question.strip()
                or not answer.strip()
                or max(len(question), len(answer), len(explanation)) > 2000
                or note.fields_check() == NoteFieldsCheckResult.DUPLICATE
                or (external and external in external_ids)
            ):
                raise ValueError("Invalid or duplicate phrases")
            if external:
                external_ids.add(external)
        root = collection.decks.by_name("Mnemo")
        if not root:
            raise ValueError("Missing Mnemo deck")
        managed = collection.decks.deck_and_child_ids(root["id"])
        placeholders = ",".join("?" for _ in managed)
        if collection.db.scalar(
            f"SELECT count(*) FROM cards WHERE did NOT IN ({placeholders})", *managed
        ):
            raise ValueError("Cards outside Mnemo")
    except Exception as error:
        raise Error(
            422,
            "invalid_archive",
            "Use a collection exported from Mnemo, with its note type and decks preserved",
        ) from error
    finally:
        if collection:
            collection.close()


class Backups:
    def __init__(self, root, directory):
        self.root, self.directory = Path(root), Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.transaction = self.root / ".restore"
        self.recover()

    def recover(self):
        if not self.transaction.exists():
            return
        journal = self.transaction / "transaction.json"
        if journal.exists():
            state = json.loads(journal.read_text())
            if state["phase"] != "committed":
                if state["phase"] == "installing":
                    for name in state["new"]:
                        path = self.root / name
                        if path.exists():
                            shutil.rmtree(path)
                previous = self.transaction / "previous"
                if previous.exists():
                    for path in profiles(previous):
                        path.rename(self.root / path.name)
                sync_dir(self.root)
        shutil.rmtree(self.transaction)
        sync_dir(self.root)

    def list(self):
        result = []
        for path in sorted(self.directory.glob("*.tar.gz"), reverse=True):
            if BACKUP.fullmatch(path.name):
                stat = path.stat()
                result.append(
                    {
                        "id": path.name,
                        "created_at": datetime.fromtimestamp(
                            stat.st_mtime, UTC
                        ).isoformat(),
                        "size": stat.st_size,
                    }
                )
        return sorted(result, key=lambda item: item["created_at"], reverse=True)

    def path(self, backup_id):
        if not isinstance(backup_id, str) or not BACKUP.fullmatch(backup_id):
            raise Error(404, "not_found", "Backup not found")
        path = self.directory / backup_id
        if not path.is_file() or path.is_symlink():
            raise Error(404, "not_found", "Backup not found")
        return path

    def create(self, close, reason="manual"):
        close()
        name = (
            datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ-")
            + uuid.uuid4().hex[:12]
            + ".tar.gz"
        )
        output = self.directory / name
        temporary = output.with_suffix(".partial")
        manifest = {"format": 1, "reason": reason, "profiles": [], "files": {}}
        try:
            with tarfile.open(temporary, "w:gz", compresslevel=3) as archive:
                for folder in profiles(self.root):
                    manifest["profiles"].append(folder.name)
                    for path in sorted(folder.rglob("*")):
                        if path.is_symlink():
                            raise Error(
                                422, "invalid_archive", "Symlinks cannot be backed up"
                            )
                        if path.is_file():
                            relative = path.relative_to(self.root).as_posix()
                            manifest["files"][relative] = {
                                "sha256": digest(path),
                                "size": path.stat().st_size,
                            }
                            archive.add(path, arcname=relative, recursive=False)
                encoded = json.dumps(manifest).encode()
                import io

                entry = tarfile.TarInfo("manifest.json")
                entry.size = len(encoded)
                archive.addfile(entry, io.BytesIO(encoded))
            with temporary.open("rb") as file:
                os.fsync(file.fileno())
            temporary.replace(output)
            sync_dir(self.directory)
        finally:
            temporary.unlink(missing_ok=True)
        for old in self.list()[30:]:
            self.path(old["id"]).unlink()
        return next(item for item in self.list() if item["id"] == name)

    def due(self, close):
        current = self.list()
        if profiles(self.root) and (
            not current
            or self.path(current[0]["id"]).stat().st_mtime < time.time() - 21600
        ):
            return self.create(close, "automatic")
        return None

    def unpack(self, source, staging):
        try:
            with tarfile.open(source, "r:gz") as archive:
                members = archive.getmembers()
                if len(members) > 100000:
                    raise ValueError("Too many files")
                manifest_member = archive.getmember("manifest.json")
                if not manifest_member.isfile() or manifest_member.size > 10 * 1024**2:
                    raise ValueError("Invalid manifest")
                manifest = json.load(archive.extractfile(manifest_member))
                if manifest["format"] != 1 or any(
                    not PROFILE.fullmatch(name) for name in manifest["profiles"]
                ):
                    raise ValueError("Invalid format")
                files = manifest["files"]
                if any(
                    not isinstance(v["size"], int)
                    or v["size"] < 0
                    or not re.fullmatch(r"[0-9a-f]{64}", v["sha256"])
                    for v in files.values()
                ):
                    raise ValueError("Invalid file manifest")
                if sum(value["size"] for value in files.values()) > MAX_EXPANDED:
                    raise ValueError("Archive too large")
                seen = set()
                for member in members:
                    if member.name == "manifest.json":
                        continue
                    path = Path(member.name)
                    if (
                        not member.isfile()
                        or member.name not in files
                        or member.name in seen
                        or path.is_absolute()
                        or ".." in path.parts
                        or path.parts[0] not in manifest["profiles"]
                        or member.size != files[member.name]["size"]
                    ):
                        raise ValueError("Invalid archive entry")
                    seen.add(member.name)
                    destination = staging / path
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    with (
                        archive.extractfile(member) as input_file,
                        destination.open("wb") as output,
                    ):
                        shutil.copyfileobj(input_file, output)
                    if digest(destination) != files[member.name]["sha256"]:
                        raise ValueError("Checksum mismatch")
                if seen != set(files):
                    raise ValueError("Missing files")
                for name in manifest["profiles"]:
                    validate_profile(staging / name)
        except Error:
            raise
        except Exception as error:
            raise Error(
                422, "invalid_archive", "Invalid or corrupted Mnemo backup"
            ) from error

    def install(self, staging, replace_all=True):
        # Rename-only transaction. Startup rolls back any interrupted replacement.
        if self.transaction.exists():
            self.recover()
        self.transaction.mkdir()
        previous = self.transaction / "previous"
        previous.mkdir()
        staged = self.transaction / "staged"
        shutil.move(str(staging), staged)
        state = {"phase": "prepared", "new": [p.name for p in profiles(staged)]}
        write_json(self.transaction / "transaction.json", state)
        try:
            for folder in profiles(self.root):
                if not replace_all and folder.name not in state["new"]:
                    continue
                folder.rename(previous / folder.name)
                sync_dir(self.root)
                sync_dir(previous)
            state["phase"] = "installing"
            write_json(self.transaction / "transaction.json", state)
            for folder in profiles(staged):
                folder.rename(self.root / folder.name)
                sync_dir(self.root)
                sync_dir(staged)
            state["phase"] = "committed"
            write_json(self.transaction / "transaction.json", state)
        except Exception:
            self.recover()
            raise
        self.recover()

    def restore(self, backup_id, close):
        source = self.path(backup_id)
        with tempfile.TemporaryDirectory(
            dir=self.root, prefix=".restore-check-"
        ) as directory:
            staging = Path(directory) / "profiles"
            staging.mkdir()
            self.unpack(source, staging)
            # Preview tokens must never survive a collection replacement.
            for folder in profiles(staging):
                sidecar = folder / "mnemo.sqlite3"
                if sidecar.exists():
                    with closing(sqlite3.connect(sidecar)) as database:
                        database.execute("DELETE FROM previews")
                        database.commit()
            safety = self.create(close, "before_restore")
            self.install(staging)
        return {"restored": True, "safety_backup": safety["id"]}
