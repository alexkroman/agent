// Copyright 2026 the AAI authors. MIT license.

import { describe, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { tool } from "./define.ts";
import type { InferToolOutput, ToolClient, ToolDef } from "./types.ts";
import type { ToolRefusal } from "./utils.ts";

describe("tool({ requiresClient })", () => {
  test("execute's third argument is a ToolClient whose clientId is a string", () => {
    tool({
      description: "x",
      inputSchema: z.object({ a: z.string() }),
      requiresClient: true,
      execute(_args, _ctx, client) {
        expectTypeOf(client).toEqualTypeOf<ToolClient>();
        expectTypeOf(client.clientId).toEqualTypeOf<string>();
        return 1;
      },
    });
    tool({
      description: "x",
      requiresClient: "Sign in first.",
      execute: (_args, _ctx, { clientId }) => {
        expectTypeOf(clientId).toEqualTypeOf<string>();
        return clientId;
      },
    });
  });

  test("without it, the third argument is undefined-typed", () => {
    tool({
      description: "x",
      execute(_args, _ctx, client) {
        expectTypeOf(client).toEqualTypeOf<undefined>();
        return 1;
      },
    });
  });

  test("the returned def is a plain registry ToolDef whose result adds the refusal", () => {
    const gated = tool({
      description: "x",
      requiresClient: true,
      execute: async () => ({ ok: true as const }),
    });
    expectTypeOf(gated).toExtend<ToolDef>();
    expectTypeOf<InferToolOutput<typeof gated>>().toEqualTypeOf<{ ok: true } | ToolRefusal>();

    const plain = tool({ description: "x", execute: async () => ({ ok: true as const }) });
    expectTypeOf<InferToolOutput<typeof plain>>().toEqualTypeOf<{ ok: true }>();
  });

  test("a hand-written ToolDef cannot carry the requirement — only tool() honours it", () => {
    expectTypeOf<{
      description: string;
      requiresClient: true;
      execute: () => 1;
    }>().not.toExtend<ToolDef>();
  });
});
