# testing

`@alexkroman1/aai-ui/testing` — a session for a `client.tsx`'s specs.

A component under test reads its session through the hooks (`useSession`,
`useSessionId`, `useEvent`, `useInbox`, …), and a real one needs a
microphone, an `AudioContext` and the agent's socket before it reaches
`"listening"`. [createTestSession](#createtestsession) is a session with none of them:
its snapshot is whatever the spec sets with `update`, its methods are
recorded in `calls`, and its `wrapper` puts it where every hook looks — so the hooks under test are the REAL ones, not a `vi.mock` of
them that has to be kept in step with this package by hand.

`BrowserSession` is sealed (only this package can make one), which is why
this is published rather than left for each project to write: an object
literal standing in for it does not type-check, and a cast one silently
misses each member the session gains.

The inbox is part of it: `useInbox()` over a test session holds a
[TestInbox](#testinbox) instead of a socket, so `session.inbox.deliver(notice)`
reaches the REAL hook — its default busy, its playback and its `onNotice` —
through the same receiving rules as a real socket.

[stubGeolocation](#stubgeolocation) is the rest of a page's browser that a spec has to
fake: a `navigator.geolocation` that answers only when the spec says so,
and a `navigator.permissions.query` that reports the permission the spec
sets, for a page that reads `browserLocation()`.

Framework-agnostic: it imports neither `vitest` nor Testing Library, so a
stub that replaces a global returns a `restore()` that the caller must call.

## Functions

### createTestSession()

```ts
function createTestSession(options?: TestSessionOptions): TestSession;
```

A session for a component spec, with no socket and no audio.

The lifecycle methods move the snapshot as the real ones would at the
flags a page reads: `start()` sets `started` and `running`, `toggle()` flips
`running`, `end()` clears `started`, `running` and `recording`, `restart()`
and `resume()` call `end()` then `start()` (so `calls` holds all three), and `setMicMuted(m)` sets
`micMuted`. Nothing ever connects: move `state` with `update`. Every other
method only records.

#### Parameters

##### options?

[`TestSessionOptions`](#testsessionoptions)

#### Returns

[`TestSession`](#testsession)

#### Example

```ts
import { createTestSession } from "@alexkroman1/aai-ui/testing";

const session = createTestSession();
// In a spec: render(<Page />, { wrapper: session.wrapper }), then click its button.
session.start();
session.getSnapshot().started; // true
session.calls; // [{ method: "start", args: [] }]
session.update({ state: "listening" }); // mounted hooks re-render
session.update({ customEvents: [{ id: 1, event: "order", data: { total: 18 } }] }); // reaches useEvent("order", …)
```

***

### stubGeolocation()

```ts
function stubGeolocation(permission: StubPermission, options?: StubGeolocationOptions): GeolocationStub;
```

Replace `navigator.geolocation` and `navigator.permissions` with fakes that
answer on cue, for a page that reads `browserLocation()`.

Only those two members change. The rest of `navigator` stays the same
object, including `userAgent` (react-dom reads it) and `language`. Each
`getCurrentPosition` call is recorded in `asks` and held in `pending` until
the spec answers it: nothing answers by itself, whatever the permission.
`permissions.query` reports `permission` for `"geolocation"`. It passes any
other name to the `navigator.permissions` it replaced, and rejects if there
was none. Call `restore()` when the spec is done.

#### Parameters

##### permission

[`StubPermission`](#stubpermission)

The geolocation permission to report at first.

##### options?

[`StubGeolocationOptions`](#stubgeolocationoptions)

Whether `navigator.geolocation` exists at all.

#### Returns

[`GeolocationStub`](#geolocationstub)

The stub: `asks`, `pending`, a settable `permission`, and `restore`.

#### Example

```ts
import { browserLocation } from "@alexkroman1/aai-ui";
import { stubGeolocation } from "@alexkroman1/aai-ui/testing";

const geo = stubGeolocation("granted");
const here = browserLocation();
const done = here.refresh();
// Once the page has asked, geo.asks has one entry.
await Promise.resolve();
geo.pending[0]?.ok(48.8566, 2.3522);
await done;
here.current(); // "48.8566,2.3522"
geo.permission = "denied"; // as if revoked in site settings
geo.restore();
```

## Type Aliases

### GeolocationAnswer

```ts
type GeolocationAnswer = {
  fail: (code?: 1 | 2 | 3) => void;
  ok: (latitude: number, longitude: number, accuracy?: number) => void;
};
```

**`Sealed`**

One `getCurrentPosition` call a [GeolocationStub](#geolocationstub) is holding. The
spec answers it when it is ready. Only the first answer counts, as in a
browser.

#### Properties

##### fail

```ts
readonly fail: (code?: 1 | 2 | 3) => void;
```

Call the error callback with a `GeolocationPositionError` of `code`:
`1` permission denied, `2` position unavailable (the default), `3`
timeout. `1` while the permission is `"prompt"` denies it, as declining
the browser's prompt would.

###### Parameters

###### code?

`1` \| `2` \| `3`

###### Returns

`void`

##### ok

```ts
readonly ok: (latitude: number, longitude: number, accuracy?: number) => void;
```

Call the success callback with a position at `latitude`,`longitude`
(`accuracy` in metres, default 10). Answering this way while the
permission is `"prompt"` grants it, as accepting the browser's prompt
would.

###### Parameters

###### latitude

`number`

###### longitude

`number`

###### accuracy?

`number`

###### Returns

`void`

***

### GeolocationStub

```ts
type GeolocationStub = {
  [dispose]: () => void;
  asks: readonly PositionOptions[];
  pending: readonly GeolocationAnswer[];
  permission: StubPermission;
  restore: () => void;
};
```

**`Sealed`**

What [stubGeolocation](#stubgeolocation) returns.

#### Properties

##### \[dispose\]

```ts
readonly [dispose]: () => void;
```

###### Returns

`void`

##### asks

```ts
readonly asks: readonly PositionOptions[];
```

The `options` of every `getCurrentPosition` call, oldest first.

##### pending

```ts
readonly pending: readonly GeolocationAnswer[];
```

One answer per call, in the order of `asks`, answered ones included.

##### permission

```ts
permission: StubPermission;
```

The permission `navigator.permissions.query({ name: "geolocation" })`
reports. Assign to it to change it, as a person would in site settings.

##### restore

```ts
readonly restore: () => void;
```

Put back exactly what `navigator` had before. Safe to call more than
once. It is also the stub's `Symbol.dispose`, so
`using geo = stubGeolocation(…)` restores it too.

###### Returns

`void`

***

### StubGeolocationOptions

```ts
type StubGeolocationOptions = {
  geolocation?: boolean;
};
```

**`Input`**

Options for [stubGeolocation](#stubgeolocation).

#### Properties

##### geolocation?

```ts
geolocation?: boolean;
```

Whether `navigator.geolocation` exists. With `false` it reads
`undefined`, as in an insecure context. Defaults to `true`.

***

### StubPermission

```ts
type StubPermission = PermissionState | "unsupported";
```

The geolocation permission a [GeolocationStub](#geolocationstub) reports: a browser's
`PermissionState`, or `"unsupported"` for a browser with no Permissions API
(older Safari), where `navigator.permissions` is `undefined`.

***

### TestInbox

```ts
type TestInbox = {
  connected: boolean;
  options: UseInboxOptions | undefined;
  deliver(notice: TestInboxNotice): "ack" | "busy";
};
```

**`Sealed`**

The inbox of a [TestSession](#testsession): what `useInbox()` holds over it in place
of a socket. Nothing dials, but a notice passes through the same receiving
rules (`busy`, repeats) a socket's would.

#### Methods

##### deliver()

```ts
deliver(notice: TestInboxNotice): "ack" | "busy";
```

Deliver `notice` as the agent's `stepNotifyClient` would, to every
mounted `useInbox()`, and return what they answer: `"busy"` when one of
them refused it for now (by default, while the session is `running`),
else `"ack"`. An acked notice has been played (unless `play: false`) and
handed to `onNotice`; a repeat of an acked `id` is acked without either.
Wrap it in `act()` when `onNotice` sets state.

###### Parameters

###### notice

[`TestInboxNotice`](#testinboxnotice)

###### Returns

`"ack"` \| `"busy"`

###### Throws

Error when no `useInbox()` is mounted, the inbox is not
connected, or the session was created with `inbox: false` — a real
page would never receive it.

###### Throws

RangeError when `pcm` is not PCM16 or is longer than
`MAX_NOTICE_BYTES`, which a real page would refuse unanswered.

#### Properties

##### connected

```ts
connected: boolean;
```

Whether the inbox reads as open, for each `useInbox()` whose session names
a valid `clientId` (with none, no socket would open, so it stays closed).
Default `true`. Assign to drop or restore it: mounted hooks re-render with
the new `connected` at once — there is no reconnect backoff to wait out.

##### options

```ts
readonly options: UseInboxOptions | undefined;
```

The options of the last `useInbox()` render to commit, or `undefined`
before one has.

***

### TestInboxNotice

```ts
type TestInboxNotice = {
  data?: Readonly<Record<string, unknown>>;
  event: string;
  id?: string;
  pcm?: Uint8Array;
};
```

**`Input`**

A notice for [TestInbox.deliver](#deliver): an `InboxNotice` whose `id` and
`pcm` may be left out.

#### Properties

##### data?

```ts
data?: Readonly<Record<string, unknown>>;
```

The step's `data`.

##### event

```ts
event: string;
```

What the notice is, as a step would name it — `"reminder"`, say.

##### id?

```ts
id?: string;
```

The delivery id; a repeat of one already acked is acked again and not
delivered twice. Default: a fresh `notice-<n>` per call.

##### pcm?

```ts
pcm?: Uint8Array;
```

The audio, PCM16LE mono: an even number of bytes, at most
`MAX_NOTICE_BYTES`. Default: none.

***

### TestSession

```ts
type TestSession = BrowserSession & {
  calls: readonly TestSessionCall[];
  inbox: TestInbox;
  wrapper: (props: {
     children?: ReactNode;
  }) => ReactElement;
  update(patch: Partial<SessionSnapshot>): void;
};
```

**`Sealed`**

What [createTestSession](#createtestsession) returns: a [BrowserSession](index.md#browsersession) with a
snapshot the spec moves, and a log of what was called on it.

#### Type Declaration

##### calls

```ts
readonly calls: readonly TestSessionCall[];
```

Every method call, oldest first.

##### inbox

```ts
readonly inbox: TestInbox;
```

The inbox every `useInbox()` mounted over this session holds in place of
its `WS /inbox` socket — see [TestInbox](#testinbox).

##### wrapper

```ts
(props: {
  children?: ReactNode;
}) => ReactElement
```

Puts this session where the session hooks read it — the provider
`mountClient()` installs around a real page. Shaped as Testing Library's
`wrapper`: `render(<Page />, { wrapper: session.wrapper })`.

##### update()

```ts
update(patch: Partial<SessionSnapshot>): void;
```

Move the snapshot and notify subscribers, so mounted hooks re-render.
Bumps `contentVersion` as the real session does for content, unless
`patch` names one.

###### Parameters

###### patch

`Partial`\<[`SessionSnapshot`](index.md#sessionsnapshot)\>

###### Returns

`void`

***

### TestSessionCall

```ts
type TestSessionCall = {
  args: readonly unknown[];
  method: string;
};
```

**`Sealed`**

One method call a [TestSession](#testsession) recorded.

#### Properties

##### args

```ts
readonly args: readonly unknown[];
```

Its arguments, as passed.

##### method

```ts
readonly method: string;
```

The member called: a `SessionActions` name (`"start"`, `"sendText"`, …),
`"connect"`, `"sendToolResult"`, or a push-to-talk edge as
`"userTurn.start"`, `"userTurn.commit"` or `"userTurn.clear"`.

***

### TestSessionOptions

```ts
type TestSessionOptions = {
  identity?: Partial<SessionIdentity>;
  inbox?: boolean;
  snapshot?: Partial<SessionSnapshot>;
};
```

**`Input`**

Options for [createTestSession](#createtestsession).

#### Properties

##### identity?

```ts
identity?: Partial<SessionIdentity>;
```

Who the session is, over one that names no client, no server session and
no ticket. A getter (`sessionId: () => id`) is read each time a hook
reads it. With no `clientId`, `useInbox()` never connects.

##### inbox?

```ts
inbox?: boolean;
```

Whether `useInbox()` holds `TestSession.inbox` rather than a real
socket. Default `true`. `false` leaves it on `createInbox()`, for a spec
that stubs the page's `WebSocket` itself.

##### snapshot?

```ts
snapshot?: Partial<SessionSnapshot>;
```

The starting snapshot, over an idle, never-started one: `"disconnected"`,
`started` and `running` false, no messages, no error, and the `apiUrl` a
real session would dial for `identity.platformUrl`.
