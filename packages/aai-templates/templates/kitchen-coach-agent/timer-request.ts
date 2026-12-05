import { z } from "zod";
import { MAX_TIMER_MINUTES } from "./shared.ts";

/**
 * What start_timer is called with. Its own module, not `tools/start_timer.ts`, because
 * nothing may import a tool file (konsistent `template-tools-not-imported`) and the page
 * and `startTimer` both need the shape; not `shared.ts`, because the page imports that
 * for values and this would put zod in its bundle. `shared.ts` and `client.tsx` take
 * `TimerRequest` type-only, so a field added or renamed here is a type error there.
 */
export const timerRequestSchema = z.object({
  label: z.string().max(40).describe("What it is for, in a word or two, e.g. 'pasta'"),
  minutes: z
    .number()
    .positive()
    .max(MAX_TIMER_MINUTES)
    .describe("How long, in minutes; 0.5 for thirty seconds"),
});

export type TimerRequest = z.infer<typeof timerRequestSchema>;
