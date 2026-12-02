// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { createRecordingSpeech } from "./_testing-session-speech.ts";

describe("createRecordingSpeech, as a recorder", () => {
  test("records each say with its interrupt flag, in order, and settles it PLAYED", async () => {
    const speech = createRecordingSpeech();
    const { said } = speech;
    const first = speech.say("One.");
    speech.say("Two.", { interrupt: true, interruptible: false, record: false });
    await expect(first.done).resolves.toBe("played");
    expect(said).toEqual([
      { text: "One.", interrupt: false, interruptible: true, record: true },
      { text: "Two.", interrupt: true, interruptible: false, record: false },
    ]);
  });

  test("counts interrupts, and each recorder counts its own", () => {
    const a = createRecordingSpeech();
    const b = createRecordingSpeech();
    expect(a.interrupt()).toBe(true);
    a.interrupt();
    expect(a.interrupts).toBe(2);
    expect(b.interrupts).toBe(0);
  });
});

describe("createRecordingSpeech", () => {
  test("is a whole SessionSpeech that records, with its interrupt count readable live", async () => {
    const speech = createRecordingSpeech();
    const handle = speech.say("Your table is ready.", { interrupt: true });
    await expect(handle.done).resolves.toBe("played");
    expect(handle.interrupt()).toBeUndefined();
    expect(speech.interrupts).toBe(0);
    speech.interrupt();
    expect(speech.interrupts).toBe(1);
    expect(speech.said).toEqual([
      { text: "Your table is ready.", interrupt: true, interruptible: true, record: true },
    ]);
  });

  test("its methods work detached, as a handler that destructures them calls them", () => {
    const speech = createRecordingSpeech();
    const { say, interrupt } = speech;
    say("One.");
    interrupt();
    expect([speech.said.length, speech.interrupts]).toEqual([1, 1]);
  });
});
