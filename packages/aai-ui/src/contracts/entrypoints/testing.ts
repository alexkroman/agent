// Copyright 2026 the AAI authors. MIT license.
/**
 * Capability contract: `testing`.
 *
 * A session for a `client.tsx`'s specs: `createTestSession()` (a sealed
 * `BrowserSession` with no socket, whose snapshot a spec moves and whose calls
 * it records, with a `wrapper` that puts it where the session hooks read
 * it), and `stubGeolocation()` (a `navigator.geolocation` +
 * `navigator.permissions` that answer on cue, for a page using
 * `browserLocation()`).
 *
 * Re-exported from `@alexkroman1/aai-ui/testing`. This file is not shipped and
 * nothing imports it — it exists so `pnpm check:api-contracts` can extract a
 * report for this capability alone, hash it, and hold it to a committed epoch.
 * See `scripts/api-contracts.mjs`.
 */

export {
  createTestSession,
  type GeolocationAnswer,
  type GeolocationStub,
  type StubGeolocationOptions,
  type StubPermission,
  stubGeolocation,
  type TestSession,
  type TestSessionCall,
  type TestSessionOptions,
} from "../../testing.ts";
