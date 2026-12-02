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

Framework-agnostic: it imports neither `vitest` nor Testing Library.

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

## Type Aliases

### TestSession

```ts
type TestSession = BrowserSession & {
  calls: readonly TestSessionCall[];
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
reads it. With no `clientId`, `useInbox()` never dials.

##### snapshot?

```ts
snapshot?: Partial<SessionSnapshot>;
```

The starting snapshot, over an idle, never-started one: `"disconnected"`,
`started` and `running` false, no messages, no error, and the `apiUrl` a
real session would dial for `identity.platformUrl`.
