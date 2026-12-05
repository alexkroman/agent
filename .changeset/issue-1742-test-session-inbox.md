---
"@alexkroman1/aai-ui": minor
---

`createTestSession()` from `@alexkroman1/aai-ui/testing` now drives the real
`useInbox()`. A `useInbox()` mounted over a test session holds `session.inbox`
instead of opening a `WS /inbox` socket. `session.inbox.deliver(notice)` hands a
notice to the hook through its real busy, playback and `onNotice` path, plus the
same repeat rules as a socket. It returns `"ack"` or `"busy"`. Assign
`session.inbox.connected` to drop or restore the inbox. `session.inbox.options`
is the hook's last options. Specs no longer need to mock `useInbox`. Pass
`inbox: false` to keep the real socket for a spec that stubs `WebSocket` itself.
