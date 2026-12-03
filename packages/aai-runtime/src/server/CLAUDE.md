---
summary: >-
  The server: `createAgentServer` as the front door — self-hosted workflows,
  serverless hosts, and what it forwards
read_when: >-
  editing anything under `src/server/`
---

# aai-runtime `server/`

Package-wide rules are in [`../../CLAUDE.md`](../../CLAUDE.md); the flat `src/`
modules' in [`../CLAUDE.md`](../CLAUDE.md). Outside this directory, import its
`index.ts` only (`guard-invariants` rule 37).

## `createAgentServer` is the front door

Three servers, picked by what the caller HAS: an agent definition →
`createAgentServer`; no agent, callers bring theirs → `createHostServer`; a
runtime built elsewhere or later (the guest harness, `aai dev`) →
`createServerForRuntime`, the layer the other two wrap. The `GuestHost` FIELD
for it is still named `createRuntimeServer` (`guest-host.ts`), because shipped
harnesses read it across SDK versions.

### Self-hosted durable workflows: there is no world to start

The replay engine executes a run in THIS process off the agent's own
`workflows`. What `createAgentServer` owes is:

- **`publishWorkflowStepEnv()` at CONSTRUCTION**, only when the agent declares
  workflows (it writes a module-global, so publishing unconditionally leaks one
  test's env into the next; `unstubEnvs` only undoes `vi.stubEnv`). It publishes
  the AGENT env, not `providerEnv`, so a step sees exactly what `.env` declares.
  Construction, not `listen()`, because a host that binds `AgentServer.node`
  itself never calls `listen()`.
- **The delivery door**: `handleWorkflowRequest` is composed into
  `createServerForRuntime`'s `request` hook, wired identically to `aai dev` and
  the harness, with no `allowRemote` — so `POST /workflow-queue` answers 401 (no
  platform queue to vouch for it; in-process timers deliver).
- **A test must boot a workflow through this door** — `aai-cli`'s `e2e.test.ts`
  and the `pack + build + boot` subset do.
- The scaffold's `server.mjs` promises `PUBLIC_URL` and `DATABASE_URL`
  forwarding; `ensureWorkflowJournalSchema` is on the public barrel for the same
  reason (see "The tables come WITH the database" in
  `../workflow/journal/backends/postgres.ts`).
- Host mode (`createHostServer`) wires no workflows: its caller-supplied agents
  declare none.

### A server is HANDED to a serverless host, never started by one

`AgentServer.node` is the wired `node:http` server, because a serverless
platform (Vercel's Node runtime) wants `export default <http.Server>` and binds
the socket itself.

- **`port` is asked of the server, not latched by `listen()`**, and `close()`
  gates on `httpServer.listening`, so a socket bound through `node` is really
  released.
- **Anything `listen()` does that is not the BIND is a bug** — it runs in dev
  and silently not in production. `listen()` is the bind plus the boot line.
- **A serverless host gets no WebSocket** (`/websocket`, `/phone` unreachable);
  the HTTP surface is unaffected, which is all a `mode: "workflow-app"` app
  needs.
- **`server.mjs` still calls `listen()`**: `npm start` owns its lifecycle
  (`PORT`, boot line, signal handlers). A serverless deployment is a second,
  tiny entry module, not a mode of that one.

### `createAgentServer` forwards what only it can

An option the front door does not carry is unreachable, because dropping to
`createRuntime` + `createServerForRuntime` means restating every derived field
by hand. So:

- `page` and `telephony` are read off the AGENT (`telephony` defaults to no
  carrier), with an explicit field still winning; `name` and `greeting` are
  derived.
- **`env` is forwarded minus the host gate**, through `agentServerEnv`
  (`env.ts`, shared with the guest). `createServerForRuntime` reads
  `AAI_WORKFLOW_API_TOKEN` (closes `/workflows/*`), `AAI_SESSION_EVENTS_TOKEN`,
  and `DATABASE_URL` (where an upload's record lives) from it; the host-mode key
  is excluded because `?host=1` would run a caller's agent on the operator's
  credentials. "Belongs to the other door" is not a safe reason to drop an
  option.
- **`agent-server-forwarding.ts` is the enforcement**: every `RuntimeOptions`
  member is on `AgentServerOptions` or on `UnforwardedRuntimeOption` with a
  reason. `ForwardingGap`, `StaleExcuse`, `RedundantExcuse` and `TypeDrift` must
  be `never`; a violation fails `tsc` and the build (the spec beside it is
  type-level and cannot fail on its own).
- **A forwarding spec must take the door a caller takes**, not call
  `createServerForRuntime` directly.
- Reasons for each unforwarded member (sandbox seams, `stt`/`llm`/`tts`, two
  tuning numbers) are at the deny-list entry. Forward one when somebody needs it
  — `runCode` was, for `AAI_RUN_CODE=deno` (`packages/aai-cli/CLAUDE.md`).

## The access gate (`gate`, `expose`) is the outermost boundary

`access-gate.ts`, wired into `createServerForRuntime` ahead of `/health` and
both embedder hooks, for HTTP and upgrades alike; `createAgentServer` and
`createHostServer` forward both fields. Unset, the server is unchanged.

- **One parse, handed on verbatim.** `canonicalRequestUrl` refuses (400) a
  target that is not origin-form, hides a separator or dot (`%2f`, `%5c`, `%2e`,
  `%00`, `\`), has an empty segment, or that WHATWG parsing rewrites; the
  dispatch then reads exactly the string the gate classified.
- **Behind a gate the caller never names the client**: every `client` param is
  deleted, an identified request gets the identity's, a public one none.
  `identify` answering anything but a non-empty `client` is a 500, never a pass
  (an empty one would be one tenant for every such user).
- **`routeFamily` classifies with the dispatch's own `routeMatches`**, path
  only, so each handler's claim is a subset of its family. A new route in
  `SERVER_ROUTES` or `WORKFLOW_CALLBACK_ROUTES` owes a family there, or it is
  classified `page`.
- **Gated default exposure excludes `workflows` and `sessionEvents`**: both read
  records by id (and a run's `clientId` comes from its body), which a query
  rewrite cannot scope.
- **Families whose callers prove themselves are public behind a gate**:
  `webhook` (the URL's token is the credential) always, `phone` only when the
  server checks carrier signatures (`phoneVerified`); an unverified exposed
  `/phone` warns at boot, since no carrier sends an identity.
- **An anonymous page load is redirected with `next=`** (a local target only),
  and a load OF the redirect path is a 401, never a loop.
- **Per-client provider keys live on the RUNTIME**
  (`RuntimeOptions.credentials`, screened once in
  `providers/client-credentials.ts`); the server reads them with
  `clientCredentialsOf(runtime)` and REQUIRES a `gate` when there are any —
  without one `?client=` is caller-chosen, so construction throws. Asked before
  the handshake, beside a resume's ownership read; a throw or a bad name
  destroys the socket. `{ keys }` REPLACE the runtime's provider keys for the
  session (`SessionStartOptions.credentials` → one `providerEnv` for the
  transport, `ctx.generate`, `ctx.delegate`); `{ refuse }` refuses the session
  with its reason (`SessionRefusedError`, as `sessionContext` does). Never
  `ctx.env`.
- **Every failure is one request's** (500, or a raw 500 on the socket), logged;
  a malformed config throws at construction. The decision table is
  `access-gate.test.ts` (no port, `node.emit`); the wire is
  `access-gate.scenario.test.ts`.

## `cookieSignIn` is the app-side half of the door (`/auth`)

`cookie-sign-in.ts` serves `/login`, `/auth/start`, `/auth/callback`, `/logout`
(and `/auth/dev` only when `devLogin` is set) under `basePath`; `user(req)`
reads the session cookie. Its `user`/`handle` are `this`-free so they plug into
a request gate as `identify`/`handle`. The provider (`start` / `finish`) and
page markup stay the app's.

- **Both cookies are `createSessionToken` tickets under keys DERIVED per
  purpose** from `secret`, so a session cookie is never a `WS /websocket`
  ticket, nor a flow cookie a session — even with one secret for all three.
- **`Secure` comes from `publicUrl`, the TLS socket, or `X-Forwarded-Proto` only
  with `trustProxy`** — an unconfigured proxy header is never trusted.
- **The callback needs the 10-minute flow cookie** (PKCE S256 verifier, state,
  `next`, the provider's `carry`); `state` is compared in constant time unless
  the provider sets `echoesState: false` (hosted auth that runs its own).
- **The login page is told fixed messages** (`?error=` is a code), and `next`
  passes `safeReturnPath` — no reflected text, no open redirect. A failed
  callback keeps the flow's `next` on its `/login?error=` redirect.
- **The flow cookie fits a browser**: `next` is capped at 512, `carry` at 1024
  (past it: 500, reported), and the cookie is checked against 4 KB.
- **Every same-named cookie is tried** (`readCookies`): a forged one ahead of
  the real one (sibling domain, narrower `Path`) must not hide it.
- **`onSignIn` throwing REFUSES the sign-in** (fails closed).
- **`/auth/dev` answers only a same-origin loopback POST with no forwarding
  header**, and **`/logout` clears only for a same-origin POST or a GET whose
  `Sec-Fetch-Site` is `same-origin`/`none`** — anything else is login/logout
  CSRF and gets a sign-out button instead (`isSameOrigin`).
