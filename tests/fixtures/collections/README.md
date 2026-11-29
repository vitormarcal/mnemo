# Native collection compatibility fixture

`anki-26.9.4.colpkg` is a frozen export from the official Anki 26.9.4 backend,
using Mnemo's note type and its previous FSRS preset. It contains one reviewed phrase and an MP3.
The JSON file records native IDs, memory state and checksums.

This fixture must remain unchanged when upgrading Anki. The compatibility test
imports it using the candidate backend and checks scheduling, history and media.
Add a new versioned fixture when a later release introduces a schema change;
do not regenerate the old fixture simply to make an upgrade test pass.

This is a forward regression check, not a claim that every past/future Anki
Desktop version or an arbitrary third-party collection is supported. Packages
must originate in Mnemo and preserve its note type and decks. The frozen FSRS
fixture remains unchanged to verify historical collection compatibility.
