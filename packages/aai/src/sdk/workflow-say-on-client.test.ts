// Copyright 2026 the AAI authors. MIT license.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { publishStepEnv } from "./step-env.ts";
import { type ClientNotifier, publishClientNotifier } from "./step-notify-client.ts";
import { DEFAULT_CLIENT_DELIVERY_ATTEMPTS } from "./step-say-on-client.ts";
import { publishSpeechSynthesizer } from "./step-speak.ts";
import { createWorkflowContext } from "./testing-workflow-ctx.ts";

let notify: ReturnType<typeof vi.fn<ClientNotifier>>;

beforeEach(() => {
  publishStepEnv({ ASSEMBLYAI_API_KEY: "test-key" });
  publishSpeechSynthesizer(async ({ text }) => new TextEncoder().encode(text));
  notify = vi.fn<ClientNotifier>(async () => "acked");
  publishClientNotifier(notify);
});

afterEach(() => {
  publishClientNotifier(undefined);
  publishSpeechSynthesizer(undefined);
  publishStepEnv(undefined);
});

describe("ctx.sayOnClient", () => {
  test("is one step under its name, with the delivery budget and a per-call id", async () => {
    const ctx = createWorkflowContext({ runId: "wrun_1" });
    const said = await ctx.sayOnClient("announce", "speaker", {
      event: "reminder",
      text: "Reminder: feed Biscuit",
      data: { text: "feed Biscuit" },
    });
    expect(said).toBe("Reminder: feed Biscuit");
    expect(ctx.steps).toEqual([
      { name: "announce", maxAttempts: DEFAULT_CLIENT_DELIVERY_ATTEMPTS },
    ]);
    const [clientId, notice] = notify.mock.calls[0] ?? [];
    expect(clientId).toBe("speaker");
    expect(notice).toMatchObject({
      id: "wrun_1:announce#0",
      event: "reminder",
      data: { text: "feed Biscuit", said: "Reminder: feed Biscuit" },
    });
  });

  test("a loop's repeats get distinct default ids, and a fresh context replays the same ones", async () => {
    const pass = async (ctx: ReturnType<typeof createWorkflowContext>) => {
      for (const text of ["one", "two"]) {
        await ctx.sayOnClient("deliver", "speaker", { event: "reminder", text });
      }
      await ctx.sayOnClient("done", "speaker", { event: "reminder", text: "done" });
    };
    await pass(createWorkflowContext({ runId: "wrun_3" }));
    const ids = notify.mock.calls.map((call) => call[1].id);
    expect(ids).toEqual(["wrun_3:deliver#0", "wrun_3:deliver#1", "wrun_3:done#0"]);

    // A replay builds a new context, so a redelivery sends the ids it sent before.
    notify.mockClear();
    await pass(createWorkflowContext({ runId: "wrun_3" }));
    expect(notify.mock.calls.map((call) => call[1].id)).toEqual(ids);
  });

  test("an explicit id and maxAttempts override the defaults", async () => {
    const ctx = createWorkflowContext({ runId: "wrun_2" });
    await ctx.sayOnClient("progress", "speaker", {
      id: "wrun_2:progress",
      event: "app",
      text: "Halfway there.",
      maxAttempts: 4,
    });
    expect(ctx.steps).toEqual([{ name: "progress", maxAttempts: 4 }]);
    expect(notify.mock.calls[0]?.[1]).toMatchObject({ id: "wrun_2:progress" });
    // `maxAttempts` is the step's, never part of the notice.
    expect(notify.mock.calls[0]?.[1]).not.toHaveProperty("maxAttempts");
  });

  test("a step result stubbed by name answers it, as for any step", async () => {
    const ctx = createWorkflowContext({ results: { announce: "stubbed" } });
    expect(await ctx.sayOnClient("announce", "speaker", { event: "e", text: "hi" })).toBe(
      "stubbed",
    );
    expect(notify).not.toHaveBeenCalled();
  });
});
