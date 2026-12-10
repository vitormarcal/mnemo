"""JSON-lines adapter. All collections are accessed on this single thread.

Scheduling is delegated to anki.collection.Collection and its Rust backend.
No scheduling formulas or queue selection rules are implemented here.
"""

from __future__ import annotations

import base64
import contextlib
import fcntl
import hashlib
import html
import importlib.metadata
import json
import os
import re
import sqlite3
import sys
import time
import traceback
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import quote

from anki.collection import Collection
from anki.errors import NotFoundError
from anki.notes import NoteFieldsCheckResult
from anki.scheduler.v3 import SchedulingStates
from google.protobuf.json_format import MessageToDict

if __package__:
    from .audio_library import AudioLibrary
    from .backups import Backups
    from .content import read_answer, write_answer
    from .errors import Error
    from .library import PhraseLibrary, field_text
    from .playlist import Playlist
    from .scheduler import configure_anki
    from .transfers import export_collection, import_collection
else:
    from audio_library import AudioLibrary
    from backups import Backups
    from content import read_answer, write_answer
    from errors import Error
    from library import PhraseLibrary, field_text
    from playlist import Playlist
    from scheduler import configure_anki
    from transfers import export_collection, import_collection

VERSION = importlib.metadata.version("anki")
ENGINE = f"anki/{VERSION}"
RATINGS = {"again": 0, "hard": 1, "good": 2, "easy": 3}
TRANSPORT_RETENTION_SECONDS = 7 * 24 * 60 * 60
MAX_AUDIO = 10 * 1024 * 1024
ROOT_DECK = "Mnemo"


def valid_text(value, label, maximum=200, multiline=False):
    if (
        not isinstance(value, str)
        or not value.strip()
        or len(value) > maximum
        or any(ord(c) < 32 and not (multiline and c in "\n\r\t") for c in value)
    ):
        raise Error(422, "validation_error", f"Invalid {label}")
    return value.strip()


def valid_explanation(value):
    if value is None or value == "":
        return ""
    if (
        not isinstance(value, str)
        or len(value) > 2000
        or any(ord(c) < 32 and c not in "\n\r\t" for c in value)
    ):
        raise Error(422, "validation_error", "Invalid explanation")
    return value.strip()


def timestamp(seconds=None):
    return datetime.fromtimestamp(
        time.time() if seconds is None else seconds, UTC
    ).isoformat()


def native_id(value):
    if not isinstance(value, (str, int)) or not re.fullmatch(
        r"[1-9][0-9]{0,18}", str(value)
    ):
        raise Error(404, "not_found", "Resource not found")
    return int(value)


def audio_bytes(encoded, mime):
    try:
        data = base64.b64decode(encoded, validate=True)
    except (ValueError, TypeError):
        raise Error(422, "invalid_audio", "Invalid audio encoding") from None
    if not 0 < len(data) <= MAX_AUDIO:
        raise Error(413, "audio_too_large", "Audio must contain 1 byte to 10 MiB")
    extensions = {
        "audio/mpeg": "mp3",
        "audio/wav": "wav",
        "audio/ogg": "ogg",
        "audio/flac": "flac",
        "audio/webm": "webm",
        "audio/mp4": "m4a",
    }
    if mime not in extensions:
        raise Error(422, "invalid_audio", "Unsupported audio format")
    return data, extensions[mime]


class Profile:
    def __init__(self, root: Path, learner: str):
        self.learner = learner
        folder = root / hashlib.sha256(learner.encode()).hexdigest()
        folder.mkdir(parents=True, exist_ok=True)
        fresh = not (folder / "collection.anki2").exists()
        self.col = Collection(str(folder / "collection.anki2"))
        # This sidecar stores transport metadata and voice preferences.
        # Anki remains the sole owner of cards, queues, media and review history.
        self.meta = sqlite3.connect(folder / "mnemo.sqlite3", isolation_level=None)
        self.meta.row_factory = sqlite3.Row
        self.meta.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS previews (
                token TEXT PRIMARY KEY, card_id INTEGER NOT NULL, version INTEGER NOT NULL,
                deck_id INTEGER NOT NULL, states BLOB NOT NULL, created REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS requests (
                key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, card_id INTEGER NOT NULL,
                version INTEGER NOT NULL, previous_log INTEGER NOT NULL,
                rating TEXT NOT NULL, interval_seconds INTEGER NOT NULL,
                response TEXT
            );
            CREATE TABLE IF NOT EXISTS phrase_sources (
                note_id INTEGER PRIMARY KEY, audio_id TEXT NOT NULL, title TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS speech_settings (
                deck_id INTEGER PRIMARY KEY, voice TEXT NOT NULL, rate INTEGER NOT NULL
            );
        """)
        source_columns = {
            row[1] for row in self.meta.execute("PRAGMA table_info(phrase_sources)")
        }
        for column in ("anchor", "clip"):
            if column not in source_columns:
                self.meta.execute(
                    f"ALTER TABLE phrase_sources ADD COLUMN {column} TEXT"
                )
        self.meta.execute(
            "CREATE INDEX IF NOT EXISTS phrase_sources_audio ON phrase_sources(audio_id)"
        )
        if "invalidated" not in {
            row[1] for row in self.meta.execute("PRAGMA table_info(requests)")
        }:
            self.meta.execute(
                "ALTER TABLE requests ADD COLUMN invalidated INTEGER NOT NULL DEFAULT 0"
            )
        self.meta.execute("""CREATE TABLE IF NOT EXISTS undo_intents (
            key TEXT PRIMARY KEY, review_key TEXT NOT NULL, review_id TEXT NOT NULL,
            card_id INTEGER NOT NULL, version INTEGER NOT NULL, response TEXT
        )""")
        # Legacy completed records receive a full retry window on migration.
        for table in ("requests", "undo_intents"):
            columns = {
                row[1] for row in self.meta.execute(f"PRAGMA table_info({table})")
            }
            if "completed_at" not in columns:
                self.meta.execute("BEGIN IMMEDIATE")
                with self.meta:
                    self.meta.execute(
                        f"ALTER TABLE {table} ADD COLUMN completed_at REAL"
                    )
                    self.meta.execute(
                        f"UPDATE {table} SET completed_at=? WHERE response IS NOT NULL",
                        (time.time(),),
                    )
            self.meta.execute(
                f"CREATE INDEX IF NOT EXISTS {table}_completed_at ON {table}(completed_at)"
            )
        self.latest_review = None
        self.next_transport_cleanup = 0
        if fresh:
            model = self.col.models.new("Mnemo Phrase")
            for name in ("Question", "Answer", "Audio", "ExternalId"):
                self.col.models.add_field(model, self.col.models.new_field(name))
            template = self.col.models.new_template("Phrase")
            template["qfmt"] = "{{Audio}}<br>{{Question}}"
            template["afmt"] = "{{FrontSide}}<hr id=answer>{{Answer}}"
            self.col.models.add_template(model, template)
            self.col.models.add(model)
            (folder / "profile.json").write_text(
                json.dumps({"learner_id": learner}, ensure_ascii=False)
            )
        self.root_deck = self.col.decks.id(ROOT_DECK)
        self.default_deck = self.col.decks.id(ROOT_DECK + "::Geral")
        if fresh or self.col.is_empty():
            configure_anki(self.col, self.root_deck)
        self.model = self.col.models.by_name("Mnemo Phrase")
        changed = False
        if "AddReverse" not in self.col.models.field_map(self.model):
            self.col.models.add_field(
                self.model, self.col.models.new_field("AddReverse")
            )
            changed = True
        if not any(template["name"] == "Reverse" for template in self.model["tmpls"]):
            template = self.col.models.new_template("Reverse")
            template["qfmt"] = (
                '{{#AddReverse}}<div class="mnemo-reverse-front">{{Answer}}</div>{{/AddReverse}}<style>.mnemo-reverse-front [data-mnemo-explanation]{display:none}</style>'
            )
            template["afmt"] = "{{FrontSide}}<hr id=answer>{{Audio}}<br>{{Question}}"
            self.col.models.add_template(self.model, template)
            changed = True
        if changed:
            self.col.models.save(self.model)
        self.reverse_ord = next(
            index
            for index, template in enumerate(self.model["tmpls"])
            if template["name"] == "Reverse"
        )
        self.library = PhraseLibrary(self.col, self.model)
        self.playlist = Playlist(self)
        self.audio_library = AudioLibrary(self, folder)
        self.recover_pending()
        self.cleanup_transport()

    @property
    def engine(self):
        scheduler = "fsrs" if self.col.get_config("fsrs", False) else "sm2"
        return f"anki/{VERSION};scheduler={scheduler}"

    def close(self):
        self.col.close()
        self.meta.close()

    def deck(self, deck_id=None):
        if deck_id in (None, ""):
            return self.root_deck
        deck = self.col.decks.get(native_id(deck_id), default=False)
        if not deck or not (
            deck["name"] == ROOT_DECK or deck["name"].startswith(ROOT_DECK + "::")
        ):
            raise Error(404, "not_found", "Deck not found")
        return deck["id"]

    def select(self, deck_id=None):
        selected = self.deck(deck_id)
        if self.col.decks.get_current_id() != selected:
            self.col.decks.set_current(selected)
        return selected

    def decks(self):
        prefix = ROOT_DECK + "::"
        return [
            {
                "id": str(d.id),
                "name": d.name[len(prefix) :],
                "speech": self.speech_settings(d.id),
                "can_delete": d.id != self.default_deck,
            }
            for d in self.col.decks.all_names_and_ids()
            if d.name.startswith(prefix)
        ]

    def create_deck(self, name):
        name = valid_text(name, "deck name", 80)
        if any(not part.strip() for part in name.split("::")):
            raise Error(422, "validation_error", "Invalid deck name")
        full = ROOT_DECK + "::" + name
        if self.col.decks.by_name(full):
            raise Error(409, "conflict", "Deck already exists")
        did = self.col.decks.id(full)
        return {
            "id": str(did),
            "name": name,
            "speech": self.speech_settings(did),
            "can_delete": did != self.default_deck,
        }

    def checked_deck_deletion(self, deck_id, confirm):
        if confirm is not True:
            raise Error(422, "validation_error", "Deletion must be confirmed")
        did = self.deck(deck_id)
        if did in (self.root_deck, self.default_deck):
            raise Error(
                409, "protected_deck", "The root and Geral decks cannot be deleted"
            )
        return did

    def delete_deck(self, deck_id, confirm):
        did = self.checked_deck_deletion(deck_id, confirm)
        deck_ids = self.col.decks.deck_and_child_ids(did)
        cards = self.col.db.list(
            f"SELECT id FROM cards WHERE did IN ({self.library.placeholders(deck_ids)})",
            *deck_ids,
        )
        # Anki owns deletion of descendant decks, notes, cards and review logs.
        self.col.decks.remove([did])
        for cid in cards:
            self.meta.execute("DELETE FROM previews WHERE card_id=?", (cid,))
        for deleted_id in deck_ids:
            self.meta.execute(
                "DELETE FROM speech_settings WHERE deck_id=?", (deleted_id,)
            )
        self.library = PhraseLibrary(self.col, self.model)
        self.playlist = Playlist(self)
        self.latest_review = None
        return {
            "deleted": True,
            "deleted_deck_ids": [str(i) for i in deck_ids],
            "deleted_cards": len(cards),
        }

    def speech_settings(self, deck_id):
        row = self.meta.execute(
            "SELECT voice,rate FROM speech_settings WHERE deck_id=?",
            (self.deck(deck_id),),
        ).fetchone()
        return dict(row) if row else {"voice": "en-US-AvaNeural", "rate": 0}

    def set_speech_settings(self, deck_id, voice, rate=0):
        did = self.deck(deck_id)
        if (
            not isinstance(voice, str)
            or not re.fullmatch(r"[A-Za-z0-9-]{1,100}", voice)
            or not isinstance(rate, int)
            or isinstance(rate, bool)
            or not -50 <= rate <= 50
        ):
            raise Error(422, "invalid_speech", "Invalid voice or rate")
        self.meta.execute(
            "INSERT INTO speech_settings VALUES (?,?,?) ON CONFLICT(deck_id) DO UPDATE SET voice=excluded.voice,rate=excluded.rate",
            (did, voice, rate),
        )
        return self.speech_settings(did)

    def get_card(self, card_id):
        try:
            card = self.col.get_card(native_id(card_id))
            self.deck(card.did)
            return card
        except Error:
            raise
        except (NotFoundError, ValueError, TypeError, OverflowError):
            raise Error(404, "not_found", "Card not found") from None

    def get_note(self, note_id):
        try:
            note = self.col.get_note(native_id(note_id))
            if note.mid != self.model["id"]:
                raise ValueError("foreign note type")
            return note
        except (NotFoundError, ValueError, Error):
            raise Error(404, "not_found", "Note not found") from None

    def card_data(self, card):
        stage = {0: "new", 1: "learning", 2: "review", 3: "relearning"}[card.type]
        if card.queue in (1, 4):
            due = card.due
        elif card.queue in (2, 3):
            # Display only. The native scheduler owns eligibility and day boundaries.
            due = (
                self.col.sched.day_cutoff
                + (card.due - self.col.sched.today - 1) * 86400
            )
        else:
            due = time.time()
        return {
            "id": str(card.id),
            "reverse": card.ord == self.reverse_ord,
            "note_id": str(card.nid),
            "deck_id": str(card.did),
            "version": card.reps,
            "state": stage,
            "suspended": card.queue == -1,
            "next_review_at": timestamp(due),
            "interval_days": card.ivl,
            "memory_state": {
                "stability": card.memory_state.stability,
                "difficulty": card.memory_state.difficulty,
            }
            if card.memory_state is not None
            else None,
            "desired_retention": card.desired_retention,
            "lapses": card.lapses,
        }

    @staticmethod
    def note_revision(note):
        return hashlib.sha256(
            json.dumps(note.fields, ensure_ascii=False).encode()
        ).hexdigest()

    def checked_note(self, note_id, expected_revision):
        note = self.get_note(note_id)
        if self.note_revision(note) != expected_revision:
            raise Error(409, "note_changed", "Phrase changed; reload before editing")
        return note

    def edit_note(
        self,
        note_id,
        question,
        answer,
        expected_revision,
        explanation=None,
        audio=None,
        source_clip=None,
        preserve_audio=False,
        source_audio_id=None,
        source_anchor=None,
    ):
        note = self.checked_note(note_id, expected_revision)
        question = valid_text(question, "question", 2000, multiline=True)
        answer = valid_text(answer, "answer", 2000, multiline=True)
        explanation = (
            valid_explanation(explanation)
            if explanation is not None
            else read_answer(self.col, note["Answer"])[1]
        )
        previous_question = note["Question"]
        note["Question"] = html.escape(question)
        if note.fields_check() == NoteFieldsCheckResult.DUPLICATE:
            raise Error(
                409, "duplicate_phrase", "Phrase already exists in this profile"
            )
        source = self.note_data(note)["source"]
        if source_audio_id is not None:
            if source and source["audio_id"] != source_audio_id:
                raise Error(409, "note_changed", "A história de origem foi alterada.")
            self.audio_library.item(source_audio_id)
            if source_anchor is not None:
                self.audio_library.validate_anchor(source_audio_id, source_anchor)
        elif source_anchor is not None:
            raise Error(422, "validation_error", "Informe a história de origem.")
        if source_clip is not None:
            if audio is not None:
                raise Error(
                    422, "validation_error", "Escolha apenas uma fonte de áudio."
                )
            clip_audio_id = source["audio_id"] if source else source_audio_id
            if not clip_audio_id:
                raise Error(
                    422, "validation_error", "Este card não tem história de origem."
                )
            start, end = self.audio_library.validate_clip(clip_audio_id, source_clip)
            source_clip = {"start": start, "end": end}
            audio = self.audio_library.clip(clip_audio_id, source_clip)
        filename = None
        if audio is not None:
            data, extension = audio_bytes(audio["data"], audio["content_type"])
            filename = self.col.media.write_data(
                f"mnemo-{uuid.uuid4()}.{extension}", data
            )
            note["Audio"] = f"[sound:{filename}]"
        elif not preserve_audio and question != field_text(self.col, previous_question):
            note["Audio"] = ""
        note["Question"], note["Answer"] = (
            html.escape(question),
            write_answer(answer, explanation),
        )
        try:
            self.col.update_note(note)
        except Exception:
            if filename:
                self.col.media.trash_files([filename])
            raise
        if not source and source_audio_id is not None:
            self.meta.execute(
                "INSERT INTO phrase_sources(note_id,audio_id,title,anchor,clip) VALUES(?,?,?,?,NULL)",
                (
                    note.id,
                    source_audio_id,
                    self.audio_library.item(source_audio_id)["title"],
                    json.dumps(source_anchor, ensure_ascii=False)
                    if source_anchor is not None
                    else None,
                ),
            )
        if source and not source.get("anchor") and source_anchor is not None:
            self.meta.execute(
                "UPDATE phrase_sources SET anchor=? WHERE note_id=? AND anchor IS NULL",
                (json.dumps(source_anchor, ensure_ascii=False), note.id),
            )
        if audio is not None:
            self.meta.execute(
                "UPDATE phrase_sources SET clip=? WHERE note_id=?",
                (json.dumps(source_clip) if source_clip is not None else None, note.id),
            )
        self.library = PhraseLibrary(self.col, self.model)
        self.playlist = Playlist(self)
        for cid in note.card_ids():
            self.meta.execute("DELETE FROM previews WHERE card_id=?", (cid,))
        return self.note_data(note)

    def delete_note(self, note_id, expected_revision):
        note = self.checked_note(note_id, expected_revision)
        ids = note.card_ids()
        self.col.remove_notes([note.id])
        self.meta.execute("DELETE FROM phrase_sources WHERE note_id=?", (note.id,))
        for cid in ids:
            self.meta.execute("DELETE FROM previews WHERE card_id=?", (cid,))
        self.library = PhraseLibrary(self.col, self.model)
        self.playlist = Playlist(self)
        return {"deleted": True}

    def suspend_card(self, card_id, suspended):
        card = self.get_card(card_id)
        if not isinstance(suspended, bool):
            raise Error(422, "validation_error", "suspended must be a boolean")
        if suspended:
            self.col.sched.suspend_cards([card.id])
        else:
            self.col.sched.unsuspend_cards([card.id])
        self.meta.execute("DELETE FROM previews WHERE card_id=?", (card.id,))
        return self.card_data(self.get_card(card.id))

    def note_data(self, note):
        audio = self.audio_name(note)
        answer, explanation = read_answer(self.col, note["Answer"])
        source = self.meta.execute(
            "SELECT audio_id,title,anchor,clip FROM phrase_sources WHERE note_id=?",
            (note.id,),
        ).fetchone()
        origin = None
        if source:
            origin = {"audio_id": source["audio_id"], "title": source["title"]}
            for key in ("anchor", "clip"):
                if source[key] is not None:
                    origin[key] = json.loads(source[key])
        return {
            "source": origin,
            "reverse_enabled": bool(note["AddReverse"].strip()),
            "id": str(note.id),
            "content": {
                "question": field_text(self.col, note["Question"]),
                "answer": answer,
                "explanation": explanation,
                "audio_url": f"/v1/learners/{quote(self.learner, safe='')}/notes/{note.id}/audio"
                if audio
                else None,
            },
            "external_id": html.unescape(note["ExternalId"]) or None,
            "revision": self.note_revision(note),
        }

    def phrase(self, card):
        return {"card": self.card_data(card), "note": self.note_data(card.note())}

    def native_queue(self, deck_id=None, limit=100):
        self.select(deck_id)
        return self.col.sched.get_queued_cards(fetch_limit=limit)

    def queue(self, deck_id=None, limit=100):
        native = self.native_queue(deck_id, limit)
        return {
            "items": [self.phrase(self.col.get_card(c.card.id)) for c in native.cards],
            "counts": {
                "new": native.new_count,
                "learning": native.learning_count,
                "review": native.review_count,
            },
            "engine": self.engine,
            "undo": self.undo_target(),
        }

    def deck_ids(self, deck_id=None):
        return self.col.decks.deck_and_child_ids(self.deck(deck_id))

    def list_phrases(self, deck_id=None, before=None, limit=50):
        ids = self.library.page(
            self.deck_ids(deck_id),
            native_id(before) if before else 2**63 - 1,
            limit + 1,
        )
        return {
            "items": [self.phrase(self.get_card(cid)) for cid in ids[:limit]],
            "next_cursor": str(ids[limit - 1]) if len(ids) > limit else None,
        }

    def statistics(self, deck_id=None, days=30):
        if isinstance(days, bool) or days not in (0, 30, 90, 365):
            raise Error(
                422,
                "validation_error",
                "Statistics period must be 0, 30, 90 or 365 days",
            )
        deck_ids = self.deck_ids(deck_id)
        # Native did: matches only that deck, so explicitly include descendants.
        search = "(" + " OR ".join(f"did:{did}" for did in deck_ids) + ")"
        graphs = self.col._backend.graphs(search=search, days=days)
        calendar_graphs = (
            graphs if days == 0 else self.col._backend.graphs(search=search, days=0)
        )
        # Graph offsets use Anki's study day, which can roll over after midnight.
        study_date = (
            datetime.fromtimestamp(self.col.sched.day_cutoff).date() - timedelta(days=1)
        ).isoformat()
        return {
            "engine": self.engine,
            "days": days,
            "calendar": {
                "today": study_date,
                "reviews": {
                    str(day): sum(
                        getattr(counts, key)
                        for key in ("learn", "relearn", "young", "mature", "filtered")
                    )
                    for day, counts in calendar_graphs.reviews.count.items()
                },
            },
            "graphs": MessageToDict(
                graphs,
                preserving_proto_field_name=True,
                always_print_fields_with_no_presence=True,
            ),
        }

    def dashboard(self, deck_id=None):
        deck_ids = self.deck_ids(deck_id)
        native = self.native_queue(deck_id, 1)
        now = timestamp()
        future = [
            self.card_data(self.get_card(cid))["next_review_at"]
            for cid in self.library.next_due_candidates(
                deck_ids, time.time(), self.col.sched.today
            )
        ]
        return {
            "pending": native.new_count + native.learning_count + native.review_count,
            **self.library.summary(deck_ids),
            "next_review_at": min((due for due in future if due > now), default=None),
            "decks": self.decks(),
            "engine": self.engine,
        }

    def prepare_phrase(
        self,
        question,
        answer,
        deck_id=None,
        external_id=None,
        explanation=None,
        source_audio_id=None,
        source_clip=None,
        reverse=False,
        source_anchor=None,
    ):
        question = valid_text(question, "question", 2000, multiline=True)
        answer = valid_text(answer, "answer", 2000, multiline=True)
        explanation = valid_explanation(explanation)
        if type(reverse) is not bool:
            raise Error(422, "validation_error", "reverse must be a boolean")
        if source_audio_id is not None:
            self.audio_library.item(source_audio_id)
        if source_anchor is not None:
            if source_audio_id is None:
                raise Error(
                    422, "validation_error", "A história de origem é obrigatória."
                )
            self.audio_library.validate_anchor(source_audio_id, source_anchor)
        if source_clip is not None:
            if source_audio_id is None:
                raise Error(
                    422,
                    "validation_error",
                    "A história de origem é obrigatória para recortar áudio.",
                )
            self.audio_library.validate_clip(source_audio_id, source_clip)
        if self.check_phrase(question)["exists"]:
            # Check all decks before writing either a note or a media file.
            raise Error(
                409, "duplicate_phrase", "Phrase already exists in this profile"
            )
        did = self.deck(deck_id) if deck_id else self.default_deck
        if did == self.root_deck:
            did = self.default_deck
        if external_id:
            external_id = valid_text(external_id, "external_id")
            if self.library.external_exists(external_id):
                raise Error(409, "conflict", "External ID already exists")
        return {
            "question": question,
            "answer": answer,
            "explanation": explanation,
            "deck_id": str(did),
            "external_id": external_id,
        }

    def create_phrase(
        self,
        question,
        answer,
        deck_id=None,
        audio=None,
        external_id=None,
        explanation=None,
        source_audio_id=None,
        source_clip=None,
        reverse=False,
        source_anchor=None,
    ):
        prepared = self.prepare_phrase(
            question,
            answer,
            deck_id,
            external_id,
            explanation,
            source_audio_id,
            source_clip,
            reverse,
            source_anchor,
        )
        question, answer, external_id = (
            prepared["question"],
            prepared["answer"],
            prepared["external_id"],
        )
        did = int(prepared["deck_id"])
        if source_clip is not None:
            if audio is not None:
                raise Error(
                    422,
                    "validation_error",
                    "Escolha entre trecho da história e áudio anexado.",
                )
            start, end = self.audio_library.validate_clip(source_audio_id, source_clip)
            source_clip = {"start": start, "end": end}
            audio = self.audio_library.clip(source_audio_id, source_clip)
        filename = None
        try:
            if audio:
                data, extension = audio_bytes(audio["data"], audio["content_type"])
                filename = self.col.media.write_data(
                    f"mnemo-{uuid.uuid4()}.{extension}", data
                )
            note = self.col.new_note(self.model)
            note["Question"], note["Answer"] = (
                html.escape(question),
                write_answer(answer, prepared["explanation"]),
            )
            note["AddReverse"] = "1" if reverse else ""
            note["ExternalId"] = html.escape(external_id or "")
            note["Audio"] = f"[sound:{filename}]" if filename else ""
            self.col.add_note(note, did)
            self.library.added(note)
            if source_audio_id is not None:
                title = self.audio_library.item(source_audio_id)["title"]
                self.meta.execute(
                    "INSERT INTO phrase_sources(note_id,audio_id,title,anchor,clip) VALUES(?,?,?,?,?)",
                    (
                        note.id,
                        source_audio_id,
                        title,
                        json.dumps(source_anchor, ensure_ascii=False)
                        if source_anchor is not None
                        else None,
                        json.dumps(source_clip) if source_clip is not None else None,
                    ),
                )
        except Exception:
            if filename:
                self.col.media.trash_files([filename])
            raise
        return self.phrase(self.get_card(note.card_ids()[0]))

    def check_phrase(self, question):
        missing = {"exists": False, "note_id": None, "card_id": None, "deck_name": None}
        if isinstance(question, str) and not question.strip():
            return missing
        question = valid_text(question, "question", 2000, multiline=True)
        exists, note_id = self.library.check(question)
        missing["exists"] = exists
        if note_id is not None:
            note = self.col.get_note(note_id)
            card = self.get_card(note.card_ids()[0])
            return {
                "exists": True,
                "note_id": str(note_id),
                "card_id": str(card.id),
                "deck_name": self.col.decks.name(card.did).removeprefix(
                    ROOT_DECK + "::"
                ),
            }
        return missing

    def audio_name(self, note):
        match = re.fullmatch(r"\[sound:([^\[\]\r\n]+)\]", note["Audio"])
        if not match:
            return None
        filename = match.group(1)
        if (
            "/" in filename
            or "\\" in filename
            or "\0" in filename
            or Path(filename).name != filename
        ):
            return None
        if Path(filename).suffix.lower() not in {
            ".mp3",
            ".wav",
            ".ogg",
            ".flac",
            ".webm",
            ".m4a",
        }:
            return None
        return filename

    def audio(self, note_id):
        filename = self.audio_name(self.get_note(note_id))
        if not filename:
            raise Error(404, "not_found", "Audio not found")
        path = Path(self.col.media.dir()) / filename
        if not path.is_file() or path.is_symlink():
            raise Error(404, "not_found", "Audio file not found")
        types = {
            "mp3": "audio/mpeg",
            "wav": "audio/wav",
            "ogg": "audio/ogg",
            "flac": "audio/flac",
            "webm": "audio/webm",
            "m4a": "audio/mp4",
        }
        return {
            "data": base64.b64encode(path.read_bytes()).decode(),
            "content_type": types[path.suffix[1:].lower()],
        }

    def audio_context(self, note_id):
        note = self.get_note(note_id)
        card = self.get_card(note.card_ids()[0])
        return {
            "question": field_text(self.col, note["Question"]),
            "expected_audio": note["Audio"],
            "deck_id": str(card.did),
        }

    def replace_audio(
        self, note_id, question, expected_audio, audio, expected_revision=None
    ):
        note = (
            self.checked_note(note_id, expected_revision)
            if expected_revision is not None
            else self.get_note(note_id)
        )
        if (
            field_text(self.col, note["Question"]) != question
            or note["Audio"] != expected_audio
        ):
            raise Error(
                409,
                "audio_changed",
                "Phrase or audio changed while generating; reload and retry",
            )
        data, extension = audio_bytes(audio["data"], audio["content_type"])
        filename = self.col.media.write_data(f"mnemo-{uuid.uuid4()}.{extension}", data)
        try:
            note["Audio"] = f"[sound:{filename}]"
            self.col.update_note(note)
        except Exception:
            self.col.media.trash_files([filename])
            raise
        self.meta.execute(
            "UPDATE phrase_sources SET clip=NULL WHERE note_id=?", (note.id,)
        )
        # Keep previous media available for native Anki undo/check-media operations.
        return self.note_data(note)

    def preview(self, card_id, deck_id=None):
        selected = self.select(deck_id)
        card = self.get_card(card_id)
        queue = self.native_queue(deck_id, 1000)
        queued = next(
            (entry for entry in queue.cards if entry.card.id == card.id), None
        )
        if queued is None:
            raise Error(409, "not_eligible", "Card is not in the current Anki queue")
        states = queued.states
        token = str(uuid.uuid4())
        self.meta.execute("DELETE FROM previews WHERE created<?", (time.time() - 900,))
        self.meta.execute(
            "INSERT INTO previews VALUES (?,?,?,?,?,?)",
            (
                token,
                card.id,
                card.reps,
                selected,
                states.SerializeToString(),
                time.time(),
            ),
        )
        labels = self.col.sched.describe_next_states(states)
        return {
            "card_id": str(card.id),
            "version": card.reps,
            "review_token": token,
            "engine": self.engine,
            "choices": [
                {
                    "rating": name,
                    "label": re.sub("[\u2066-\u2069]", "", labels[index]),
                    "interval_seconds": self.col.sched._interval_for_state(
                        getattr(states, name)
                    ),
                }
                for name, index in RATINGS.items()
            ],
        }

    def review_result(self, row):
        card = self.get_card(row["card_id"])
        log = self.col.db.first(
            "SELECT id,ease,ivl FROM revlog WHERE cid=? AND id>? ORDER BY id LIMIT 1",
            card.id,
            row["previous_log"],
        )
        if (
            not log
            or log[1] != RATINGS[row["rating"]] + 1
            or card.reps != row["version"] + 1
        ):
            raise Error(409, "recovery_conflict", "Review recovery requires inspection")
        return {
            "review_id": str(log[0]),
            "card_id": str(card.id),
            "version": card.reps,
            "reviewed_at": timestamp(log[0] / 1000),
            "interval_seconds": row["interval_seconds"],
            "engine": self.engine,
            "card": self.card_data(card),
        }

    def undo_target(self):
        target = self.latest_review
        if target and self.col.undo_status().last_step == target["step"]:
            return {"review_id": target["review_id"], "card_id": str(target["card_id"])}
        return None

    def finish_undo(self, row):
        result = {
            "review_id": row["review_id"],
            "card": self.card_data(self.get_card(row["card_id"])),
            "engine": self.engine,
        }
        self.meta.execute("BEGIN IMMEDIATE")
        with self.meta:
            self.meta.execute(
                "UPDATE requests SET invalidated=1 WHERE key=?", (row["review_key"],)
            )
            self.meta.execute("DELETE FROM previews")
            self.meta.execute(
                "UPDATE undo_intents SET response=?,completed_at=? WHERE key=?",
                (json.dumps(result), time.time(), row["key"]),
            )
        self.latest_review = None
        return result

    def recover_undo(self):
        for row in self.meta.execute(
            "SELECT * FROM undo_intents WHERE response IS NULL"
        ).fetchall():
            card = self.get_card(row["card_id"])
            logged = self.col.db.scalar(
                "SELECT count(*) FROM revlog WHERE id=?", int(row["review_id"])
            )
            if card.reps == row["version"] - 1 and not logged:
                self.finish_undo(row)
            elif card.reps == row["version"] and logged:
                self.meta.execute("DELETE FROM undo_intents WHERE key=?", (row["key"],))
            else:
                raise Error(
                    409, "recovery_conflict", "Undo recovery requires inspection"
                )

    def undo_review(self, review_id, key):
        key = valid_text(key, "Idempotency-Key")
        review_id = str(native_id(review_id))
        existing = self.meta.execute(
            "SELECT * FROM undo_intents WHERE key=?", (key,)
        ).fetchone()
        if existing:
            if existing["review_id"] != review_id:
                raise Error(
                    409, "conflict", "Idempotency key was used for another undo"
                )
            return json.loads(existing["response"])
        target = self.undo_target()
        if not target or target["review_id"] != review_id:
            raise Error(
                409,
                "undo_unavailable",
                "Only the latest review in this open collection can be undone",
            )
        latest = self.latest_review
        self.meta.execute(
            "INSERT INTO undo_intents (key,review_key,review_id,card_id,version,response) VALUES (?,?,?,?,?,NULL)",
            (key, latest["key"], review_id, latest["card_id"], latest["version"]),
        )
        self.col.undo()
        row = self.meta.execute(
            "SELECT * FROM undo_intents WHERE key=?", (key,)
        ).fetchone()
        return self.finish_undo(row)

    def recover_pending(self):
        self.recover_undo()
        for row in self.meta.execute(
            "SELECT * FROM requests WHERE response IS NULL"
        ).fetchall():
            card = self.get_card(row["card_id"])
            if card.reps == row["version"]:
                # Anki did not commit an answer. Release the unused key so a
                # fresh preview can be used; no later request can overtake it.
                self.meta.execute("DELETE FROM requests WHERE key=?", (row["key"],))
                continue
            result = self.review_result(row)
            self.meta.execute(
                "UPDATE requests SET response=?,completed_at=? WHERE key=?",
                (json.dumps(result), time.time(), row["key"]),
            )

    def cleanup_transport(self):
        now = time.time()
        if now < self.next_transport_cleanup:
            return
        cutoff = now - TRANSPORT_RETENTION_SECONDS
        protected_key = self.latest_review["key"] if self.undo_target() else None
        self.meta.execute("BEGIN IMMEDIATE")
        with self.meta:
            self.meta.execute("DELETE FROM previews WHERE created<?", (now - 900,))
            self.meta.execute(
                "DELETE FROM undo_intents WHERE response IS NOT NULL AND completed_at<?",
                (cutoff,),
            )
            self.meta.execute(
                """DELETE FROM requests
                   WHERE response IS NOT NULL AND completed_at<?
                   AND (? IS NULL OR key!=?)
                   AND NOT EXISTS (SELECT 1 FROM undo_intents
                                   WHERE review_key=requests.key AND response IS NULL)""",
                (cutoff, protected_key, protected_key),
            )
        self.next_transport_cleanup = now + 3600

    def review(self, card_id, rating, expected_version, review_token, key):
        card_id = native_id(card_id)
        if (
            rating not in RATINGS
            or not isinstance(expected_version, int)
            or isinstance(expected_version, bool)
            or expected_version < 0
        ):
            raise Error(422, "validation_error", "Invalid review rating or version")
        key = valid_text(key, "Idempotency-Key")
        fingerprint = json.dumps(
            [card_id, rating, expected_version, review_token], separators=(",", ":")
        )
        existing = self.meta.execute(
            "SELECT * FROM requests WHERE key=?", (key,)
        ).fetchone()
        if existing:
            if existing["invalidated"]:
                raise Error(
                    409,
                    "review_undone",
                    "This review was undone; request a new preview",
                )
            if existing["fingerprint"] != fingerprint:
                raise Error(
                    409, "conflict", "Idempotency key was used for a different request"
                )
            if existing["response"]:
                return json.loads(existing["response"])
            self.recover_pending()
            existing = self.meta.execute(
                "SELECT * FROM requests WHERE key=?", (key,)
            ).fetchone()
            if existing["response"]:
                return json.loads(existing["response"])
        card = self.get_card(card_id)
        if card.reps != expected_version:
            raise Error(409, "conflict", "Card changed; request a fresh preview")
        token = self.meta.execute(
            "SELECT * FROM previews WHERE token=?", (review_token,)
        ).fetchone()
        if (
            not token
            or token["card_id"] != card.id
            or token["version"] != card.reps
            or token["created"] < time.time() - 900
        ):
            raise Error(
                409, "invalid_preview", "Request a fresh preview before answering"
            )
        self.select(token["deck_id"])
        states = SchedulingStates.FromString(token["states"])
        seconds = self.col.sched._interval_for_state(getattr(states, rating))
        previous_log = self.col.db.scalar(
            "SELECT coalesce(max(id),0) FROM revlog WHERE cid=?", card.id
        )
        if not existing:
            # Commit intent BEFORE calling Anki. On restart, inspect the native
            # revlog to recover a committed answer instead of applying it twice.
            self.meta.execute(
                "INSERT INTO requests (key,fingerprint,card_id,version,previous_log,rating,interval_seconds,response) VALUES (?,?,?,?,?,?,?,NULL)",
                (key, fingerprint, card.id, card.reps, previous_log, rating, seconds),
            )
        card.timer_started = token["created"]
        answer = self.col.sched.build_answer(
            card=card, states=states, rating=RATINGS[rating]
        )
        self.col.sched.answer_card(answer)
        row = self.meta.execute("SELECT * FROM requests WHERE key=?", (key,)).fetchone()
        result = self.review_result(row)
        self.latest_review = {
            "step": self.col.undo_status().last_step,
            "key": key,
            "review_id": result["review_id"],
            "card_id": card.id,
            "version": result["version"],
        }
        self.meta.execute(
            "UPDATE requests SET response=?,completed_at=? WHERE key=?",
            (json.dumps(result), time.time(), key),
        )
        self.meta.execute("DELETE FROM previews WHERE card_id=?", (card.id,))
        return result

    def history(self, card_id, after=0, limit=50):
        card = self.get_card(card_id)
        rows = self.col.db.all(
            "SELECT id,ease,ivl,lastIvl,factor,time,type FROM revlog WHERE cid=? AND id>? ORDER BY id LIMIT ?",
            card.id,
            after,
            limit + 1,
        )
        items = [
            {
                "id": str(r[0]),
                "rating": list(RATINGS)[r[1] - 1] if 1 <= r[1] <= 4 else "manual",
                "interval": r[2],
                "previous_interval": r[3],
                "factor": r[4],
                "duration_ms": r[5],
                "review_type": r[6],
            }
            for r in rows[:limit]
        ]
        return {
            "items": items,
            "next_cursor": str(rows[limit - 1][0]) if len(rows) > limit else None,
        }

    def dispatch(self, operation, args):
        self.recover_pending()
        self.cleanup_transport()
        if operation == "undo_review":
            return self.undo_review(**args)
        if operation == "edit_note":
            return self.edit_note(**args)
        if operation == "delete_note":
            return self.delete_note(**args)
        if operation == "suspend_card":
            return self.suspend_card(**args)
        if operation == "speech_settings":
            return self.set_speech_settings(**args)
        if operation == "prepare_phrase":
            return self.prepare_phrase(**args)
        if operation == "audio_context":
            return self.audio_context(args["note_id"])
        if operation == "replace_audio":
            return self.replace_audio(**args)
        if operation == "decks":
            return self.decks()
        if operation == "delete_deck":
            return self.delete_deck(**args)
        if operation == "create_deck":
            return self.create_deck(args["name"])
        if operation == "list_phrases":
            return self.list_phrases(**args)
        if operation == "audio_library":
            return self.audio_library.page(**args)
        if operation == "audio_library_edit":
            return self.audio_library.edit(**args)
        if operation == "audio_library_progress":
            return self.audio_library.progress(**args)
        if operation == "audio_library_upload":
            return self.audio_library.upload(**args)
        if operation == "audio_library_annotations":
            return self.audio_library.annotations(args["audio_id"])
        if operation == "audio_library_item":
            return self.audio_library.public_track(
                self.audio_library.track(self.audio_library.item(args["audio_id"]))
            )
        if operation == "audio_library_image":
            return self.audio_library.image(args["audio_id"])
        if operation == "audio_library_audio":
            return self.audio_library.file(args["audio_id"])
        if operation == "audio_library_update":
            return self.audio_library.update(**args)
        if operation == "audio_library_delete":
            return self.audio_library.delete(**args)
        if operation == "playlist":
            return self.playlist.page(**args)
        if operation == "playlist_edit":
            return self.playlist.edit(**args)
        if operation == "playlist_progress":
            return self.playlist.progress(**args)
        if operation == "statistics":
            return self.statistics(**args)
        if operation == "dashboard":
            return self.dashboard(args.get("deck_id"))
        if operation == "queue":
            return self.queue(args.get("deck_id"), args.get("limit", 100))
        if operation == "create_phrase":
            return self.create_phrase(**args)
        if operation == "check_phrase":
            return self.check_phrase(args["question"])
        if operation == "card":
            return self.card_data(self.get_card(args["card_id"]))
        if operation == "note":
            return self.note_data(self.get_note(args["note_id"]))
        if operation == "preview":
            return self.preview(**args)
        if operation == "review":
            return self.review(**args)
        if operation == "history":
            return self.history(**args)
        if operation == "audio":
            return self.audio(args["note_id"])
        if operation == "move_card":
            card = self.get_card(args["card_id"])
            did = self.deck(args.get("deck_id"))
            self.col.set_deck(
                [card.id], self.default_deck if did == self.root_deck else did
            )
            self.meta.execute("DELETE FROM previews WHERE card_id=?", (card.id,))
            self.library.invalidate_stats()
            return self.card_data(self.get_card(card.id))
        if operation == "examples":
            examples = [
                (
                    "After he had traveled for some time,",
                    "Depois que ele tinha viajado por algum tempo,",
                ),
                ("There's no place like home.", "Não há lugar como o nosso lar."),
                (
                    "I look forward to hearing from you.",
                    "Estou ansioso para receber notícias suas.",
                ),
                (
                    "She learns something new every day.",
                    "Ela aprende algo novo todos os dias.",
                ),
                (
                    "Take your time. There is no need to rush.",
                    "Vá com calma. Não precisa ter pressa.",
                ),
                (
                    "A little progress each day adds up.",
                    "Um pequeno progresso a cada dia faz a diferença.",
                ),
            ]
            for index, (question, answer) in enumerate(examples):
                try:
                    self.create_phrase(
                        question,
                        answer,
                        args.get("deck_id"),
                        external_id=f"mnemo-example:{self.deck(args.get('deck_id'))}:{index}",
                    )
                except Error as error:
                    if error.status != 409:
                        raise
            return {"added": True}
        raise Error(404, "unknown_operation", "Unknown backend operation")


class Backend:
    def __init__(self, root, backup_dir=None):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.profiles = {}
        self.lock = (self.root / ".lock").open("a+b")
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.lock.close()
            raise Error(
                503,
                "backend_in_use",
                "This data directory is already open in another Mnemo process",
            ) from None
        self.closed = False
        self.backups = Backups(self.root, backup_dir or self.root / "backups")

    def close(self):
        if self.closed:
            return
        self.close_profiles()
        fcntl.flock(self.lock, fcntl.LOCK_UN)
        self.lock.close()
        self.closed = True

    def close_profiles(self):
        for profile in self.profiles.values():
            profile.close()
        self.profiles.clear()

    def call(self, operation, learner, args):
        if operation == "shutdown":
            self.close()
            return {"status": "closed"}
        if self.closed:
            raise Error(503, "backend_closed", "Backend has closed")
        if operation == "health":
            return {"status": "ready", "engine": ENGINE, "anki_version": VERSION}
        if operation == "backup_create":
            return self.backups.create(self.close_profiles)
        if operation == "backup_due":
            return self.backups.due(self.close_profiles)
        if operation == "backup_list":
            return self.backups.list()
        if operation == "backup_file":
            path = self.backups.path(args["id"])
            return {"path": str(path), "filename": path.name}
        if operation == "backup_restore":
            return self.backups.restore(args["id"], self.close_profiles)
        learner = valid_text(learner, "learner_id")
        if operation == "export_collection":
            return export_collection(self, learner)
        if operation == "import_collection":
            return import_collection(self, learner, args["path"])
        if operation == "delete_deck":
            profile = self.profile(learner)
            profile.recover_pending()
            profile.checked_deck_deletion(args["deck_id"], args.get("confirm"))
            backup = self.backups.create(self.close_profiles, "before_delete_deck")
            result = self.profile(learner).dispatch(operation, args)
            return {**result, "safety_backup": backup["id"]}
        if operation == "delete_note":
            self.profile(learner).checked_note(
                args["note_id"], args["expected_revision"]
            )
            self.backups.create(self.close_profiles, "before_delete")
        return self.profile(learner).dispatch(operation, args)

    def profile(self, learner):
        if learner not in self.profiles:
            if len(self.profiles) >= 8:
                oldest = next(iter(self.profiles))
                self.profiles.pop(oldest).close()
            self.profiles[learner] = Profile(self.root, learner)
        return self.profiles[learner]


def main():
    if hasattr(time, "tzset"):
        time.tzset()
    backend = Backend(os.environ["MNEMO_DATA_DIR"], os.environ.get("MNEMO_BACKUP_DIR"))
    try:
        for line in sys.stdin:
            request_id = None
            try:
                request = json.loads(line)
                request_id = request["id"]
                with contextlib.redirect_stdout(sys.stderr):
                    result = backend.call(
                        request["operation"],
                        request.get("learner"),
                        request.get("args", {}),
                    )
                response = {"id": request_id, "result": result}
            except Error as error:
                response = {
                    "id": request_id,
                    "error": {
                        "status": error.status,
                        "code": error.code,
                        "message": error.message,
                    },
                }
            except Exception:
                traceback.print_exc(file=sys.stderr)
                response = {
                    "id": request_id,
                    "error": {
                        "status": 500,
                        "code": "backend_error",
                        "message": "Anki backend operation failed",
                    },
                }
            print(
                json.dumps(response, separators=(",", ":"), ensure_ascii=False),
                flush=True,
            )
    finally:
        with contextlib.redirect_stdout(sys.stderr):
            backend.close()


if __name__ == "__main__":
    main()
