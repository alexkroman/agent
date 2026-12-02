---
"@alexkroman1/aai-runtime": patch
---

Security: a WebSocket resume (`?sessionId=`) of a session bound to ANOTHER
client (`?client=`) now starts a new session instead of taking it over. The
first client to bind a session owns it; a resume by any other client gets a
fresh session id, replays nothing, and leaves the original session, its live
connection and its client history untouched. Previously such a resume replayed
the owner's whole conversation into the new connection, evicted the owner's
socket, and moved the session into the resumer's client transcript.

A session that names a client whose binding cannot be written now fails its
start (retryably) instead of running unbound, so it can never be resumed as an
anonymous session.
