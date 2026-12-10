"""Playlist metadata lives in the profile sidecar; Anki media stays authoritative."""

import hashlib
import json
import math
import time
from pathlib import Path

import mutagen

if __package__:
    from .errors import Error
    from .library import field_text
else:
    from errors import Error
    from library import field_text


class Playlist:
    def __init__(self, profile, namespace="playlist"):
        if namespace not in ("playlist", "audio_library"):
            raise ValueError("Invalid playlist namespace")
        self.namespace = namespace
        self.p = profile
        self.db = profile.meta
        self.db.executescript(
            """
            CREATE TABLE IF NOT EXISTS playlist_settings (
                id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS playlist_audio (
                note_id TEXT PRIMARY KEY, version TEXT NOT NULL, duration REAL
            );
            CREATE TABLE IF NOT EXISTS playlist_progress (
                note_id TEXT PRIMARY KEY, version TEXT NOT NULL,
                position REAL NOT NULL DEFAULT 0, listened REAL NOT NULL DEFAULT 0,
                plays INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS playlist_events (
                event_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, created REAL NOT NULL
            );
        """.replace("playlist_", self.namespace + "_")
        )

    def execute(self, query, parameters=()):
        return self.db.execute(
            query.replace("playlist_", self.namespace + "_"), parameters
        )

    def resolve_media(self, track_id):
        return self.media(self.p.get_note(track_id))

    def save_duration(self, track_id, duration):
        self.execute(
            "UPDATE playlist_audio SET duration=? WHERE note_id=?", (duration, track_id)
        )

    def settings(self):
        row = self.execute("SELECT body FROM playlist_settings WHERE id=1").fetchone()
        return (
            json.loads(row[0])
            if row
            else {"order": [], "excluded": [], "current": None}
        )

    def save(self, settings):
        self.execute(
            "INSERT OR REPLACE INTO playlist_settings VALUES(1,?)",
            (json.dumps(settings),),
        )

    def media(self, note):
        filename = self.p.audio_name(note)
        if not filename:
            return None
        path = Path(self.p.col.media.dir()) / filename
        try:
            if path.is_symlink() or not path.is_file():
                return None
            stat = path.stat()
            version = hashlib.sha256(
                f"{filename}:{stat.st_size}:{stat.st_mtime_ns}".encode()
            ).hexdigest()
            cached = self.execute(
                "SELECT version,duration FROM playlist_audio WHERE note_id=?",
                (str(note.id),),
            ).fetchone()
            if cached and cached[0] == version:
                return version, cached[1]
            try:
                audio = mutagen.File(path)
                duration = float(audio.info.length) if audio is not None else None
                if duration is not None and (
                    not math.isfinite(duration) or duration <= 0
                ):
                    duration = None
            except (mutagen.MutagenError, ValueError, OSError):
                duration = None
            self.execute(
                "INSERT OR REPLACE INTO playlist_audio VALUES(?,?,?)",
                (str(note.id), version, duration),
            )
            return version, duration
        except OSError:
            return None

    def tracks(self, deck_id=None):
        deck_ids = self.p.deck_ids(deck_id)
        ids = self.p.col.db.list(
            f"SELECT DISTINCT n.id FROM notes n JOIN cards c ON c.nid=n.id "
            f"WHERE c.did IN ({','.join('?' for _ in deck_ids)}) AND n.mid=? ORDER BY n.id DESC",
            *deck_ids,
            self.p.model["id"],
        )
        settings = self.settings()
        order = {nid: index for index, nid in enumerate(settings["order"])}
        tracks = []
        for nid in ids:
            note = self.p.get_note(str(nid))
            media = self.media(note)
            if not media:
                continue
            version, duration = media
            progress = self.execute(
                "SELECT * FROM playlist_progress WHERE note_id=? AND version=?",
                (str(nid), version),
            ).fetchone()
            tracks.append(
                {
                    "_created": nid,
                    "note_id": str(nid),
                    "question": field_text(self.p.col, note["Question"]),
                    "answer": self.p.note_data(note)["content"]["answer"],
                    "version": version,
                    "duration": duration,
                    "position": progress["position"] if progress else 0,
                    "listened": progress["listened"] if progress else 0,
                    "plays": progress["plays"] if progress else 0,
                }
            )
        tracks.sort(key=lambda item: order.get(item["note_id"], len(order)))
        return tracks, settings

    def page(
        self,
        deck_id=None,
        offset=0,
        limit=50,
        goal=None,
        exclude_note_ids=None,
        sort=None,
    ):
        if type(offset) is not int or offset < 0 or not 1 <= limit <= 100:
            raise Error(422, "validation_error", "Invalid playlist page")
        if goal is not None and (type(goal) is not int or not 1 <= goal <= 2**53 - 1):
            raise Error(422, "validation_error", "Invalid listening goal")
        if exclude_note_ids is not None and (
            not isinstance(exclude_note_ids, list)
            or not all(isinstance(nid, str) for nid in exclude_note_ids)
        ):
            raise Error(422, "validation_error", "Invalid playlist continuation")
        sort = sort or "manual"
        if sort not in (
            "manual",
            "newest",
            "oldest",
            "most_played",
            "least_played",
            "unheard",
        ):
            raise Error(422, "validation_error", "Invalid playlist sort")
        if sort in ("most_played", "least_played") and goal is None:
            raise Error(422, "validation_error", "A listening goal is required")
        tracks, settings = self.tracks(deck_id)
        excluded = set(settings["excluded"])
        visible = [t for t in tracks if t["note_id"] not in excluded]
        excluded_count = len(tracks) - len(visible)
        if sort in ("most_played", "least_played"):
            visible = [
                t
                for t in visible
                if t["plays"] < goal and (t["plays"] > 0 or t["listened"] > 0)
            ]
            visible.sort(
                key=lambda t: (t["plays"], t["listened"], t["_created"], t["note_id"]),
                reverse=sort == "most_played",
            )
        elif sort == "unheard":
            visible = [t for t in visible if t["plays"] == 0 and t["listened"] == 0]
            visible.sort(key=lambda t: (t["_created"], t["note_id"]), reverse=True)
        elif sort in ("newest", "oldest"):
            visible.sort(
                key=lambda t: (t["_created"], t["note_id"]), reverse=sort == "newest"
            )
        if goal is not None:
            # Classify the entire playlist before taking a page, not just its first rows.
            visible.sort(key=lambda track: track["plays"] >= goal)
        loaded = set(exclude_note_ids or [])
        remaining = [t for t in visible if t["note_id"] not in loaded]
        return {
            "items": [
                {k: v for k, v in t.items() if not k.startswith("_")}
                for t in remaining[offset : offset + limit]
            ],
            "next_offset": offset + limit if offset + limit < len(remaining) else None,
            "total": len(visible),
            "excluded": excluded_count,
            "duration": sum(t["duration"] or 0 for t in visible),
            "unknown_duration": sum(t["duration"] is None for t in visible),
            "listened": sum(t["listened"] for t in visible),
            "resume_note_id": settings["current"]
            if any(t["note_id"] == settings["current"] for t in visible)
            else None,
        }

    def edit(
        self,
        action,
        note_id=None,
        deck_id=None,
        before_note_id=None,
        after_note_id=None,
    ):
        tracks, settings = self.tracks(deck_id)
        ids = [t["note_id"] for t in tracks]
        if action == "restore":
            settings["excluded"] = [
                nid for nid in settings["excluded"] if nid not in ids
            ]
        else:
            if note_id not in ids:
                raise Error(404, "not_found", "Audio not found in this playlist")
            if action == "remove":
                settings["excluded"] = list(set(settings["excluded"]) | {note_id})
            elif action == "move":
                visible = [nid for nid in ids if nid not in settings["excluded"]]
                target = before_note_id or after_note_id
                if (
                    bool(before_note_id) == bool(after_note_id)
                    or note_id not in visible
                    or target not in visible
                    or target == note_id
                ):
                    raise Error(422, "validation_error", "Invalid playlist destination")
                ids.remove(note_id)
                destination = ids.index(target) + (1 if after_note_id else 0)
                ids.insert(destination, note_id)
                settings["order"] = ids + [
                    nid for nid in settings["order"] if nid not in ids
                ]
            elif action in ("up", "down"):
                visible = [nid for nid in ids if nid not in settings["excluded"]]
                if note_id not in visible:
                    raise Error(404, "not_found", "Track is excluded")
                index = visible.index(note_id)
                other = index + (-1 if action == "up" else 1)
                if 0 <= other < len(visible):
                    neighbor = visible[other]
                    i, j = ids.index(note_id), ids.index(neighbor)
                    ids[i], ids[j] = ids[j], ids[i]
                settings["order"] = ids + [
                    nid for nid in settings["order"] if nid not in ids
                ]
            else:
                raise Error(422, "validation_error", "Invalid playlist action")
        self.save(settings)
        return {"saved": True}

    def progress(
        self,
        note_id,
        version,
        event_id,
        position,
        listened,
        completed=False,
        duration=None,
    ):
        if (
            not isinstance(event_id, str)
            or not 1 <= len(event_id) <= 100
            or not all(
                type(v) in (int, float) and math.isfinite(v)
                for v in (position, listened)
            )
            or not 0 <= position <= 86400
            or not 0 <= listened <= 60
            or type(completed) is not bool
            or (
                duration is not None
                and (
                    type(duration) not in (float, int)
                    or not math.isfinite(duration)
                    or not 0 < duration <= 86400
                )
            )
        ):
            raise Error(422, "validation_error", "Invalid listening progress")
        media = self.resolve_media(note_id)
        if not media:
            raise Error(404, "not_found", "Audio not found")
        if media[0] != version:
            raise Error(409, "audio_changed", "Audio changed; reload the playlist")
        fingerprint = hashlib.sha256(
            json.dumps(
                [note_id, version, position, listened, completed, duration],
                separators=(",", ":"),
            ).encode()
        ).hexdigest()
        self.execute("BEGIN IMMEDIATE")
        with self.db:
            previous = self.execute(
                "SELECT fingerprint FROM playlist_events WHERE event_id=?", (event_id,)
            ).fetchone()
            if previous and previous[0] != fingerprint:
                raise Error(409, "event_conflict", "Listening event was already used")
            inserted = self.execute(
                "INSERT OR IGNORE INTO playlist_events VALUES(?,?,?)",
                (event_id, fingerprint, time.time()),
            ).rowcount
            if inserted:
                self.execute(
                    "INSERT INTO playlist_progress(note_id,version) VALUES(?,?) "
                    "ON CONFLICT(note_id) DO UPDATE SET version=excluded.version,position=0,listened=0,plays=0 "
                    "WHERE playlist_progress.version!=excluded.version",
                    (note_id, version),
                )
                self.execute(
                    "UPDATE playlist_progress SET position=?,listened=listened+?,plays=plays+? WHERE note_id=?",
                    (position, listened, int(completed), note_id),
                )
                if media[1] is None and duration:
                    self.save_duration(note_id, duration)
                settings = self.settings()
                settings["current"] = note_id
                self.save(settings)
        return dict(
            self.execute(
                "SELECT * FROM playlist_progress WHERE note_id=?", (note_id,)
            ).fetchone()
        )
