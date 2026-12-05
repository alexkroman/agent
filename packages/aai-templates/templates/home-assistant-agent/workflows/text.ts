import type { StepOptions } from "@alexkroman1/aai";
import { stepEnv, stepTextOwner } from "@alexkroman1/aai/step";

// A run's result by text, for a run that texts it only when asked (research.ts). The
// speaker still says the answer either way.
//
// The SDK's stepTextOwner is the text_me builtin's rule from a step: the client's number
// is only a CLAIM (anyone who can open a session could name any number), used only when
// it is SMS_TO_PHONE or listed in SMS_ALLOWED_PHONES, else the owner gets it; a refusal that will refuse again is an
// answer, a transient one is thrown for the step to retry, and a recipient with no
// TEXTBELT_KEY is thrown FATAL (a retry can't set it).

/** A retried text is a second text: few attempts, unlike the announcement's. */
export const TEXT_STEP = { maxAttempts: 3 } satisfies StepOptions;

/**
 * How the result went by text. Not sent is not a failed run: the answer is written and
 * the speaker still says it, with the reason the text didn't go.
 */
export type Texted = { sent: true } | { sent: false; why?: string };

/**
 * Text `report` to the owner (or the claimed `phone`, when listed). `TEXTBELT_LINKS`
 * decides whether its links go, as it does for the text_me builtin: Textbelt refuses a
 * text with a link until the key is verified for links, so an unverified key sets it to
 * `strip`. Stripping takes the sources list out, so the inline [n] markers that point
 * into it go too: the text never cites a source it doesn't carry. The number it went to
 * is dropped: this is journaled and in the run's output, which the page shows.
 */
export async function textOwner(phone: string | undefined, report: string): Promise<Texted> {
  const links = stepEnv("TEXTBELT_LINKS")?.trim().toLowerCase() === "strip" ? "strip" : "keep";
  const text = links === "strip" ? withoutCitations(report) : report;
  const texted = await stepTextOwner(text, { phone, links });
  return texted.sent ? { sent: true } : texted;
}

/** `report` without its "Sources:" list and the inline [n] markers that cite it. */
export function withoutCitations(report: string): string {
  return report
    .replace(/\n+Sources:\n[\s\S]*$/, "")
    .replace(/[ \t]*\[\d+\]/g, "")
    .trim();
}
