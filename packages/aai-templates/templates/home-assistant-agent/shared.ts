import { isClockTime, sessionClientTimeZone, type ToolContext, workflow } from "@alexkroman1/aai";
import { isTimeZone, nextClockTime } from "@alexkroman1/aai/experimental";
import { z } from "zod";
import { remindFlow } from "./workflows/remind.ts";
import { researchWorkflow } from "./workflows/research.ts";

// The workflows' declarations, in a module both agent.ts and the tools import:
// ctx.workflows.start(remind, …) takes the definition, and a tool cannot import agent.ts
// (the bundle is agent.ts plus every tools/ file, so that import closes a cycle).

export const remind = workflow({
  description: "Say a reminder on the speaker when it is due",
  input: z.object({
    clientId: z.string().describe("The speaker to say it on (its ?client= id)"),
    text: z.string().describe("What to remind them of"),
    dueAt: z.number().describe("When, as epoch milliseconds"),
  }),
  run: remindFlow,
});

/** deepResearchWorkflow's definition, declared with its input and failure handling. */
export const research = researchWorkflow;

/** Longest a reminder may wait: the run parks that long, and past a week it is a calendar. */
export const MAX_REMINDER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The home's time zone: the one the speaker's own client reported (`?tz=`, which the page
 * client.tsx serves sends from the browser), else `TIME_ZONE` (an IANA name such as
 * "America/Chicago") when it is set and valid, else this machine's. `TIME_ZONE` is only
 * for a device that reports no zone, whose session runs on a deployed machine's clock.
 */
export function homeTimeZone(ctx: Pick<ToolContext, "sessionId" | "env">): string {
  const configured = ctx.env.TIME_ZONE?.trim();
  return (
    sessionClientTimeZone(ctx) ??
    (isTimeZone(configured) ? configured : Intl.DateTimeFormat().resolvedOptions().timeZone)
  );
}

/**
 * When a reminder is due: `inSeconds` from now, or the next `at` ("17:30", 24-hour,
 * zero-padded: the tool's `clockTime` field) on the home's clock, DST-safe through the
 * SDK's nextClockTime. The model does not know the time, so it passes what they SAID and
 * this does the arithmetic. Undefined when neither (or an `at` isClockTime refuses, like
 * "9:30" or "24:00") was given.
 */
export function reminderDueAt(
  now: Date,
  when: { inSeconds?: number | undefined; at?: string | undefined },
  zone: string,
): number | undefined {
  if (when.inSeconds !== undefined) return now.getTime() + when.inSeconds * 1000;
  if (when.at === undefined || !isClockTime(when.at)) return undefined;
  return nextClockTime(now, when.at, zone);
}
