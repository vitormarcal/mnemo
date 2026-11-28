"""Read-only collection queries and disposable indexes derived from native notes."""

import html
import re
import unicodedata

from anki.utils import split_fields


def field_text(collection, value):
    # Desktop's editor may add HTML. Plain Mnemo text is escaped before storage.
    if "<" in value:
        return collection._backend.html_to_text_line(
            text=value, preserve_media_filenames=False
        )
    return html.unescape(value)


def phrase_key(value):
    return " ".join(unicodedata.normalize("NFC", value).split()).casefold()


class PhraseLibrary:
    def __init__(self, collection, model):
        self.col = collection
        self.model = model
        fields = collection.models.field_map(model)
        self.question_field = fields["Question"][0]
        self.external_field = fields["ExternalId"][0]
        self.loaded = False
        self.questions = {}
        self.external_ids = set()
        self.words = {}
        self.stats = {}

    def _index(self, note_id, fields):
        question = field_text(self.col, fields[self.question_field])
        self.questions.setdefault(phrase_key(question), note_id)
        self.external_ids.add(html.unescape(fields[self.external_field]))
        self.words[note_id] = {
            word.casefold() for word in re.findall(r"\w+(?:['’]\w+)*", question)
        }

    def _load(self):
        if self.loaded:
            return
        for note_id, fields in self.col.db.all(
            "SELECT id,flds FROM notes WHERE mid=? ORDER BY id", self.model["id"]
        ):
            self._index(note_id, split_fields(fields))
        self.loaded = True

    def find(self, question):
        self._load()
        return self.questions.get(phrase_key(question))

    def external_exists(self, external_id):
        self._load()
        return external_id in self.external_ids

    def added(self, note):
        if self.loaded:
            self._index(note.id, note.fields)
        self.invalidate_stats()

    def invalidate_stats(self):
        self.stats.clear()

    @staticmethod
    def placeholders(deck_ids):
        return ",".join("?" for _ in deck_ids)

    def summary(self, deck_ids):
        key = tuple(deck_ids)
        if key not in self.stats:
            self._load()
            notes = self.col.db.list(
                f"SELECT c.nid FROM cards c JOIN notes n ON n.id=c.nid WHERE c.did IN ({self.placeholders(deck_ids)}) AND n.mid=?",
                *deck_ids,
                self.model["id"],
            )
            words = set()
            for note_id in notes:
                words.update(self.words[note_id])
            self.stats[key] = {"phrases": len(notes), "unique_words": len(words)}
        return self.stats[key]

    def page(self, deck_ids, before, limit):
        return self.col.db.list(
            f"SELECT c.id FROM cards c JOIN notes n ON n.id=c.nid WHERE c.did IN ({self.placeholders(deck_ids)}) AND n.mid=? AND c.id<? ORDER BY c.id DESC LIMIT ?",
            *deck_ids,
            self.model["id"],
            before,
            limit,
        )

    def next_due_candidates(self, deck_ids, now, today):
        # Only select candidates here; Profile uses its existing native card view.
        candidates = []
        for queues, cutoff in (("1,4", now), ("2,3", today)):
            candidate = self.col.db.scalar(
                f"SELECT id FROM cards WHERE did IN ({self.placeholders(deck_ids)}) AND queue IN ({queues}) AND type!=0 AND due>? ORDER BY due LIMIT 1",
                *deck_ids,
                cutoff,
            )
            if candidate:
                candidates.append(candidate)
        return candidates
