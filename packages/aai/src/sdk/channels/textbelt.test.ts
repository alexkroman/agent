// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { installStubStepFetch } from "../testing-vitest.ts";
import { orFail } from "../tool-failure-flow.ts";
import { ChannelDeliveryError } from "./shared/channel-types.ts";
import { explainChannelFailure, renderChannelPayload, sendToChannel } from "./shared/send.ts";
import {
  cutSmsText,
  isGsm7,
  plainSmsText,
  renderTextbeltText,
  stripLinks,
  TEXTBELT_MAX_MESSAGE_CHARS,
  TEXTBELT_MAX_UNICODE_MESSAGE_CHARS,
  textbeltChannel,
  textbeltRefusal,
} from "./textbelt.ts";

const channel = textbeltChannel({ key: "textbelt-test-key", to: "+15555550123" });

describe("textbeltChannel", () => {
  test("renders Textbelt's body, with the recipient fixed by the descriptor", () => {
    expect(renderChannelPayload(channel, { text: "Your table is at 7." })).toEqual({
      url: "https://textbelt.com/text",
      body: { phone: "+15555550123", message: "Your table is at 7.", key: "textbelt-test-key" },
    });
  });

  test("folds a structured message into one plain text", () => {
    const text = renderTextbeltText({
      text: "Pancakes",
      heading: "Pancakes (serves 4)",
      sections: [
        { title: "You need", bullets: ["2 eggs", "1 cup flour"] },
        { url: "https://example.com/pancakes" },
      ],
    });
    expect(text).toBe(
      "Pancakes (serves 4)\n\nYou need\n- 2 eggs\n- 1 cup flour\n\nhttps://example.com/pancakes",
    );
  });

  test("cuts a long text at the cap, with an ASCII ellipsis, rather than splitting it", () => {
    const text = renderTextbeltText({ text: "x".repeat(TEXTBELT_MAX_MESSAGE_CHARS + 50) });
    expect(text).toHaveLength(TEXTBELT_MAX_MESSAGE_CHARS);
    expect(text.endsWith("...")).toBe(true);
    expect(isGsm7(text)).toBe(true);
  });

  test("makes a model's typography plain, so one curly apostrophe does not make the text Unicode", () => {
    const text = renderTextbeltText({
      text: "It\u2019s \u201cready\u201d \u2014 at 7\u2026\n\u2022 eggs\u00a0\u2192 pan\u200b",
    });
    expect(text).toBe('It\'s "ready" - at 7...\n- eggs -> pan');
    expect(isGsm7(text)).toBe(true);
  });

  test("a long typographic text stays GSM-7 and gets the full cap (the prod refusal)", () => {
    const text = renderTextbeltText({ text: `Here\u2019s the report. ${"word ".repeat(250)}` });
    expect(isGsm7(text)).toBe(true);
    expect(text.length).toBeLessThanOrEqual(TEXTBELT_MAX_MESSAGE_CHARS);
    expect(text.length).toBeGreaterThan(TEXTBELT_MAX_UNICODE_MESSAGE_CHARS);
    expect(text.endsWith("...")).toBe(true);
  });

  test("a text that still needs Unicode is cut to the Unicode cap, at a word", () => {
    const text = renderTextbeltText({ text: `\u{1F35D} ${"word ".repeat(250)}` });
    expect(isGsm7(text)).toBe(false);
    expect(text.length).toBeLessThanOrEqual(TEXTBELT_MAX_UNICODE_MESSAGE_CHARS);
    expect(text).toMatch(/word\.\.\.$/);
  });

  test("a short Unicode text is sent as written", () => {
    expect(
      renderTextbeltText({ text: "Caf\u00e9 \u041c\u043e\u0441\u043a\u0432\u0430 \u{1F35D}" }),
    ).toBe("Caf\u00e9 \u041c\u043e\u0441\u043a\u0432\u0430 \u{1F35D}");
  });

  test("refuses a descriptor missing its key or recipient, naming the field", () => {
    expect(() =>
      renderChannelPayload({ kind: "textbelt", options: { to: "+15555550123" } }, { text: "x" }),
    ).toThrow(/needs a string `key`/);
    expect(() =>
      renderChannelPayload({ kind: "textbelt", options: { key: "k", to: " " } }, { text: "x" }),
    ).toThrow(/needs a string `to`/);
  });
});

describe("links", () => {
  test("stripLinks removes URLs, www. and bare domains, keeping the words", () => {
    const text = stripLinks(
      "Try https://example.com/menu?x=1 or www.example.org, and see example.net/path (or not).",
    );
    expect(text).toBe("Try or, and see (or not).");
    expect(stripLinks("The menu (https://example.com) is long")).toBe("The menu is long");
    expect(stripLinks("Plain text with no links.")).toBe("Plain text with no links.");
  });

  test("stripLinks takes a report's source list, not its body", () => {
    const report =
      "Research: heat pumps\n\nThey work down to 40F [1][2].\n\nSources:\n[1] https://a.example.com/x\n[2] https://b.example.org";
    expect(stripLinks(report)).toBe("Research: heat pumps\n\nThey work down to 40F [1][2].");
  });

  test('links: "strip" sends the text without them, section URLs included; the default keeps them', () => {
    const stripping = textbeltChannel({ key: "k", to: "+15555550123", links: "strip" });
    const message = {
      text: "Menu at https://example.com/menu tonight",
      sections: [{ title: "More", url: "https://example.com/more" }],
    };
    expect(renderChannelPayload(stripping, message).body).toMatchObject({
      message: "Menu at tonight\n\nMore",
    });
    expect(renderChannelPayload(channel, message).body).toMatchObject({
      message: "Menu at https://example.com/menu tonight\n\nMore\nhttps://example.com/more",
    });
  });

  test("a journaled descriptor with a links value that is neither is refused", () => {
    expect(() =>
      renderChannelPayload(
        { kind: "textbelt", options: { key: "k", to: "+15555550123", links: "drop" } },
        { text: "x" },
      ),
    ).toThrow(/"keep" or "strip"/);
  });
});

describe("a Textbelt answer", () => {
  test.each([
    ['{"success":true,"quotaRemaining":40,"textId":12345}', undefined],
    ['{"success":false,"quotaRemaining":0,"error":"Out of quota"}', "Out of quota"],
    ['{"success":false}', "Textbelt did not confirm the send"],
    ["not json", "Textbelt's answer was not JSON"],
  ])("%s reads as %s", (body, reason) => {
    expect(textbeltRefusal(body)).toBe(reason);
  });

  test("advice names the fix and never the number or the key", () => {
    for (const detail of ["Out of quota", "Sending URLs requires whitelisting", "Invalid phone"]) {
      const advice = explainChannelFailure(channel, detail);
      expect.soft(advice, String(detail)).not.toContain("+15555550123");
      expect.soft(advice, String(detail)).not.toContain("textbelt-test-key");
    }
    expect(explainChannelFailure(channel, "Out of quota")).toMatch(/top it up/);
    expect(explainChannelFailure(channel, "URL not allowed")).toContain("textbelt.com/whitelist");
  });
});

describe("posting to Textbelt", () => {
  test("a success answer is delivered", async () => {
    const fetched = installStubStepFetch(() => ({ body: { success: true, textId: 1 } }));
    expect(await sendToChannel(channel, { text: "hi" })).toContain('"success":true');
    expect(fetched.calls[0]?.url).toBe("https://textbelt.com/text");
    expect(JSON.parse(String(fetched.calls[0]?.body))).toEqual({
      phone: "+15555550123",
      message: "hi",
      key: "textbelt-test-key",
    });
  });

  test("a 200 that says success:false is a terminal refusal, not a delivery", async () => {
    installStubStepFetch(() => ({ body: { success: false, error: "Out of quota" } }));
    const err = await sendToChannel(channel, { text: "hi" }).catch((thrown: unknown) => thrown);
    expect(err).toBeInstanceOf(ChannelDeliveryError);
    expect(err).toMatchObject({ channelKind: "textbelt", status: 200, retryable: false });
    expect((err as Error).message).toContain("Out of quota");
  });

  test("a 5xx stays retryable, as on every channel", async () => {
    installStubStepFetch(() => ({ status: 503, body: "busy" }));
    await expect(sendToChannel(channel, { text: "hi" })).rejects.toMatchObject({
      retryable: true,
    });
  });

  test("orFail(sendToChannel) makes the refusal a step's fatal error", async () => {
    installStubStepFetch(() => ({ body: { success: false, error: "Invalid phone number" } }));
    await expect(orFail(sendToChannel)(channel, { text: "hi" })).rejects.toThrow(/recipient/);
  });
});

describe("SMS encoding helpers", () => {
  test("isGsm7 accepts the SMS alphabet and refuses what forces UCS-2", () => {
    expect(
      isGsm7("Hello, World! $5 @ 7pm {ok} [x] ~ | \\ ^ \u20ac \u00e9\u00e8 \u00c5 \u0394_"),
    ).toBe(true);
    expect(isGsm7("`")).toBe(false);
    expect(isGsm7("\u2019")).toBe(false);
    expect(isGsm7("\u{1F35D}")).toBe(false);
  });

  test("plainSmsText leaves plain text alone", () => {
    expect(plainSmsText("Plain 'text' - here...")).toBe("Plain 'text' - here...");
  });

  test("cutSmsText cuts at a word near the end and never splits a surrogate pair", () => {
    expect(cutSmsText("short", 10)).toBe("short");
    expect(cutSmsText("one two three four", 12)).toBe("one two...");
    const cut = cutSmsText("\u{1F35D}".repeat(10), 8);
    expect(cut.length).toBeLessThanOrEqual(8);
    expect(cut.endsWith("...")).toBe(true);
    expect(cut.slice(0, -3)).toBe("\u{1F35D}".repeat(2));
  });
});
