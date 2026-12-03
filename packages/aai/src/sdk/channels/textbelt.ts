// Copyright 2026 the AAI authors. MIT license.
/**
 * The Textbelt channel — an SMS to ONE fixed number, through
 * https://textbelt.com (one POST, no sender number to rent or register).
 *
 * ## The recipient is fixed when the channel is built
 *
 * `to` is an option of the descriptor, not a field of the message, so nothing
 * a message carries — nothing a model wrote into it — can redirect the text.
 * Choosing `to` is the caller's job; `allowedSmsRecipient` is the rule
 * the `text_me` builtin uses for it.
 *
 * ## A refusal arrives as a 200
 *
 * Textbelt answers `200 {"success": false, "error": "Out of quota"}` rather
 * than a 4xx, so `send.ts` registers `textbeltRefusal` for this kind: without
 * it a spent quota would read as delivered. A refusal is not retryable (quota,
 * a bad number, a link on a key not yet allowed links all answer the same next
 * time); a 5xx or 429 is, as on every channel.
 *
 * ## Length: one text, capped at {@link TEXTBELT_MAX_MESSAGE_CHARS}
 *
 * Textbelt splits a long text into carrier segments itself and bills one
 * credit per segment (usually ~120 characters each); its docs promise that
 * segmentation "up to a certain length (as of writing, 256 bytes)" and say
 * nothing past it. This channel sends ONE request per message and cuts the
 * rendered text at 1,000 characters with an ASCII `...` rather than splitting it
 * into several texts, which could arrive out of order and would be sent twice
 * over by a retried step. Keep messages short: a full-length one costs ~8
 * credits, and one past what Textbelt accepts comes back as a refusal.
 *
 * ## Encoding: plain punctuation, and a shorter cap for Unicode
 *
 * An SMS is sent in GSM-7 (the SMS alphabet, ~153 characters a segment) unless
 * ONE character falls outside it, which switches the WHOLE text to UCS-2 (~67 a
 * segment). Textbelt refuses a long UCS-2 text with a generic "Invalid phone
 * number or bad request": an 826-character report with one curly apostrophe
 * was refused where the same text with `'` was sent. So the typographic
 * characters a model writes (curly quotes, dashes, `…`, bullets, odd spaces)
 * are made plain before sending, a text that still needs UCS-2 (an emoji, a
 * Cyrillic name) is capped at {@link TEXTBELT_MAX_UNICODE_MESSAGE_CHARS}, and
 * the cut ends in an ASCII `...` so the cap never adds a Unicode character
 * back.
 *
 * ## Links need a Textbelt allowance
 *
 * Textbelt refuses a text containing a URL until the key is allowed to send
 * them (https://textbelt.com/whitelist). The advice for that refusal says so.
 */

import { isRecord } from "../is-record.ts";
import { omitUndefined } from "../omit-undefined.ts";
import type {
  Channel,
  ChannelHandler,
  ChannelMessage,
  ChannelPayload,
} from "./shared/channel-types.ts";

/** The `kind` tag on a Textbelt channel descriptor. */
export const TEXTBELT_CHANNEL_KIND = "textbelt";

/** Where every Textbelt text is POSTed. @internal */
export const TEXTBELT_ENDPOINT = "https://textbelt.com/text";

/**
 * The longest text a Textbelt channel sends, in characters; a longer render is
 * cut with an ASCII `...`. See the module doc for why a cap and not a split.
 */
export const TEXTBELT_MAX_MESSAGE_CHARS: number = 1000;

/**
 * The cap for a text that still needs UCS-2 after its punctuation is made
 * plain: 7 segments of 67. A 470-character UCS-2 text was sent and an
 * 826-character one refused; Textbelt documents no limit, so this stays under
 * the length known to work.
 *
 * @internal
 */
export const TEXTBELT_MAX_UNICODE_MESSAGE_CHARS: number = 450;

/**
 * What {@link textbeltChannel} takes.
 *
 * Like a Slack webhook URL, both are passed in rather than read from the env
 * here. The key is a credential and a descriptor is JOURNALED when it is a
 * step's argument, so build the channel inside the step from `stepEnv()` (or in
 * a tool from `ctx.env`) rather than passing it through a run's input.
 *
 * @input
 * @public
 */
export interface TextbeltChannelOptions {
  /** A Textbelt API key. Append `_test` to check a request without sending. */
  readonly key: string;
  /**
   * The one number this channel texts: E.164 (`+15555550123`) anywhere, or a
   * 10-digit number in the US, as Textbelt accepts. Personal data.
   */
  readonly to: string;
  /**
   * `"strip"` takes every link out of the text before it is sent — for a key
   * Textbelt has not yet allowed to send links (https://textbelt.com/whitelist),
   * which refuses any text containing one. The words still arrive; `"keep"`
   * (the default) sends the text as written.
   */
  readonly links?: "keep" | "strip";
}

/**
 * A Textbelt channel descriptor, as returned by {@link textbeltChannel}.
 *
 * @sealed
 */
export type TextbeltChannel = Channel & {
  readonly kind: typeof TEXTBELT_CHANNEL_KIND;
  readonly options: TextbeltChannelOptions & Record<string, unknown>;
};

/**
 * Declare an SMS destination: one number, texted through Textbelt.
 *
 * @example Text the owner from a step
 * ```ts
 * import { sendToChannel, textbeltChannel } from "@alexkroman1/aai/channels";
 * import { requireStepEnv } from "@alexkroman1/aai/step";
 * import { orFail } from "@alexkroman1/aai/step-errors";
 *
 * export async function textOwner(summary: string): Promise<string> {
 *   const channel = textbeltChannel({
 *     key: requireStepEnv("TEXTBELT_KEY"),
 *     to: requireStepEnv("SMS_TO_PHONE"),
 *   });
 *   return await orFail(sendToChannel)(channel, { text: summary });
 * }
 * ```
 *
 * @public
 */
export function textbeltChannel(options: TextbeltChannelOptions): TextbeltChannel {
  return { kind: TEXTBELT_CHANNEL_KIND, options: { ...options } };
}

/**
 * A message as one SMS body: `heading` (else `text`), `subtitle`, then each
 * section's title, link, prose and bullets, with its punctuation made plain
 * and cut at the cap for its encoding (see the module doc).
 *
 * @public
 */
export function renderTextbeltText(message: ChannelMessage): string {
  return capText(joinedText(message));
}

/**
 * Typographic characters, by code point, and their plain GSM-7 forms. Code
 * points rather than the characters themselves: several are invisible.
 */
const TYPOGRAPHY: readonly (readonly [readonly number[], string])[] = [
  // Single quotes and apostrophes, prime, acute accent, backtick.
  [[0x20_18, 0x20_19, 0x20_1a, 0x20_1b, 0x20_32, 0x00_b4, 0x00_60], "'"],
  // Double quotes, double prime, guillemets.
  [[0x20_1c, 0x20_1d, 0x20_1e, 0x20_1f, 0x20_33, 0x00_ab, 0x00_bb], '"'],
  // Hyphens, en and em dashes, horizontal bar, minus sign.
  [[0x20_10, 0x20_11, 0x20_12, 0x20_13, 0x20_14, 0x20_15, 0x22_12], "-"],
  [[0x20_26], "..."],
  // Bullets and middle dot.
  [[0x20_22, 0x00_b7, 0x25_cf, 0x25_aa], "-"],
  [[0x21_92], "->"],
  [[0x21_90], "<-"],
  // No-break, en, em, thin and narrow no-break spaces.
  [[0x00_a0, 0x20_02, 0x20_03, 0x20_09, 0x20_2f], " "],
  // Zero-width space, non-joiner, joiner, word joiner, byte-order mark.
  [[0x20_0b, 0x20_0c, 0x20_0d, 0x20_60, 0xfe_ff], ""],
];

const PLAIN_FORMS: ReadonlyMap<string, string> = new Map(
  TYPOGRAPHY.flatMap(([codes, plain]) =>
    codes.map((code) => [String.fromCodePoint(code), plain] as const),
  ),
);

/** The GSM 03.38 characters outside printable ASCII: the basic set's rest, then the extension table. */
const GSM7_EXTRA: ReadonlySet<string> = new Set(
  [
    0x40, 0xa3, 0x24, 0xa5, 0xe8, 0xe9, 0xf9, 0xec, 0xf2, 0xc7, 0x0a, 0xd8, 0xf8, 0x0d, 0xc5, 0xe5,
    0x3_94, 0x5f, 0x3_a6, 0x3_93, 0x3_9b, 0x3_a9, 0x3_a0, 0x3_a8, 0x3_a3, 0x3_98, 0x3_9e, 0xc6,
    0xe6, 0xdf, 0xc9, 0xa4, 0xa1, 0xc4, 0xd6, 0xd1, 0xdc, 0xa7, 0xbf, 0xe4, 0xf6, 0xf1, 0xfc, 0xe0,
    // Extension table: form feed, ^ { } \ [ ~ ] | and the euro sign.
    0x0c, 0x5e, 0x7b, 0x7d, 0x5c, 0x5b, 0x7e, 0x5d, 0x7c, 0x20_ac,
  ].map((code) => String.fromCodePoint(code)),
);

/** Printable ASCII in GSM-7; `$`, `@` and `_` are in GSM7_EXTRA, and a backtick is not GSM-7 at all. */
const GSM7_ASCII = /^[ !"#%&'()*+,\-./0-9:;<=>?A-Za-z]$/;

/**
 * Whether every character of `text` is in GSM-7, so a carrier sends it in the
 * cheap encoding rather than UCS-2.
 *
 * @internal
 */
export function isGsm7(text: string): boolean {
  for (const ch of text) if (!(GSM7_ASCII.test(ch) || GSM7_EXTRA.has(ch))) return false;
  return true;
}

/**
 * `text` with typographic quotes, dashes, ellipses, bullets, arrows and spaces
 * made plain, so one curly apostrophe does not make the whole text UCS-2.
 *
 * @internal
 */
export function plainSmsText(text: string): string {
  return Array.from(text, (ch) => PLAIN_FORMS.get(ch) ?? ch).join("");
}

/**
 * The cap for `text` (already plain): {@link TEXTBELT_MAX_MESSAGE_CHARS} in
 * GSM-7, {@link TEXTBELT_MAX_UNICODE_MESSAGE_CHARS} when it needs UCS-2.
 *
 * @internal
 */
export function smsCharLimit(text: string): number {
  return isGsm7(text) ? TEXTBELT_MAX_MESSAGE_CHARS : TEXTBELT_MAX_UNICODE_MESSAGE_CHARS;
}

/**
 * `text` cut to at most `max` characters, at a word when one is near, ending in
 * an ASCII `...` — never `…`, which would make a GSM-7 text UCS-2. A cut never
 * splits a surrogate pair.
 *
 * @internal
 */
export function cutSmsText(text: string, max: number): string {
  if (text.length <= max) return text;
  let room = text.slice(0, Math.max(0, max - 3));
  const last = room.charCodeAt(room.length - 1);
  if (last >= 0xd8_00 && last <= 0xdb_ff) room = room.slice(0, -1);
  const space = room.lastIndexOf(" ");
  return `${(space > max / 2 ? room.slice(0, space) : room).trimEnd()}...`;
}

/** `text` made plain and cut to the cap for its encoding. */
function capText(text: string): string {
  const plain = plainSmsText(text);
  return cutSmsText(plain, smsCharLimit(plain));
}

/** A URL or anything that reads as one: a scheme, `www.`, or a bare domain with a common TLD. */
// A link ends before trailing punctuation: "(see https://x.com)," keeps its ")" and ",".
const LINK_RE =
  /\b(?:https?:\/\/|www\.)\S+?(?=[)\]>.,;:!?"']*(?:\s|$))|\b(?:[a-z0-9-]+\.)+(?:com|org|net|edu|gov|io|co|us|uk|ca|au|de|fr|dev|ai|app|info|biz|me|tv|news|blog)\b(?:\/\S*?(?=[)\]>.,;:!?"']*(?:\s|$)))?/gi;

/**
 * `text` with every link removed, and what removing them leaves behind tidied
 * away: empty brackets, bare `[n]` source markers, a trailing empty
 * "Sources:", doubled spaces and blank lines.
 *
 * @internal — `textbeltChannel({ links: "strip" })` and the `text_me` builtin.
 */
export function stripLinks(text: string): string {
  return text
    .replace(LINK_RE, "")
    .replace(/\(\s*\)|<\s*>|\[\s*\]\(\s*\)/g, "")
    .split("\n")
    .filter((line) => !/^\s*\[\d+\]\s*[-:]?\s*$/.test(line))
    .join("\n")
    .replace(/\n\n?Sources:\s*$/, "")
    .replace(/[ \t]+([,.;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Every part of a message as one text, uncut. */
function joinedText(message: ChannelMessage): string {
  const lines = [
    message.heading ?? message.text,
    ...(message.subtitle === undefined ? [] : [message.subtitle]),
    ...(message.sections ?? []).flatMap((section) => [
      "",
      ...(section.title === undefined ? [] : [section.title]),
      ...(section.url === undefined ? [] : [section.url]),
      ...(section.body === undefined ? [] : [section.body]),
      ...(section.bullets ?? []).map((bullet) => `- ${bullet}`),
    ]),
  ];
  return lines.join("\n").trim();
}

/** The SMS body a channel sends: links out first when it strips them, then the cap. */
function textbeltBody(message: ChannelMessage, options: TextbeltChannelOptions): string {
  const text = joinedText(message);
  return capText(options.links === "strip" ? stripLinks(text) : text);
}

/** Textbelt's JSON: `phone`, `message`, `key`. @internal */
export function renderTextbeltChannelPayload(
  message: ChannelMessage,
  options: TextbeltChannelOptions,
): ChannelPayload {
  return {
    url: TEXTBELT_ENDPOINT,
    body: { phone: options.to, message: textbeltBody(message, options), key: options.key },
  };
}

/**
 * The reason in a 2xx Textbelt body, or `undefined` for `"success": true`. A
 * body that is not JSON at all is a refusal too: nothing confirmed a send.
 *
 * @internal
 */
export function textbeltRefusal(body: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return "Textbelt's answer was not JSON";
  }
  if (!isRecord(parsed)) return "Textbelt's answer was not an object";
  const { success, error } = parsed;
  if (success === true) return;
  return typeof error === "string" && error !== "" ? error : "Textbelt did not confirm the send";
}

/**
 * The sentence a person can act on. Never names the number or the key: the
 * first is personal data and the second a credential.
 *
 * @public
 */
export function explainTextbeltChannelFailure(detail: string): string {
  if (/quota/i.test(detail)) {
    return `Textbelt refused the text: ${detail}. The key has no credit left — top it up at textbelt.com.`;
  }
  if (/url|link|whitelist/i.test(detail)) {
    return `Textbelt refused the text: ${detail}. A text with a link needs the key allowed to send links: https://textbelt.com/whitelist`;
  }
  if (/phone|number/i.test(detail)) {
    return `Textbelt refused the text: ${detail}. Check the recipient: E.164 (+ and country code), or 10 digits in the US.`;
  }
  return `Textbelt refused the text: ${detail}. Check that the key is valid.`;
}

/**
 * A descriptor's options, NARROWED rather than cast — the reason
 * `slack.ts`'s `slackOptions` gives, since a descriptor can arrive from a
 * journal as whatever was written there.
 *
 * @internal
 */
export function textbeltOptions(options: Record<string, unknown>): TextbeltChannelOptions {
  const { key, to } = options;
  if (typeof key !== "string" || key.trim() === "") {
    throw new Error(
      "A Textbelt channel needs a string `key`. Build one with `textbeltChannel({ key, to })`.",
    );
  }
  if (typeof to !== "string" || to.trim() === "") {
    throw new Error(
      "A Textbelt channel needs a string `to`. Build one with `textbeltChannel({ key, to })`.",
    );
  }
  const { links } = options;
  if (links !== undefined && links !== "keep" && links !== "strip") {
    throw new Error('A Textbelt channel\'s `links` is "keep" or "strip".');
  }
  return { key: key.trim(), to: to.trim(), ...omitUndefined({ links }) };
}

/**
 * Textbelt as a {@link ChannelHandler}, typed on its own options — registered
 * WITH its options narrowing, so `render` and `advice` are handed a
 * checked value.
 *
 * @public
 */
export const TEXTBELT_CHANNEL_HANDLER: ChannelHandler<TextbeltChannelOptions> = {
  kind: TEXTBELT_CHANNEL_KIND,
  render: renderTextbeltChannelPayload,
  advice: (_options, detail) => explainTextbeltChannelFailure(detail),
};
