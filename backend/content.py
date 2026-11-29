"""Keep translation and optional explanation together in Anki's Answer field."""

import html
from html.parser import HTMLParser

if __package__:
    from .library import field_text
else:
    from library import field_text

_VOID = {
    "br",
    "hr",
    "img",
    "input",
    "meta",
    "link",
    "wbr",
    "area",
    "base",
    "embed",
    "source",
    "track",
    "param",
    "col",
}


class _AnswerParts(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.answer = []
        self.explanation = []
        self.depth = 0
        self.found = False

    def append(self, text):
        (self.explanation if self.depth else self.answer).append(text)

    def handle_starttag(self, tag, attrs):
        if (
            not self.depth
            and tag == "div"
            and dict(attrs).get("data-mnemo-explanation") == "1"
        ):
            self.depth = 1
            self.found = True
            return
        if self.depth and tag not in _VOID:
            self.depth += 1
        self.append(self.get_starttag_text())

    def handle_startendtag(self, tag, attrs):
        self.append(self.get_starttag_text())

    def handle_endtag(self, tag):
        if self.depth and tag not in _VOID:
            self.depth -= 1
            if not self.depth:
                return
        self.append(f"</{tag}>")

    def handle_data(self, data):
        self.append(data)

    def handle_entityref(self, name):
        self.append(f"&{name};")

    def handle_charref(self, name):
        self.append(f"&#{name};")


class _ExplanationText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)

    def handle_starttag(self, tag, attrs):
        if tag == "br":
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("div", "p", "li"):
            self.parts.append("\n")


def read_answer(collection, value):
    parser = _AnswerParts()
    parser.feed(value)
    if not parser.found:
        return field_text(collection, value), ""
    explanation = _ExplanationText()
    explanation.feed("".join(parser.explanation))
    return field_text(collection, "".join(parser.answer)), "".join(
        explanation.parts
    ).strip()


def write_answer(answer, explanation):
    if not explanation:
        return html.escape(answer)
    return (
        '<div data-mnemo-answer="1">'
        + html.escape(answer).replace("\n", "<br>")
        + '</div><div data-mnemo-explanation="1" style="margin-top:16px;padding:14px 16px;'
        "background:#e7f3ee;border:1px solid #cfe8dd;border-radius:9px;"
        'text-align:left;font-size:15px;line-height:1.6;">'
        + html.escape(explanation).replace("\n", "<br>")
        + "</div>"
    )
