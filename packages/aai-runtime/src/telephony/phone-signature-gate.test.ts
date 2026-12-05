// Copyright 2026 the AAI authors. MIT license.
/**
 * A self-hosted server's carrier signature checks on `/phone`: when they run,
 * which URL they sign against, and what a failure does in each mode.
 */

import { createHmac } from "node:crypto";
import type http from "node:http";
import { Duplex, Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { WebSocketServer } from "ws";
import { silentLogger } from "../logger.ts";
import type { SessionRuntime } from "../server/index.ts";
import {
  createPhoneSignatureGate,
  MAX_PHONE_WEBHOOK_BODY_BYTES,
  PHONE_SIGNATURE_MODE_ENV,
  type PhoneSignatureGate,
} from "./phone-signature-gate.ts";
import { answerTelephonyWebhook, handleTelephonyUpgrade } from "./telephony-server.ts";

const TOKEN = "12345678901234567890123456789012";
const PUBLIC = "https://agent.example.com";

/** Twilio's documented scheme, written out rather than reusing the implementation. */
function sign(url: string, params: Record<string, string> = {}): string {
  let payload = url;
  for (const name of Object.keys(params).sort((a, b) => Number(a > b) - Number(a < b)))
    payload += name + params[name];
  return createHmac("sha1", TOKEN).update(payload, "utf-8").digest("base64");
}

function gate(env: Record<string, string>, publicUrl: string | undefined = PUBLIC) {
  const warn = vi.fn();
  const g = createPhoneSignatureGate({ env, publicUrl, logger: { ...silentLogger, warn } });
  return { g, warn };
}

function req(url: string, headers: http.IncomingHttpHeaders = {}) {
  return { url, headers: { host: "127.0.0.1:3000", ...headers } };
}

const PARAMS = { To: "+15557654321", CallSid: "CA1", From: "+15551234567" };
const BODY = new URLSearchParams(PARAMS).toString();
const PATH = "/phone?carrier=twilio&param.call=c_1";

describe("createPhoneSignatureGate", () => {
  test("no carrier secret in the env checks nothing", () => {
    expect(gate({}).g).toBeUndefined();
    // A blank one is not a secret either.
    expect(gate({ TWILIO_AUTH_TOKEN: "  " }).g).toBeUndefined();
  });

  test("a correctly signed webhook is admitted, against the PUBLIC url", () => {
    const { g } = gate({ TWILIO_AUTH_TOKEN: TOKEN });
    const sig = sign(`${PUBLIC}${PATH}`, PARAMS);
    expect(g?.admitWebhook(req(PATH, { "x-twilio-signature": sig }), "twilio", BODY)).toBe(true);
  });

  test("form parameters are signed sorted by name, whatever order they arrive in", () => {
    const { g } = gate({ TWILIO_AUTH_TOKEN: TOKEN });
    const sig = sign(`${PUBLIC}${PATH}`, PARAMS);
    const reordered = "From=%2B15551234567&To=%2B15557654321&CallSid=CA1";
    expect(g?.admitWebhook(req(PATH, { "x-twilio-signature": sig }), "twilio", reordered)).toBe(
      true,
    );
  });

  test("a wrong signature is refused", () => {
    const { g, warn } = gate({ TWILIO_AUTH_TOKEN: TOKEN });
    const sig = sign(`${PUBLIC}${PATH}`, { ...PARAMS, CallSid: "CA2" });
    expect(g?.admitWebhook(req(PATH, { "x-twilio-signature": sig }), "twilio", BODY)).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
  });

  test("a missing header is refused", () => {
    const { g } = gate({ TWILIO_AUTH_TOKEN: TOKEN });
    expect(g?.admitWebhook(req(PATH), "twilio", BODY)).toBe(false);
  });

  test("behind a proxy, a signature over the PUBLIC url passes and one over the internal url only via Host", () => {
    // The container sees `http://127.0.0.1:3000`; Twilio signed the public
    // URL, with a path prefix the proxy strips.
    const { g } = gate({ TWILIO_AUTH_TOKEN: TOKEN }, "https://edge.example.com/agents/one/");
    const sig = sign(`https://edge.example.com/agents/one${PATH}`, PARAMS);
    expect(g?.admitWebhook(req(PATH, { "x-twilio-signature": sig }), "twilio", BODY)).toBe(true);
    // A signature for a URL that is neither the public one nor the request's own fails.
    const other = sign(`https://evil.example.com${PATH}`, PARAMS);
    expect(g?.admitWebhook(req(PATH, { "x-twilio-signature": other }), "twilio", BODY)).toBe(false);
  });

  test("with no publicUrl the request's Host and X-Forwarded-Proto stand in", () => {
    const { g } = gate({ TWILIO_AUTH_TOKEN: TOKEN }, undefined);
    const headers = { host: "abc.trycloudflare.com", "x-forwarded-proto": "https" };
    const sig = sign(`https://abc.trycloudflare.com${PATH}`, PARAMS);
    expect(
      g?.admitWebhook(req(PATH, { ...headers, "x-twilio-signature": sig }), "twilio", BODY),
    ).toBe(true);
  });

  test("once a Twilio token is set, ?carrier=telnyx cannot select a branch that checks nothing", () => {
    const { g } = gate({ TWILIO_AUTH_TOKEN: TOKEN });
    expect(g?.admitWebhook(req("/phone?carrier=telnyx"), "telnyx", BODY)).toBe(false);
  });

  test(`${PHONE_SIGNATURE_MODE_ENV}=log admits a failed check and says so`, () => {
    const { g, warn } = gate({ TWILIO_AUTH_TOKEN: TOKEN, [PHONE_SIGNATURE_MODE_ENV]: "log" });
    expect(g?.admitWebhook(req(PATH), "twilio", BODY)).toBe(true);
    expect(String(warn.mock.calls[0]?.[0])).toContain("FAILED");
  });

  test("an unknown mode value enforces, with a warning", () => {
    const { g, warn } = gate({ TWILIO_AUTH_TOKEN: TOKEN, [PHONE_SIGNATURE_MODE_ENV]: "loud" });
    expect(warn).toHaveBeenCalledOnce();
    expect(g?.admitWebhook(req(PATH), "twilio", BODY)).toBe(false);
  });

  describe("the Media Streams upgrade", () => {
    const WS_PATH = "/phone?carrier=twilio";

    test("is admitted with Twilio's signature over the wss:// url and no params", () => {
      const { g } = gate({ TWILIO_AUTH_TOKEN: TOKEN });
      const sig = sign(`wss://agent.example.com${WS_PATH}`);
      expect(g?.admitUpgrade(req(WS_PATH, { "x-twilio-signature": sig }), "twilio")).toBe(true);
    });

    test("is admitted at the stream url the webhook's TwiML named (Host + proto)", () => {
      const { g } = gate({ TWILIO_AUTH_TOKEN: TOKEN });
      const headers = { host: "abc.trycloudflare.com", "x-forwarded-proto": "https" };
      const sig = sign(`wss://abc.trycloudflare.com${WS_PATH}`);
      expect(
        g?.admitUpgrade(req(WS_PATH, { ...headers, "x-twilio-signature": sig }), "twilio"),
      ).toBe(true);
    });

    test("is refused unsigned, or signed as an https url", () => {
      const { g } = gate({ TWILIO_AUTH_TOKEN: TOKEN });
      expect(g?.admitUpgrade(req(WS_PATH), "twilio")).toBe(false);
      const https = sign(`https://agent.example.com${WS_PATH}`);
      expect(g?.admitUpgrade(req(WS_PATH, { "x-twilio-signature": https }), "twilio")).toBe(false);
    });

    test("is not checked for Telnyx, which signs no handshake", () => {
      const { g } = gate({ TWILIO_AUTH_TOKEN: TOKEN });
      expect(g?.admitUpgrade(req("/phone?carrier=telnyx"), "telnyx")).toBe(true);
    });
  });
});

/** A captured response. */
function response() {
  const out = { status: 0, body: "" };
  return {
    out,
    res: {
      writeHead(status: number) {
        out.status = status;
      },
      end(body: string) {
        out.body = body;
      },
    },
  };
}

function postReq(url: string, body: string, headers: http.IncomingHttpHeaders = {}) {
  return Object.assign(Readable.from([Buffer.from(body)]), {
    ...req(url, headers),
    method: "POST",
  });
}

describe("answerTelephonyWebhook", () => {
  const signatures = gate({ TWILIO_AUTH_TOKEN: TOKEN }).g;

  test("answers TwiML for a signed POST", async () => {
    const { out, res } = response();
    const sig = sign(`${PUBLIC}${PATH}`, PARAMS);
    await answerTelephonyWebhook({
      req: postReq(PATH, BODY, { "x-twilio-signature": sig }),
      res,
      logger: silentLogger,
      carriers: ["twilio"],
      signatures,
    });
    expect(out.status).toBe(200);
    expect(out.body).toContain("<Stream");
    // The caller's number rides the stream as the reserved parameter, from
    // the SIGNED body, so the session can read it as `call.remoteNumber`.
    expect(out.body).toContain('<Parameter name="aai_remote_number" value="+15551234567"/>');
  });

  test("403s an unsigned POST, and answers it when no gate is configured", async () => {
    const refused = response();
    await answerTelephonyWebhook({
      req: postReq(PATH, BODY),
      res: refused.res,
      logger: silentLogger,
      carriers: ["twilio"],
      signatures,
    });
    expect(refused.out.status).toBe(403);
    const open = response();
    await answerTelephonyWebhook({
      req: postReq(PATH, BODY),
      res: open.res,
      logger: silentLogger,
      carriers: ["twilio"],
    });
    expect(open.out.status).toBe(200);
  });

  test("names an undeclared carrier (404) before reading the body or checking a signature", async () => {
    const { out, res } = response();
    await answerTelephonyWebhook({
      req: postReq("/phone?carrier=telnyx", BODY),
      res,
      logger: silentLogger,
      carriers: ["twilio"],
      signatures,
    });
    expect(out.status).toBe(404);
    expect(out.body).toContain("telnyx");
  });

  test("413s a body past the cap rather than buffering it", async () => {
    const { out, res } = response();
    await answerTelephonyWebhook({
      req: postReq(PATH, "x".repeat(MAX_PHONE_WEBHOOK_BODY_BYTES + 1)),
      res,
      logger: silentLogger,
      carriers: ["twilio"],
      signatures,
    });
    expect(out.status).toBe(413);
  });
});

describe("handleTelephonyUpgrade with signatures", () => {
  function upgrade(signatures: PhoneSignatureGate | undefined, headers = {}) {
    const written: string[] = [];
    // A real socket that records what is written to it, and a real server whose
    // handshake is observed rather than run.
    const socket = new Duplex({
      read() {
        /* nothing to read */
      },
      write(chunk: Buffer, _encoding, done) {
        written.push(chunk.toString());
        done();
      },
    });
    const wss = new WebSocketServer({ noServer: true });
    const handleUpgrade = vi.spyOn(wss, "handleUpgrade").mockImplementation(() => undefined);
    const claimed = handleTelephonyUpgrade({
      req: req("/phone?carrier=twilio", headers) as http.IncomingMessage,
      socket,
      head: Buffer.alloc(0),
      wss,
      runtime: {} as SessionRuntime,
      logger: silentLogger,
      carriers: ["twilio"],
      signatures,
    });
    return { claimed, written, handleUpgrade };
  }

  test("refuses an unsigned Twilio handshake with a 403 status line", () => {
    const { claimed, written, handleUpgrade } = upgrade(gate({ TWILIO_AUTH_TOKEN: TOKEN }).g);
    expect(claimed).toBe(true);
    expect(written[0]).toMatch(/^HTTP\/1\.1 403/);
    expect(handleUpgrade).not.toHaveBeenCalled();
  });

  test("completes a signed one", () => {
    const sig = sign("wss://agent.example.com/phone?carrier=twilio");
    const { handleUpgrade } = upgrade(gate({ TWILIO_AUTH_TOKEN: TOKEN }).g, {
      "x-twilio-signature": sig,
    });
    expect(handleUpgrade).toHaveBeenCalledOnce();
  });

  test("log mode completes an unsigned one", () => {
    const { handleUpgrade } = upgrade(
      gate({ TWILIO_AUTH_TOKEN: TOKEN, [PHONE_SIGNATURE_MODE_ENV]: "log" }).g,
    );
    expect(handleUpgrade).toHaveBeenCalledOnce();
  });
});
