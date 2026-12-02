// Copyright 2025 the AAI authors. MIT license.
/**
 * Protocol compatibility tests.
 *
 * These test pinned fixture messages against the current Zod schemas to
 * catch breaking wire-format changes. Unlike snapshot tests, fixtures
 * are never auto-updated — a failure here means deployed code would break.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { ZodType } from "zod";
import {
  DEFAULT_STT_SAMPLE_RATE,
  DEFAULT_TTS_SAMPLE_RATE,
  MAX_TOOL_RESULT_CHARS,
} from "./constants.ts";
import { isRecord } from "./is-record.ts";
import { SessionCommandSchema, SessionErrorCodeSchema } from "./protocol.ts";
import { SessionEventSchema } from "./protocol-events.ts";
import { InboxClientFrameSchema, InboxServerFrameSchema } from "./protocol-inbox.ts";

const FIXTURE_DIR = join(import.meta.dirname, "compat-fixtures");

type Fixture = {
  version: number;
  SessionEvent: Record<string, unknown>[];
  SessionCommand: Record<string, unknown>[];
  constants: {
    DEFAULT_STT_SAMPLE_RATE: number;
    DEFAULT_TTS_SAMPLE_RATE: number;
    MAX_TOOL_RESULT_CHARS: number;
    SessionErrorCodes: string[];
  };
};

function loadFixture(filename: string): Fixture {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, filename), "utf-8"));
}

// Keep only files with the schema-compat structure, so a fixture of any other
// shape dropped in this directory is skipped rather than parsed as one.
const fixtureFiles = readdirSync(FIXTURE_DIR)
  .filter((f) => f.endsWith(".json"))
  .filter((f) => {
    const parsed: unknown = loadFixture(f);
    return isRecord(parsed) && "SessionEvent" in parsed && "SessionCommand" in parsed;
  })
  .sort();

// `describe.each([])` registers NOTHING and passes. Every test below hangs off
// this discovery — a directory that moved, or a fixture shape that stopped
// matching the filter, would delete the repo's entire backward-compatibility
// guarantee from a green run with nothing to see. So the discovery is itself
// asserted, outside the `.each`.
describe("compat fixture discovery", () => {
  test("finds the pinned fixtures", () => {
    expect(fixtureFiles.length).toBeGreaterThan(0);
  });
});

function compatError(fixture: string, schema: string, msg: unknown, zodError: string): string {
  return [
    `PROTOCOL COMPATIBILITY BREAK (${fixture}, ${schema}):`,
    "",
    "A deployed client/server sending this message would fail:",
    `  ${JSON.stringify(msg)}`,
    "",
    `Zod error: ${zodError}`,
    "",
    "To resolve:",
    "  1. If UNINTENTIONAL: revert the schema change.",
    "  2. If INTENTIONAL: create a new fixture version and document the breaking change.",
  ].join("\n");
}

// A minimal-discriminant parse fails either with "Invalid discriminator" (variant
// removed) or with missing-field errors (variant exists). The Zod issue code for
// discriminated-union mismatches varies across versions, so match on message text.
function schemaAcceptsDiscriminant(schema: ZodType, value: Record<string, unknown>): boolean {
  const result = schema.safeParse(value);
  if (result.success) return true;
  return !result.error.issues.some((i) => i.message.includes("Invalid discriminator"));
}

type CompatGroup = {
  label: string;
  schema: ZodType;
  messages: Record<string, unknown>[];
  discriminant: "type" | "op";
};

describe.each(fixtureFiles)("compat fixture: %s", (filename) => {
  const fixture = loadFixture(filename);

  const groups: CompatGroup[] = [
    {
      label: "SessionEvent",
      schema: SessionEventSchema,
      messages: fixture.SessionEvent,
      discriminant: "type",
    },
    {
      label: "SessionCommand",
      schema: SessionCommandSchema,
      messages: fixture.SessionCommand,
      discriminant: "type",
    },
  ];

  for (const { label, schema, messages, discriminant } of groups) {
    describe(`${label} backward compat`, () => {
      // Same reason as the discovery above, one level down: an empty group
      // makes `test.each` register no cases at all.
      test(`the ${label} fixture carries messages`, () => {
        expect(messages.length).toBeGreaterThan(0);
      });

      test.each(messages.map((m, i) => [`${m[discriminant] as string}#${i}`, m]))(
        "%s parses against current schema",
        (_label, msg) => {
          const result = schema.safeParse(msg);
          // `expect.fail`, not a bare `throw`: same authored message, but the
          // failure is registered as an assertion. A raw throw reads as an
          // assertion-free test to anything counting them — and it counts a
          // test that accidentally stopped reaching this line as a pass.
          if (!result.success) expect.fail(compatError(filename, label, msg, result.error.message));
        },
      );
    });
  }

  describe("variant coverage", () => {
    for (const { label, schema, messages, discriminant } of groups) {
      const noun = discriminant === "type" ? "variant" : "op";
      test(`no ${label} ${noun}s removed`, () => {
        const seen = new Set(messages.map((m) => m[discriminant] as string));
        for (const value of seen) {
          expect(
            schemaAcceptsDiscriminant(schema, { [discriminant]: value }),
            `${label} ${noun} "${value}" was removed`,
          ).toBe(true);
        }
      });
    }
  });

  describe("constants stability", () => {
    // Pinned to the newest fixture only. v3 raised the cap from 4000 to 16000,
    // and v6 moved the STT default from 16 kHz to 24 kHz; an older fixture's
    // value is what its clients saw, not one the current code must still equal.
    // (Clients read both rates from `session.configured`, never a default.)
    if (filename === fixtureFiles.at(-1)) {
      test("DEFAULT_STT_SAMPLE_RATE unchanged", () => {
        expect(DEFAULT_STT_SAMPLE_RATE).toBe(fixture.constants.DEFAULT_STT_SAMPLE_RATE);
      });

      test("DEFAULT_TTS_SAMPLE_RATE unchanged", () => {
        expect(DEFAULT_TTS_SAMPLE_RATE).toBe(fixture.constants.DEFAULT_TTS_SAMPLE_RATE);
      });

      test("MAX_TOOL_RESULT_CHARS unchanged", () => {
        expect(MAX_TOOL_RESULT_CHARS).toBe(fixture.constants.MAX_TOOL_RESULT_CHARS);
      });
    }

    test("SessionErrorCodes is superset of fixture", () => {
      const currentCodes = new Set<string>(SessionErrorCodeSchema.options);
      // The loop below is the whole test; over an empty list it asserts
      // nothing and reports a pass.
      expect(fixture.constants.SessionErrorCodes.length).toBeGreaterThan(0);
      for (const code of fixture.constants.SessionErrorCodes) {
        expect(currentCodes.has(code), `SessionErrorCode "${code}" was removed`).toBe(true);
      }
    });
  });
});

// The `WS /inbox` frames, pinned the same way in their own fixtures
// (`inbox-v<N>.json`, skipped by the discovery above): a firmware client in the
// field reads these headers and sends these answers, on no schedule of ours.
type InboxFixture = {
  version: number;
  InboxServerFrame: Record<string, unknown>[];
  InboxClientFrame: Record<string, unknown>[];
};

const inboxFixtureFiles = readdirSync(FIXTURE_DIR)
  .filter((f) => /^inbox-v\d+\.json$/.test(f))
  .sort();

describe("inbox compat fixture discovery", () => {
  test("finds the pinned inbox fixtures", () => {
    expect(inboxFixtureFiles.length).toBeGreaterThan(0);
  });
});

describe.each(inboxFixtureFiles)("inbox compat fixture: %s", (filename) => {
  const fixture = JSON.parse(readFileSync(join(FIXTURE_DIR, filename), "utf-8")) as InboxFixture;
  const groups: CompatGroup[] = [
    {
      label: "InboxServerFrame",
      schema: InboxServerFrameSchema,
      messages: fixture.InboxServerFrame,
      discriminant: "type",
    },
    {
      label: "InboxClientFrame",
      schema: InboxClientFrameSchema,
      messages: fixture.InboxClientFrame,
      discriminant: "type",
    },
  ];

  for (const { label, schema, messages, discriminant } of groups) {
    test(`the ${label} fixture carries messages`, () => {
      expect(messages.length).toBeGreaterThan(0);
    });

    test.each(messages.map((m, i) => [`${m[discriminant] as string}#${i}`, m]))(
      `${label} %s parses against current schema`,
      (_label, msg) => {
        const result = schema.safeParse(msg);
        if (!result.success) expect.fail(compatError(filename, label, msg, result.error.message));
      },
    );

    test(`no ${label} variants removed`, () => {
      for (const value of new Set(messages.map((m) => m[discriminant] as string))) {
        expect(
          schemaAcceptsDiscriminant(schema, { [discriminant]: value }),
          `${label} variant "${value}" was removed`,
        ).toBe(true);
      }
    });
  }
});
