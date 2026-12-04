---
summary: >-
  `aai dev`'s backend: the SDK's own server (loopback bind,
  `AAI_SESSION_SECRET`, host mode and its credential allowlist), plus
  `--tunnel`, `AAI_DEV_SOURCE` and `secret put --local`
read_when: >-
  changing `aai dev`'s server or host mode, `--tunnel`, `AAI_DEV_SOURCE` or
  `secret put --local`
---

# packages/aai-cli — `aai dev`'s server, host mode and dev flags

Moved out of `packages/aai-cli/CLAUDE.md` to keep that auto-loaded guide under
its cap (#1964); the rules are unchanged.

## `aai dev --tunnel`, `AAI_DEV_SOURCE`, `secret put --local`

- **`--tunnel`** (`_dev-tunnel.ts`): cloudflared quick tunnel (binary
  `AAI_CLOUDFLARED_PATH` or `PATH`, never installed) to the PRINTED port; its
  URL becomes `PUBLIC_URL` before the first build. `--on-public-url <cmd>` runs
  with the URL once up and with it EMPTY on exit; a failing hook warns. **The
  hook is its own process group** (`detached`, `shell: true` is `sh -c`), and a
  stop signals the GROUP — SIGTERM, then SIGKILL after `HOOK_KILL_GRACE_MS` — or
  the shell dies and its real work survives. The startup run is bounded
  (`HOOK_STARTUP_TIMEOUT_MS`) and aborted by shutdown; the withdrawal run by
  `HOOK_SHUTDOWN_TIMEOUT_MS`. The tunnel dying exits 1. The scrape excludes
  `api.trycloudflare.com` (a failed request logs it).
- **`AAI_DEV_SOURCE=1`** (`_dev-source.ts`): a `link:`ed SDK runs from `src/`.
  `bin.mjs` adds `@dev/source` to Node's conditions (source CLI only);
  `devSourceViteConfig` adds it to every Vite build, beside Vite's defaults
  (`conditions` replaces them). Opt-in: in-repo suites spawn the source CLI and
  assert the BUILT shape. The default UI still comes from `aai-ui/dist`.
- **`--local`** on `secret put`/`delete` edits `<cwd>/.env` via
  `_dotenv-file.ts`, round-tripped through `parseEnv` (last assignment wins,
  multi-line values, mode kept, new file 0600, atomic rename). Only TOP-LEVEL
  assignments match (`scanAssignments` mirrors how `parseEnv` spans quotes), and
  **every edit is judged by `parseEnv`**: unless exactly the one key changed,
  the file is refused untouched. A symlinked `.env` and a value with `\r` (which
  `parseEnv` deletes) are refused.

## Running the SDK's own server (`aai dev` and host mode)

`createServerForRuntime` (`packages/aai-runtime/src/server/server.ts`) is
`aai dev`'s backend; with no `AAI_SESSION_SECRET` it authenticates no one, so
both defaults fail closed. This package owns `AAI_DEV_HOST`, `hostModeEnv` and
`resolveServerEnv`; `packages/aai/CLAUDE.md`, "Self-hosted server defaults" has
the summary.

- **Binds loopback.** `listen(port, host = DEFAULT_LISTEN_HOST)` is `127.0.0.1`;
  pass `"0.0.0.0"` deliberately. `aai dev` exposes `AAI_DEV_HOST` for
  containers.
- **`AAI_SESSION_SECRET` gates `aai dev`, which mints its own client's ticket
  into `GET /client-config`** (`_dev-session-ticket.ts`, which says why resume
  ownership is waived); a self-hosted server never does.
- **Host mode is opt-in.** A `?host=1` WebSocket lets the client supply the
  agent definition while spending the operator's credentials, so `isHostAllowed`
  requires `AAI_ALLOW_HOST` of `1`/`true`/`yes`/`on`. `aai dev` passes the shell
  value through (`hostModeEnv`), since `resolveServerEnv` surfaces only `.env`
  keys.
- **A host client may bring its own provider credentials.** The handshake's
  `credentials` record is merged over the server env for that connection and
  WINS, so a server holding only `AAI_ALLOW_HOST` spends only callers' keys.
  `createHostServer` (`aai-runtime/server/host-server.ts`, whose module doc has
  the argument) is that server in one call; `defaults` excludes the four
  handshake-owned fields; `examples/host-server` is the runnable shape.
- **The credential allowlist is a security boundary.** Names are screened
  against `ALL_PROVIDER_ENV_VARS`, checked against the SERVER's env before the
  merge. Unbounded, a client could set `DATABASE_URL` (workflow world, upload
  store, session-state backend on its own Postgres) or `AAI_ALLOW_HOST`. Unknown
  names are REJECTED by name, never dropped.
- **A host session with no base agent runs the DEFAULT PIPELINE, not S2S**: with
  no `hostBaseAgent`, one `ASSEMBLYAI_API_KEY` covers STT, LLM gateway and TTS.
- **Host-mode audio pacing is the client's declaration and defaults to paced**
  (`HostConfig.audioLeadMs`: omitted = `CLIENT_AUDIO_LEAD_MS`, number = that
  lead, `null` = unpaced). Unpaced, an S2S reply bursts into the client's buffer
  and a barge-in discards it unheard; paced, `PacedAudioSink.clear()` drops the
  server-side backlog. `null` is only for a harness faster than real time (tau2
  is not).
