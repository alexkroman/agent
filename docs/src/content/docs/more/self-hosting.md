---
title: Self-hosting
description: Run an agent as your own Node process, with your own routes and auth.
---

Most people don't need this page. `npm start` already serves the agent on a port
([Run it locally](/agent/deploy/local/)), and `aai build --target <host>` covers
Vercel, Deno Deploy, and Modal ([Deploy anywhere](/agent/deploy/anywhere/)).
Come here when you need to own the boot — your own routes, your own auth, your
own process.

`@alexkroman1/aai-runtime` is the same engine `aai dev` runs, and
`createAgentServer()` is how you build it yourself:

```ts
import { agent } from "@alexkroman1/aai";
import { createAgentServer, withToolsDir } from "@alexkroman1/aai-runtime";
import { defaultClientDir } from "@alexkroman1/aai-ui/client-dir";

const served = await withToolsDir(
  agent({ name: "My Agent" }),
  new URL("./tools/", import.meta.url),
);

const server = createAgentServer({
  agent: served,
  env: {
    ASSEMBLYAI_API_KEY: process.env.ASSEMBLYAI_API_KEY ?? "",
    DATABASE_URL: process.env.DATABASE_URL ?? "",
  },
  clientDir: defaultClientDir(),
  publicUrl: process.env.PUBLIC_URL,
});

await server.listen(3000);
```

`agent` and `env` are the only required options. Four lines carry the whole
difference from a managed deploy:

- **`withToolsDir`** is the entire tool registration — every file in `tools/` is
  a tool. On the platform the CLI's bundler does the same enumeration at build
  time.
- **`env`** is what tool code sees as `ctx.env`, and where provider credentials
  resolve from. Nothing falls back to the host's `process.env` on its own.
  `DATABASE_URL` is the one entry that is more than a credential — see
  "Durability is yours to provision" below.
- **`publicUrl`** is where a third party reaches this deployment. Only
  `ctx.workflows.publicWebhookUrl(token)` reads it.
- **`server.listen(3000)`** binds `127.0.0.1` unless you pass a second argument.
  This server has no request auth of its own.

The runnable version is
[`examples/self-hosted-server`](https://github.com/alexkroman/agent/tree/main/examples/self-hosted-server)
— under thirty lines of code.

## Keeping the project's boot but owning the socket

`createProjectServer` from `@alexkroman1/aai-cli/start` sits between the two. It
builds the server and binds nothing, so you decide how it is served.

Reach for it rather than `createAgentServer()` when what you want to own is the
listening, not the wiring: it loads the artifact `aai build` left, resolves
`.env`, picks up your built `client.tsx`, and creates the Postgres tables — the
whole of `npm start` except the last line. That is the shape a serverless host
needs, since it owns the socket and hands you a request, and
`aai build --target vercel` emits an entry that does exactly this. Use
`createAgentServer()` instead when you want to compose the agent in code, as
above.

## Several users on one server: `gate`

The server takes the caller's identity from a `?client=` the caller writes,
which is fine for one device and wrong for anything with more than one user.
Pass a `gate` and the server decides who each request is — HTTP and WebSocket
alike — before any route sees it:

```ts
import { agent } from "@alexkroman1/aai";
import { createAgentServer } from "@alexkroman1/aai-runtime";

/** Your own session lookup — a signed cookie, a database row. */
function userFromCookie(cookie: string | undefined): string | undefined {
  return cookie?.startsWith("sid=") ? cookie.slice(4) : undefined;
}

const server = createAgentServer({
  agent: agent({ name: "My Agent" }),
  env: { ASSEMBLYAI_API_KEY: process.env.ASSEMBLYAI_API_KEY ?? "" },
  gate: {
    identify: (req) => {
      const user = userFromCookie(req.headers.cookie);
      return user ? { client: user } : undefined;
    },
    public: ["/api/webhooks/*"],
    handle: (_req, res, url) => {
      if (url.pathname !== "/login") return false;
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<form>…</form>");
      return true;
    },
    anonymous: { redirect: "/login" },
  },
});

await server.listen(3000, "0.0.0.0");
```

What the gate guarantees:

- **The caller never names the client.** Every `client` query parameter is
  deleted; a signed-in request gets exactly one, the identity's. `/api/*`,
  `WS /inbox` and `WS /websocket` (resume included) then act for that user.
- **One canonical URL.** An encoded `/`, `\` or `.` in the path, a `..` segment,
  an empty segment or anything the URL parser would rewrite is a 400 before your
  code or a route reads it, so a check and the router cannot disagree about
  which path a request names.
- **`public`** paths (exact, or `/x/*` for `/x` and below) skip `identify` and
  lose `?client=`; `/health` is always public. **`handle`** gets every request
  first, for your sign-in routes. An anonymous page load goes to `redirect`;
  anything else, and every anonymous WebSocket, is a 401.
- **A throw in `identify` or `handle` is that request's 500**, logged, never the
  process's.
- **`/workflows/*` and `/session-events/*` are off behind a gate** — both read
  records by id with no notion of a user. Name them in `expose` to turn them
  back on.

`expose` also works alone: `expose: ["phone"]` serves only the carrier webhook,
`WS /phone` and `/health`, which is a phone-only deployable.
`createProjectServer` and `executeStart` from `@alexkroman1/aai-cli/start` take
the same two options, so a gated project keeps `npm start`'s boot by calling
`executeStart({ cwd, gate })` from its own `server.mjs`. The `aai start` command
itself takes no gate.

## Durability is yours to provision

The platform gives an agent somewhere to keep things. Off it, you do, and it is
one variable.

With a `DATABASE_URL` in that `env`, session state and durable workflow runs go
to your Postgres. Without one they live in **this process's memory**, and a
restart forgets them. The boot line says which it picked, so this is never a
guess.

You do not have to migrate it. `createAgentServer()` creates the tables it owns
— two for session state, five for the run journal — before it binds, because the
tables come with whoever owns the database and a self-hosted deployment has no
migration step to hang them off.

Several processes can create them at once — `aai start --workers`, or containers
booting together — because each batch runs behind a Postgres advisory lock. With
`--workers`, a `DATABASE_URL` is what lets a call survive its worker crashing,
and what workflows need to run on more than one worker. See
[Using every core](/agent/deploy/local/#using-every-core---workers).

That creation is best-effort by design. A role that may not `CREATE`, because
your own migration already made them, gets one warning and keeps serving.
`ensureSessionStateSchema` and `ensureWorkflowJournalSchema` are exported from
`@alexkroman1/aai-runtime` for exactly that operator, and running them yourself
is safe either way.

### Keeping the tables private: `AAI_DB_SCHEMA`

By default the tables go in `public`. They hold session transcripts and run
inputs, so a database that serves `public` over HTTP exposes them. Supabase
does: PostgREST serves `public`, and its default privileges grant the `anon` and
`authenticated` roles every table the `postgres` role creates there. Anyone
holding your project's anon key could then read and write them.

Two things protect them:

- **Every table the runtime creates gets row-level security, with no policies.**
  Only the role that owns a table can read or write it, along with superusers
  and roles with `BYPASSRLS`. The runtime connects as the role that created its
  tables, so it is unaffected. The anon key gets no rows. If a table was created
  by another role (your own migration, say), the runtime leaves it as it is.
- **`AAI_DB_SCHEMA=aai`** moves the tables into a schema of their own. Set it
  beside `DATABASE_URL` in the same `env` (a project's `.env`, or the `env` you
  hand `createAgentServer`). The boot creates the schema if it is missing and
  creates the tables there. Every connection the runtime opens then has its
  `search_path` pinned to that schema. PostgREST does not serve a schema you
  have not listed, and no default privileges grant it to `anon`.

```sh
DATABASE_URL=postgres://postgres:…@db.example.supabase.co:5432/postgres
AAI_DB_SCHEMA=aai
```

The name must be lowercase letters, digits and underscores. The server refuses
to start on anything else rather than fall back to `public`.

Some cautions:

- **Setting it on a deployment that already has data starts from empty tables.**
  The old rows stay in `public`. Move them first, for example with
  `alter table public.aai_session_state set schema aai;` for each `aai_*` table,
  then set the variable.
- **Grant a table to another role and that role sees nothing**, because RLS
  without policies denies it. Add a policy for it, or run the runtime as the
  owner.
- **The `search_path` is sent when each connection starts.** A connection pooler
  that does not pass startup parameters through refuses the connection or
  ignores the setting. Behind Supabase's pooler, use the direct connection or
  session mode (port 5432).

If you run `ensureSessionStateSchema` and `ensureWorkflowJournalSchema`
yourself, pass the same value as `schema`.

`PUBLIC_URL` is the other half, and it only matters if a workflow hands a URL to
somebody else. Behind a proxy that URL is not the socket the server binds, so it
is never sniffed.

:::note Without `publicUrl`, `ctx.workflows.publicWebhookUrl(token)` throws and
names the option. That beats minting a `127.0.0.1` callback that fails days
later on someone else's server. :::

## What doesn't come with you

`run_code` needs a sandbox and refuses outside one — unless the server's own
environment sets `AAI_RUN_CODE=deno`, which runs each call in its own `deno`
process with no network, file or env access (Deno 2 on `PATH`, or
`AAI_DENO_PATH`).

Everything else — tools, state, workflows, telephony, your own UI — runs the
same code, against infrastructure you supply. The section above is the whole
list of what that means in practice.

## Next

- [CLI reference](/agent/cli/) — `aai build`, and the flags that feed this
- [Deploy anywhere](/agent/deploy/anywhere/) — when a generated target is enough
