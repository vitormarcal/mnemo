"""Independent audio files and listening queues; never creates Anki notes."""

import hashlib
import math
import os
import re
import shutil
import time
import uuid
from pathlib import Path

import mutagen

if __package__:
    from .errors import Error
    from .playlist import Playlist
else:
    from errors import Error
    from playlist import Playlist

MAX_UPLOAD = 100 * 1024 * 1024
TYPES = {
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/ogg": "ogg",
    "audio/flac": "flac",
    "audio/webm": "webm",
    "audio/mp4": "m4a",
}


def text(value, maximum, required=False):
    if (
        not isinstance(value, str)
        or len(value) > maximum
        or any(ord(c) < 32 and c not in "\n\t" for c in value)
    ):
        raise Error(422, "validation_error", "Invalid audio details")
    value = value.strip()
    if required and not value:
        raise Error(422, "validation_error", "An audio title is required")
    return value


class AudioLibrary(Playlist):
    def __init__(self, profile, folder):
        super().__init__(profile, "audio_library")
        self.folder = Path(folder) / "audio-library"
        self.folder.mkdir(exist_ok=True)
        self.db.execute("""CREATE TABLE IF NOT EXISTS audio_library_items (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
            filename TEXT NOT NULL UNIQUE, content_type TEXT NOT NULL,
            digest TEXT NOT NULL UNIQUE, duration REAL, size INTEGER NOT NULL,
            created INTEGER NOT NULL, transcript TEXT NOT NULL DEFAULT ''
        )""")
        columns = {
            row[1] for row in self.db.execute("PRAGMA table_info(audio_library_items)")
        }
        if "transcript" not in columns:
            self.db.execute(
                "ALTER TABLE audio_library_items ADD COLUMN transcript TEXT NOT NULL DEFAULT ''"
            )

    def item(self, audio_id):
        if not isinstance(audio_id, str) or not re.fullmatch(r"[0-9a-f]{32}", audio_id):
            raise Error(404, "not_found", "Audio not found")
        row = self.db.execute(
            "SELECT * FROM audio_library_items WHERE id=?", (audio_id,)
        ).fetchone()
        if not row:
            raise Error(404, "not_found", "Audio not found")
        return row

    def file_path(self, row):
        # Storage names are generated here, never taken from uploaded filenames.
        filename = row["filename"]
        if not re.fullmatch(r"[0-9a-f]{32}\.(mp3|wav|ogg|flac|webm|m4a)", filename):
            raise Error(404, "not_found", "Audio file not found")
        path = self.folder / filename
        if path.is_symlink() or not path.is_file():
            raise Error(404, "not_found", "Audio file not found")
        return path

    def resolve_media(self, track_id):
        row = self.item(track_id)
        self.file_path(row)
        return row["digest"], row["duration"]

    def save_duration(self, track_id, duration):
        self.db.execute(
            "UPDATE audio_library_items SET duration=? WHERE id=?", (duration, track_id)
        )

    def file(self, audio_id):
        row = self.item(audio_id)
        return {
            "path": str(self.file_path(row)),
            "content_type": row["content_type"],
            "version": row["digest"],
            "size": row["size"],
        }

    def upload(self, path, content_type, title, description=""):
        title, description = text(title, 200, True), text(description, 1000)
        source = Path(path)
        if content_type not in TYPES or source.is_symlink() or not source.is_file():
            raise Error(422, "invalid_audio", "Invalid audio file")
        size = source.stat().st_size
        if not 0 < size <= MAX_UPLOAD:
            raise Error(413, "audio_too_large", "Audio must not exceed 100 MiB")
        with source.open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        if self.db.execute(
            "SELECT 1 FROM audio_library_items WHERE digest=?", (digest,)
        ).fetchone():
            raise Error(409, "duplicate_audio", "This audio is already in your library")
        try:
            audio = mutagen.File(source)
            duration = float(audio.info.length) if audio is not None else None
            if duration is not None and (not math.isfinite(duration) or duration <= 0):
                raise ValueError("Invalid duration")
            if audio is None and content_type != "audio/webm":
                raise ValueError("Audio not recognized")
        except (mutagen.MutagenError, ValueError, OSError) as error:
            raise Error(
                422, "invalid_audio", "The file is not a valid audio"
            ) from error
        audio_id = uuid.uuid4().hex
        filename = f"{audio_id}.{TYPES[content_type]}"
        destination = self.folder / filename
        temporary = self.folder / f".{audio_id}.upload"
        try:
            with source.open("rb") as incoming, temporary.open("xb") as outgoing:
                shutil.copyfileobj(incoming, outgoing, 1024 * 1024)
                outgoing.flush()
                os.fsync(outgoing.fileno())
            temporary.replace(destination)
            directory = os.open(self.folder, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
            self.db.execute(
                "INSERT INTO audio_library_items(id,title,description,filename,content_type,digest,duration,size,created) VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    audio_id,
                    title,
                    description,
                    filename,
                    content_type,
                    digest,
                    duration,
                    size,
                    time.time_ns(),
                ),
            )
        except Exception:
            temporary.unlink(missing_ok=True)
            destination.unlink(missing_ok=True)
            raise
        return self.public_track(self.track(self.item(audio_id)))

    def track(self, row):
        progress = self.execute(
            "SELECT * FROM playlist_progress WHERE note_id=? AND version=?",
            (row["id"], row["digest"]),
        ).fetchone()
        return {
            "note_id": row["id"],
            "question": row["title"],
            "answer": row["description"],
            "transcript": row["transcript"],
            "version": row["digest"],
            "duration": row["duration"],
            "position": progress["position"] if progress else 0,
            "listened": progress["listened"] if progress else 0,
            "plays": progress["plays"] if progress else 0,
        }

    def tracks(self, deck_id=None):
        if deck_id:
            raise Error(422, "validation_error", "The audio library has no deck filter")
        settings = self.settings()
        order = {nid: index for index, nid in enumerate(settings["order"])}
        tracks = []
        for row in self.db.execute(
            "SELECT * FROM audio_library_items ORDER BY created DESC, id DESC"
        ):
            try:
                self.file_path(row)
            except Error:
                continue
            tracks.append(self.track(row))
        tracks.sort(key=lambda track: order.get(track["note_id"], len(order)))
        return tracks, settings

    @staticmethod
    def public_track(track):
        return {
            "id": track["note_id"],
            "title": track["question"],
            "description": track["answer"],
            **{
                key: value
                for key, value in track.items()
                if key not in ("note_id", "question", "answer")
            },
        }

    def page(self, **args):
        result = super().page(**args)
        result["items"] = [self.public_track(track) for track in result["items"]]
        result["resume_audio_id"] = result.pop("resume_note_id")
        return result

    def update(self, audio_id, title, description="", transcript=None):
        existing = self.item(audio_id)
        title, description = text(title, 200, True), text(description, 1000)
        if transcript is None:
            transcript = existing["transcript"]
        else:
            if isinstance(transcript, str):
                transcript = transcript.replace("\r\n", "\n").replace("\r", "\n")
            transcript = text(transcript, 200000)
        self.db.execute(
            "UPDATE audio_library_items SET title=?,description=?,transcript=? WHERE id=?",
            (title, description, transcript, audio_id),
        )
        return self.public_track(self.track(self.item(audio_id)))

    def delete(self, audio_id, confirm=False):
        if confirm is not True:
            raise Error(422, "validation_error", "Confirm audio deletion")
        row = self.item(audio_id)
        path = self.folder / row["filename"]
        # Validate the generated name before deleting anything on disk.
        if not re.fullmatch(
            r"[0-9a-f]{32}\.(mp3|wav|ogg|flac|webm|m4a)", row["filename"]
        ):
            raise Error(404, "not_found", "Audio file not found")
        self.db.execute("BEGIN IMMEDIATE")
        with self.db:
            self.db.execute("DELETE FROM audio_library_items WHERE id=?", (audio_id,))
            self.execute("DELETE FROM playlist_progress WHERE note_id=?", (audio_id,))
            settings = self.settings()
            settings["order"] = [nid for nid in settings["order"] if nid != audio_id]
            settings["excluded"] = [
                nid for nid in settings["excluded"] if nid != audio_id
            ]
            if settings["current"] == audio_id:
                settings["current"] = None
            self.save(settings)
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass  # An orphan file is safer than an item whose deletion was rolled back.
        return {"deleted": True}
