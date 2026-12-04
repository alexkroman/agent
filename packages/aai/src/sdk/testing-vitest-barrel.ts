// Copyright 2026 the AAI authors. MIT license.
/**
 * `@alexkroman1/aai/testing/vitest` — the vitest-coupled half of the test helpers — everything that INSTALLS or RESTORES.
 *
 * A FACADE. The subpath resolves here rather than at `testing-vitest.ts`, which buys two
 * things the direct form could not. That module can be SPLIT as it grows without
 * moving the published entry point — the path an implementation file happens to
 * have is not a thing to promise anyone — and a name it gains next reaches the
 * public surface only when a line is added below, rather than the moment it is
 * written.
 *
 * Named re-exports rather than `export *` for the second half of that: the
 * wildcard form re-exports whatever arrives, and needs a `noReExportAll`
 * suppression the escape-hatch ratchet only lets move down.
 *
 * An agent project's test files import these through `@alexkroman1/aai-runtime/testing/vitest`,
 * which re-exports every name here as the same declaration alongside the
 * runtime's own drivers — one door per kind of helper, whatever package
 * declares it. This subpath keeps working; it is where the names are declared.
 *
 * @module testing/vitest
 */

// The fake `stepMcp` connector's handle, named where `installStubStepMcp` returns it.
export type { StepMcpOptions, StubStepMcp } from "./step-mcp.ts";
export {
  describeAgent,
  type InstallStubGatewayOptions,
  installStubClientInbox,
  installStubClientTranscript,
  installStubFetchRoutes,
  installStubGateway,
  installStubReporter,
  installStubSpeech,
  installStubStepDelegate,
  installStubStepFetch,
  installStubStepMcp,
  installStubTranscribe,
  installStubUploads,
  installStubWorkflows,
  installStubWorld,
  type StubWorkflowsOptions,
  type StubWorld,
  type StubWorldOptions,
} from "./testing-vitest.ts";
