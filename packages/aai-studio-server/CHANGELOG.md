# aai-studio-server

## 0.14.13

### Patch Changes

- e707327: Add `stepTranscribeDelete(id)` to `@alexkroman1/aai/step`: deletes a transcript
  job with the transcription family's key and deadline, resolves
  `{ deleted: false }` on a 404 so a replayed undo is safe, and classifies every
  other refusal like submit and poll. `stubTranscribe` answers the new `delete`
  leg, and `meeting-recap-agent`'s compensation is now
  `orFail(stepTranscribeDelete)`. The studio prompt's copy of the authoring guide
  mentions it.
- e707327: Type `webSearch` and `visitWebpage` (`@alexkroman1/aai/tools`) with their real
  results: `webSearch` answers `WebSearchHit[] | ToolFailure` (a top-level array
  of `{ title, url, description }`) and `visitWebpage` answers
  `WebPage | ToolFailure` (`{ url, content }`, plus `truncated`/`totalChars` when
  capped). Both types are exported from `@alexkroman1/aai/tools`. Breaking for
  types only: neither function takes a type parameter any more, so a caller
  passing one (e.g. `webSearch<{ results?: … }>`) must drop it, and reading
  `.results` off a search is now a compile error, as it was always `undefined` at
  run time. `fetchJson<T>` is unchanged. Fixes `research-planner-agent`, whose
  `search` tool answered "No results." for every successful search.
- 18a3880: The SDK's doc comments and the shipped templates now describe the replay engine
  as it is: durability is `ctx.step(...)`, and "the engine" retries a step. They
  no longer mention `"use step"` / `"use workflow"` directives, a builder that
  scans `workflows/`, or the removed Workflow DevKit. `publicWebhookUrl`'s doc
  names the webhook route it composes. The studio's coding agent is told the same
  rule: a workflow body lives in `workflows/*.ts`, and clocks, randomness and
  network calls go inside a `ctx.step(...)` callback.
- e707327: Studio front-end: every font size is a step of the @theme type scale instead of
  an arbitrary text-[Npx], so identical text gets identical leading. New steps:
  text-2xs, text-step, text-lede, text-md, text-title, text-headline, text-hero;
  guard-invariants rule 40 bans text-[Npx] in aai-studio-client/src.
- Updated dependencies [79c00a0]
- Updated dependencies [cccdb13]
- Updated dependencies [e707327]
- Updated dependencies [1c5711a]
- Updated dependencies [e707327]
- Updated dependencies [d25636e]
- Updated dependencies [0caa5fe]
- Updated dependencies [e707327]
- Updated dependencies [d25636e]
- Updated dependencies [0caa5fe]
- Updated dependencies [1c5711a]
- Updated dependencies [d25636e]
- Updated dependencies [d9c27a1]
- Updated dependencies [79c00a0]
- Updated dependencies [8353f69]
- Updated dependencies [0caa5fe]
- Updated dependencies [79c00a0]
- Updated dependencies [d25636e]
- Updated dependencies [d25636e]
- Updated dependencies [af5ec08]
- Updated dependencies [e707327]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [9727c63]
- Updated dependencies [79c00a0]
- Updated dependencies [a5a38d8]
- Updated dependencies [d25636e]
- Updated dependencies [e707327]
- Updated dependencies [e707327]
- Updated dependencies [e707327]
- Updated dependencies [79c00a0]
- Updated dependencies [aebf5d1]
- Updated dependencies [0caa5fe]
- Updated dependencies [e321ddf]
- Updated dependencies [1c5711a]
- Updated dependencies [f95b485]
- Updated dependencies [e707327]
- Updated dependencies [056861e]
- Updated dependencies [b7835fd]
- Updated dependencies [0caa5fe]
- Updated dependencies [d25636e]
- Updated dependencies [1c5711a]
- Updated dependencies [79c00a0]
- Updated dependencies [01919cf]
- Updated dependencies [4ac432c]
- Updated dependencies [79c00a0]
- Updated dependencies [e3d117d]
- Updated dependencies [0caa5fe]
- Updated dependencies [aebf5d1]
  - @alexkroman1/aai-ui@0.29.0
  - @alexkroman1/aai@0.29.0
  - @alexkroman1/aai-runtime@0.29.0
  - aai-server@0.5.0
  - aai-studio-client@0.7.35

## 0.14.12

### Patch Changes

- Updated dependencies [e6ce3fb]
  - @alexkroman1/aai-runtime@0.28.0
  - @alexkroman1/aai@0.28.0
  - aai-server@0.4.6
  - aai-studio-client@0.7.34
  - @alexkroman1/aai-ui@0.28.0

## 0.14.11

### Patch Changes

- 44a3a6f: Studio's SDK prompt names AssemblyAI-STT-3.7-Realtime-Agent as the default STT
  model.
- Updated dependencies [e5f1574]
- Updated dependencies [44a3a6f]
  - @alexkroman1/aai-ui@0.27.0
  - @alexkroman1/aai@0.27.0
  - aai-server@0.4.5
  - aai-studio-client@0.7.33
  - @alexkroman1/aai-runtime@0.27.0

## 0.14.10

### Patch Changes

- Updated dependencies [634ab80]
- Updated dependencies [634ab80]
  - @alexkroman1/aai@0.26.1
  - @alexkroman1/aai-runtime@0.26.1
  - aai-server@0.4.4
  - aai-studio-client@0.7.32
  - @alexkroman1/aai-ui@0.26.1

## 0.14.9

### Patch Changes

- Updated dependencies [b84ac92]
- Updated dependencies [b84ac92]
- Updated dependencies [b84ac92]
  - @alexkroman1/aai-runtime@0.26.0
  - @alexkroman1/aai@0.26.0
  - aai-server@0.4.3
  - aai-studio-client@0.7.31
  - @alexkroman1/aai-ui@0.26.0

## 0.14.8

### Patch Changes

- Updated dependencies [857dd64]
- Updated dependencies [527baa3]
  - @alexkroman1/aai@0.25.0
  - @alexkroman1/aai-runtime@0.25.0
  - aai-server@0.4.2
  - aai-studio-client@0.7.30
  - @alexkroman1/aai-ui@0.25.0

## 0.14.7

### Patch Changes

- 5be57fd: Default AssemblyAI TTS to the voice AssemblyAI's docs default to: `aai-kyla`
  (`ASSEMBLYAI_TTS_DEFAULT_VOICE`, was `aai-jane`). With `language` set and no
  `voice`, `assemblyAITts()` and `stepSpeak()` now pick the service's default for
  that language (`es` → `aai-antonioluis`, `de` → `aai-magdalena`, `it` →
  `aai-giada`, `fr` → `aai-donatien`, `pt` → `aai-nelson`).
  `ASSEMBLYAI_TTS_VOICES` is now the docs' current list of 34 starter voices (it
  listed 11 older ones), so a voice from the docs no longer warns as unknown.
- Updated dependencies [5be57fd]
  - @alexkroman1/aai@0.24.0
  - @alexkroman1/aai-runtime@0.24.0
  - aai-server@0.4.1
  - aai-studio-client@0.7.29
  - @alexkroman1/aai-ui@0.24.0

## 0.14.6

### Patch Changes

- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
- Updated dependencies [d477713]
- Updated dependencies [cedc74f]
- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
  - @alexkroman1/aai@0.23.0
  - aai-server@0.4.0
  - @alexkroman1/aai-runtime@0.23.0
  - @alexkroman1/aai-ui@0.23.0
  - aai-studio-client@0.7.28

## 0.14.5

### Patch Changes

- Updated dependencies [f731152]
- Updated dependencies [295c305]
- Updated dependencies [f731152]
- Updated dependencies [f731152]
- Updated dependencies [8a6701d]
- Updated dependencies [f731152]
  - @alexkroman1/aai-ui@0.22.0
  - @alexkroman1/aai-runtime@0.22.0
  - @alexkroman1/aai@0.22.0
  - aai-server@0.3.5
  - aai-studio-client@0.7.27

## 0.14.4

### Patch Changes

- Updated dependencies [70e2bd4]
- Updated dependencies [3df3ae0]
- Updated dependencies [3df3ae0]
- Updated dependencies [1db54e0]
- Updated dependencies [f37609a]
  - @alexkroman1/aai-ui@0.21.0
  - @alexkroman1/aai@0.21.0
  - @alexkroman1/aai-runtime@0.21.0
  - aai-server@0.3.4
  - aai-studio-client@0.7.26

## 0.14.3

### Patch Changes

- Updated dependencies [b0f4c1e]
- Updated dependencies [2d58270]
  - @alexkroman1/aai@0.20.0
  - @alexkroman1/aai-runtime@0.20.0
  - aai-server@0.3.3
  - aai-studio-client@0.7.25
  - @alexkroman1/aai-ui@0.20.0

## 0.14.2

### Patch Changes

- Updated dependencies [3d11776]
  - @alexkroman1/aai@0.19.2
  - @alexkroman1/aai-runtime@0.19.2
  - aai-server@0.3.2
  - aai-studio-client@0.7.24
  - @alexkroman1/aai-ui@0.19.2

## 0.14.1

### Patch Changes

- Updated dependencies [195da8e]
  - @alexkroman1/aai@0.19.1
  - @alexkroman1/aai-runtime@0.19.1
  - aai-server@0.3.1
  - aai-studio-client@0.7.23
  - @alexkroman1/aai-ui@0.19.1

## 0.14.0

### Minor Changes

- 5ae3655: Update dependencies. Tracing now runs on OpenTelemetry 3: install
  `@opentelemetry/sdk-trace` (it replaces `@opentelemetry/sdk-trace-base`) at ^3,
  with the other OTel peers at their 3.x / 0.301 lines. Formatting moves to Biome
  2.6 and Prettier 3.10. Also fixes `isPrivateIp`: a malformed address could leave
  the bogon screen's shared state poisoned, so the next check failed open.
  Unparseable addresses are now refused.

### Patch Changes

- Updated dependencies [6307108]
- Updated dependencies [efaadfb]
- Updated dependencies [ac622a2]
- Updated dependencies [c849604]
- Updated dependencies [5ae3655]
- Updated dependencies [cad7bf8]
- Updated dependencies [5ec6afc]
- Updated dependencies [2dbf3c0]
- Updated dependencies [fa16f3d]
- Updated dependencies [de5f82a]
- Updated dependencies [41a74f5]
  - @alexkroman1/aai@0.19.0
  - @alexkroman1/aai-runtime@0.19.0
  - aai-server@0.3.0
  - aai-studio-client@0.7.22
  - @alexkroman1/aai-ui@0.19.0

## 0.13.2

### Patch Changes

- Updated dependencies [502507c]
  - @alexkroman1/aai-runtime@0.18.2
  - aai-server@0.2.11
  - @alexkroman1/aai@0.18.2
  - @alexkroman1/aai-ui@0.18.2
  - aai-studio-client@0.7.21

## 0.13.1

### Patch Changes

- Updated dependencies [dea550d]
  - @alexkroman1/aai-runtime@0.18.1
  - aai-server@0.2.10
  - @alexkroman1/aai@0.18.1
  - @alexkroman1/aai-ui@0.18.1
  - aai-studio-client@0.7.20

## 0.13.0

### Minor Changes

- e7cc510: Voice input for the studio composer via AssemblyAI's dictation API, with every
  piece available to framework users. The SDK adds `transcribeDictation()`,
  `handleDictationRequest()` (a web-standard `Request → Response` dictation route:
  body cap, call, `{ text } | { error }` reply) and the `DICTATION_*` limits on
  `@alexkroman1/aai/experimental`; `stepTranscribeSync` now builds on
  `transcribeDictation`. aai-ui adds `useDictation` (record one clip, hand it to
  your `transcribe` callback, get the words back; `buttonProps` and `disabled` for
  the mic button), `dictationTranscriber` (the matching `transcribe`) and
  `appendDictation`. The studio gains `POST /studio/dictation` on the caller's own
  key and a mic button in the chat composer.

### Patch Changes

- 21ec93b: Studio: rotating the account API key releases the old key's owner mapping, so
  its holder's CLI no longer lands in the rotating account's scope; DELETE …/file
  deletes an empty file and 404s a name only the file map's prototype holds
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [ac38a37]
- Updated dependencies [1f6553d]
- Updated dependencies [f1a994b]
- Updated dependencies [1f6553d]
- Updated dependencies [f1a994b]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [5a7e065]
- Updated dependencies [1f6553d]
- Updated dependencies [21ec93b]
- Updated dependencies [f40ff5e]
- Updated dependencies [1f6553d]
- Updated dependencies [6a967bc]
- Updated dependencies [5a7e065]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [e7cc510]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [f40ff5e]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1d6304d]
- Updated dependencies [90f9990]
- Updated dependencies [1f6553d]
- Updated dependencies [fccf609]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [af9fb16]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
  - @alexkroman1/aai-runtime@0.18.0
  - @alexkroman1/aai@0.18.0
  - @alexkroman1/aai-ui@0.18.0
  - aai-server@0.2.9
  - aai-studio-client@0.7.19

## 0.12.1

### Patch Changes

- Updated dependencies [a8a37ac]
- Updated dependencies [eb14ffe]
- Updated dependencies [1418d62]
- Updated dependencies [b1d73be]
- Updated dependencies [1262e21]
- Updated dependencies [8f93cca]
- Updated dependencies [130bc0c]
  - @alexkroman1/aai@0.17.0
  - @alexkroman1/aai-runtime@0.17.0
  - aai-server@0.2.8
  - @alexkroman1/aai-ui@0.17.0
  - aai-studio-client@0.7.18

## 0.12.0

### Minor Changes

- 06d09d5: AssemblyAI streaming TTS now follows the documented API
  (https://www.assemblyai.com/docs/tts): it dials
  wss://tts.us.assemblyai.com/v1/ws (or tts.eu.assemblyai.com, which
  assemblyAIPipeline({ region: "eu" }) now selects), sends voice_id instead of the
  retired voice param, and splits Generate text at the 2000-character per-frame
  cap, so a long stepSpeak no longer fails. Breaking: voices are voice_id slugs —
  assemblyAITts({ voice: "aai-jane" }), not "jane" — and ASSEMBLYAI_TTS_VOICES is
  now a tuple of the 11 library slugs, every one of which speaks all six
  languages; ttsVoiceIds, ttsVoiceInfo and AssemblyAITtsVoiceInfo are removed (use
  z.enum(ASSEMBLYAI_TTS_VOICES)), as is the voice/language mismatch check.

### Patch Changes

- f5ca0c1: Keep deployed agents reachable through a platform deploy: a shutting-down
  replica hands its agent guests off to the fleet instead of draining them (a
  draining guest held its sandbox name and refused every new session for up to ten
  minutes), and a guest sandbox now stops the moment its harness exits, releasing
  its name.
- f5ca0c1: Studio: a replica going down in a deploy now drains its coding-agent sandboxes
  (bounded) before terminating them, and the client regenerates a turn whose
  sandbox dropped mid-stream instead of showing an error.
- Updated dependencies [f5ca0c1]
- Updated dependencies [06d09d5]
  - aai-server@0.2.7
  - @alexkroman1/aai@0.16.0
  - @alexkroman1/aai-runtime@0.16.0
  - aai-studio-client@0.7.17
  - @alexkroman1/aai-ui@0.16.0

## 0.11.32

### Patch Changes

- 983511d: Offer studio starter prompts for eleven more templates: hotel reception, travel
  concierge, technical support, front desk, home assistant, executive inbox,
  applicant screening, research planner, topic briefing, push-to-talk notes and
  the word game.
- Updated dependencies [b2e8001]
- Updated dependencies [265e845]
  - aai-server@0.2.6
  - @alexkroman1/aai@0.15.5
  - @alexkroman1/aai-runtime@0.15.5
  - @alexkroman1/aai-ui@0.15.5
  - aai-studio-client@0.7.16

## 0.11.31

### Patch Changes

- Updated dependencies [d6bf377]
- Updated dependencies [effb401]
  - @alexkroman1/aai-ui@0.15.4
  - aai-server@0.2.5
  - aai-studio-client@0.7.15
  - @alexkroman1/aai@0.15.4
  - @alexkroman1/aai-runtime@0.15.4

## 0.11.30

### Patch Changes

- d87b9ff: Studio GitHub: route the OAuth code exchange and the user-installations check
  through Octokit (`@octokit/oauth-methods`, `@octokit/plugin-paginate-rest`)
  instead of raw fetch, and recognise GitHub errors by `RequestError`.
- e870563: Studio prompt: the coding agent now ends a turn that adds a secret-reading tool
  with a "Secrets to set" list naming each secret, what it is for, and where to
  get it.
- 4a291dd: Studio packages reuse shared SDK helpers (runCapped, LogLine/formatLogTime,
  estimateMessageTokens, walkWorkspaceFiles, ai UI-message helpers) instead of
  hand-rolled copies; the studio adopt fetch now aborts on timeout.
- 04c1b13: Studio: the home sidebar lists projects most recently worked on first, like
  other coding agents' chat lists, instead of alphabetically.
- Updated dependencies [4a291dd]
  - @alexkroman1/aai@0.15.3
  - aai-server@0.2.4
  - @alexkroman1/aai-runtime@0.15.3
  - aai-studio-client@0.7.14
  - @alexkroman1/aai-ui@0.15.3

## 0.11.29

### Patch Changes

- 887fc58: Studio project header is one row split at the chat column: pane tabs and preview
  chrome move into the top bar, the canvas toolbar row is gone, and Live status
  shows as a dot on Publish
- 3ba3a1e: Studio home sidebar: quieter project search with multi-term matching, match
  highlighting, and keyboard shortcuts (/, Enter, Esc, arrows)
- aai-server@0.2.3
  - @alexkroman1/aai@0.15.2
  - @alexkroman1/aai-runtime@0.15.2
  - @alexkroman1/aai-ui@0.15.2
  - aai-studio-client@0.7.13

## 0.11.28

### Patch Changes

- a03cdca: Slim the studio to voice agents only: remove the Voice agent / Workflow project
  kind (one system prompt, one starter list), the API, Workflows and Logs panes,
  the public /studio/api/<slug> page, and the Secrets pane's .env paste box. The
  Twilio and Telnyx webhook URLs move to the Settings pane.
- 9ed592e: Studio Code pane says the project's code is the user's to keep, and links to
  GitHub sync where the platform has it.
- af984c9: Redesign the studio UI: a builder layout with the chat column beside one framed
  canvas whose toolbar holds the pane tabs and a browser bar for the UI pane
  (reload, desktop/phone, open in a tab); consecutive tool calls fold into one
  step row; a card composer; sentence-case controls on one spacing and
  control-height system; Log out moves into the Account panel. Also restores
  markdown list bullets in the chat (a stale Tailwind @source path dropped every
  aai-ui class).
- Updated dependencies [89737d1]
- Updated dependencies [a03cdca]
- Updated dependencies [9ed592e]
  - @alexkroman1/aai-runtime@0.15.1
  - aai-server@0.2.2
  - @alexkroman1/aai-ui@0.15.1
  - aai-studio-client@0.7.12
  - @alexkroman1/aai@0.15.1

## 0.11.27

### Patch Changes

- Updated dependencies [1949e58]
  - aai-server@0.2.1

## 0.11.26

### Patch Changes

- Updated dependencies [851a4ab]
  - @alexkroman1/aai@0.15.0
  - aai-server@0.2.0
  - @alexkroman1/aai-runtime@0.15.0
  - aai-studio-client@0.7.11
  - @alexkroman1/aai-ui@0.15.0

## 0.11.25

### Patch Changes

- Updated dependencies [d266c27]
  - aai-server@0.1.5
  - @alexkroman1/aai@0.14.4
  - @alexkroman1/aai-runtime@0.14.4
  - aai-studio-client@0.7.10
  - @alexkroman1/aai-ui@0.14.4

## 0.11.24

### Patch Changes

- Updated dependencies [d648b81]
  - @alexkroman1/aai@0.14.3
  - @alexkroman1/aai-runtime@0.14.3
  - aai-server@0.1.4
  - aai-studio-client@0.7.9
  - @alexkroman1/aai-ui@0.14.3

## 0.11.23

### Patch Changes

- Updated dependencies [d66b0c3]
- Updated dependencies [d66b0c3]
- Updated dependencies [f7c51dc]
  - aai-server@0.1.3
  - @alexkroman1/aai@0.14.2
  - @alexkroman1/aai-runtime@0.14.2
  - aai-studio-client@0.7.8
  - @alexkroman1/aai-ui@0.14.2

## 0.11.22

### Patch Changes

- Updated dependencies [7554cd0]
  - @alexkroman1/aai-ui@0.14.1
  - aai-server@0.1.2
  - aai-studio-client@0.7.7
  - @alexkroman1/aai@0.14.1
  - @alexkroman1/aai-runtime@0.14.1

## 0.11.21

### Patch Changes

- 5fa348b: Pay down debt-report ledgers: share the cause-chain walk, the runtime-file copy
  and the tool-message list normalizer; drop four `as never` casts behind typed
  seams
- 016e6ee: Slow test tiers are vitest projects selected with --project; no runtime change.
- 8820f2c: Replace truthiness-guarded conditional spreads with explicit presence checks
  (omitUndefined, != null, === true), so an empty-string body forwarded to a guest
  is no longer dropped; guard-invariants rule 22 is now enforced at zero.
- 0bc4deb: Studio guest: the end-of-turn TURN-COMPLETE sync now waits for in-flight
  workspace checkpoints, so a stale mid-turn checkpoint can no longer land after
  it; and a session-init for a different project arriving during the sandbox's
  first install is refused instead of being handed a session over the first
  project's tree.
- b77171d: Studio idle reaping binds the sandbox with `await using`, so it is terminated
  even if a release step throws; the remaining hand-rolled waits use the shared
  primitives.
- d6ed79e: Studio client test suites assert through jest-dom matchers and type through
  user-event (test-only; the client's devDependencies change).
- 5fa348b: Give every module a co-located test and remove every vi.mock: collaborators the
  specs used to mock by module are now optional injected seams that default to the
  real implementation
- 2dcbe80: Refuse an over-size secret update with a 413 before anything is written: the 64
  KiB env cap is now checked on the merged project record and on every agent's
  merged env, so a refused PUT no longer leaves the value in the project record.
  The per-slug secret PUT and a deploy with an oversized env answer 413 instead of
  500, and a project record already over the cap is applied name-by-name at deploy
  with a warning instead of failing silently.
- Updated dependencies [5fa348b]
- Updated dependencies [016e6ee]
- Updated dependencies [f6aa687]
- Updated dependencies [3c0d0dd]
- Updated dependencies [67f7354]
- Updated dependencies [8820f2c]
- Updated dependencies [f869b6a]
- Updated dependencies [b77171d]
- Updated dependencies [66953d5]
- Updated dependencies [dd2e1db]
- Updated dependencies [99400e3]
- Updated dependencies [5fa348b]
- Updated dependencies [5ded42b]
- Updated dependencies [a9267f2]
- Updated dependencies [3969f74]
- Updated dependencies [99400e3]
- Updated dependencies [2dcbe80]
  - @alexkroman1/aai@0.14.0
  - aai-server@0.1.1
  - @alexkroman1/aai-runtime@0.14.0
  - aai-studio-client@0.7.6
  - @alexkroman1/aai-ui@0.14.0

## 0.11.20

History before the `0.x` reset lives in git.
