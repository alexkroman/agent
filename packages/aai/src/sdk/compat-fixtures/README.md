# Protocol Compatibility Fixtures

Pinned JSON snapshots of valid wire-format messages. Unlike inline snapshot
tests, these files **never auto-update** — they represent what already-deployed
clients and agents actually send and receive.

## When to create a new version

Create a new `v{N}.json` when you intentionally change the protocol and have
confirmed all deployed clients/agents have been updated. The old fixture stays
to protect any stragglers.

## Rules

- **Never modify** an existing fixture file after it's committed.
- **Never delete** a fixture unless you're certain no deployed code depends on
  that version.
- One example per variant, plus examples with/without optional fields.

## What's covered

- `SessionEvent` — all server-to-client WebSocket JSON messages
- `SessionCommand` — all client-to-server WebSocket JSON messages
- `constants` — wire-format constants (audio format, sample rates, error codes)

The `WS /inbox` frames have their own series, `inbox-v{N}.json`
(`InboxServerFrame` and `InboxClientFrame`), under the same rules: that socket's
clients include firmware, which updates on no schedule of ours.

`KvRequest` was covered until KV support was removed from the SDK (a deliberate
breaking change — the guest RPC no longer has KV operations).

## v1 was retired, and it is the worked example of the rule above

`v1.json` described the protocol before the session event stream: `config` and
`audio_done` declared outside the event vocabulary, event names in a mix of
tenses (`reply_done`, `speech_started`, bare nouns like `agent_state`), commands
sharing one union with events, no `meta` envelope, and a `history` frame the
client used to push its own conversation back in.

Every one of those changed at once, so **no deployed code speaks v1** — nothing
published is depended on yet — and "never delete a fixture unless you're certain
no deployed code depends on that version" is satisfied rather than bent. Keeping
it would have meant a suite asserting that the current schemas still accept a
vocabulary they deliberately do not, i.e. a red gate with no reader.

What it would have protected is real, though, and is the reason this directory
survived the change rather than being deleted with the fixture: the moment there
IS a deployed client, a rename like that one has to arrive as a new `v{N}.json`
beside the old, with the old still passing.

## v3 raised `MAX_TOOL_RESULT_CHARS` from 4000 to 16000

The schemas and messages are v2's; only the cap on a `tool.completed` result
(and an inbound `tool_result`) grew. A client still validating against 4000
rejects a longer frame, so the constant is checked against the newest fixture
only, while v2's messages must still parse.

## v4 renamed the off-grammar event types, and retired v2 and v3 the way v1 went

Every session event name is now `<subject>.<verb>` in camelCase
(`userTranscript.committed`, `agentTranscript.updated`, `userTurn.exceeded`,
`session.timedOut`), gated by `session-event-names.test.ts`. That removes six
variants v2 and v3 pinned, and nothing published depends on either yet, so both
were deleted rather than kept as a red suite: v1's reasoning above, applied
again. v4 is v3's messages under the new names, plus a `userTurn.exceeded`.

## v5 made `session.configured`'s `sessionId` required, and retired v4

Every server has always sent it, and the client's greeting-suppression fallback
for a server that did not (`?resume=1`) is gone, so a handshake without an id is
no longer a valid frame. v5 is v4's messages minus the id-less handshake;
nothing published depends on v4, so it was deleted rather than kept as a red
suite — v1's reasoning above, applied again.

## v6 moved `DEFAULT_STT_SAMPLE_RATE` from 16000 to 24000

Listening and speaking now default to one rate, 24 kHz: the only rate
AssemblyAI's Voice Agent API accepts in either direction. The messages are v5's.
No client depends on the default (every client captures at the `sampleRate`
`session.configured` names), so v5 stays to keep its messages parsing, and the
sample-rate constants are checked against the newest fixture only, as v3 did for
`MAX_TOOL_RESULT_CHARS`.
