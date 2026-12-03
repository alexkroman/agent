// Copyright 2026 the AAI authors. MIT license.
/**
 * Carrier signature checks on a SELF-HOSTED server's `/phone` — the webhook
 * (`GET|POST /phone`) and the Media Streams upgrade (`WS /phone`).
 *
 * The algorithms are `phone-signature.ts`'s, the same copy the managed
 * platform runs; this module decides WHEN they run on `createServerForRuntime`
 * and what a failure does.
 *
 * **On by the presence of the agent's own secret, exactly as on the platform.**
 * `TWILIO_AUTH_TOKEN` (or `TELNYX_PUBLIC_KEY`) in the agent env turns checking
 * on; an agent with neither is left as open as `/websocket`. Once any carrier
 * secret is set, a webhook naming a carrier this agent cannot verify is refused
 * — `?carrier=` is the caller's to write, so it must not select the branch that
 * checks nothing (`verifyPhoneWebhook`'s doc has the bypass).
 *
 * **Only a server that is ASKED checks**: `RuntimeServerOptions.telephonySignatures`.
 * `createAgentServer` (so `aai start` and a scaffold `server.mjs`) asks; the
 * deployed guest does not, because the platform verified the webhook before
 * brokering the sandbox, and the carrier dials the guest's `WS /phone` on a
 * sandbox tunnel URL whose signed form nothing inside the guest knows.
 *
 * **The signed URL is the PUBLIC one.** Twilio signs the URL it requested,
 * which behind a TLS-terminating proxy or a path-prefixing router is not what
 * this process sees. So the first candidate is `publicUrl` + the request's path
 * and query (`ws`/`wss` for the upgrade). The second is the request's own
 * `Host` + `X-Forwarded-Proto` — the origin the webhook's TwiML names for the
 * stream, so a handshake to that URL verifies even when `publicUrl` is a
 * different alias. Accepting either widens nothing: a signature is still an
 * HMAC under the agent's token over the exact URL, which only Twilio can
 * produce.
 *
 * **The WebSocket handshake IS signed by Twilio.** Twilio sends
 * `X-Twilio-Signature` on the Media Streams handshake, computed over the full
 * `wss://` URL with no parameters. Telnyx signs no media-socket handshake, so a
 * `?carrier=telnyx` upgrade is not checked here: an agent that declares Telnyx
 * relies on the webhook check and on `sessionContext` for the socket, and an
 * agent that declares only Twilio refuses a Telnyx upgrade before this runs.
 *
 * **`AAI_PHONE_SIGNATURE=log`** in the agent env checks and LOGS instead of
 * refusing — the migration step for a deployment that has `TWILIO_AUTH_TOKEN`
 * set for outbound calls and wants to see its inbound traffic verify before
 * enforcing. Anything else (or absent) enforces.
 *
 * @module
 */

import type http from "node:http";
import type { Logger } from "../logger.ts";
import {
  TELNYX_PUBLIC_KEY_SECRET,
  TWILIO_AUTH_TOKEN_SECRET,
  verifyPhoneWebhook,
  verifyTwilioSignature,
  type WebhookVerdict,
} from "./phone-signature.ts";

/**
 * The agent-env key that switches signature checks to log-only.
 *
 * @internal
 */
export const PHONE_SIGNATURE_MODE_ENV = "AAI_PHONE_SIGNATURE";

/** Largest webhook body read for verification. Twilio's are a few KB. */
export const MAX_PHONE_WEBHOOK_BODY_BYTES: number = 64 * 1024;

/** The request fields a check reads. */
type SignedRequest = Pick<http.IncomingMessage, "url" | "headers">;

/** @internal */
export type PhoneSignatureGate = {
  /** Whether `log` mode is on — a failed check is logged and admitted. */
  readonly logOnly: boolean;
  /** Check a webhook; true admits it. `rawBody` is `""` for a GET. */
  admitWebhook(req: SignedRequest, carrier: string, rawBody: string): boolean;
  /** Check a media-stream upgrade; true admits it. */
  admitUpgrade(req: SignedRequest, carrier: string): boolean;
};

function header(req: SignedRequest, name: string): string | undefined {
  const raw = req.headers[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

/** Every URL the carrier may have signed, in the order to try them. */
function signedUrlCandidates(
  req: SignedRequest,
  publicUrl: string | undefined,
  socket: boolean,
): string[] {
  const path = req.url ?? "/";
  const out: string[] = [];
  const base = publicUrl?.trim().replace(/\/+$/, "");
  if (base) out.push(`${socket ? base.replace(/^http/i, "ws") : base}${path}`);
  const host = header(req, "host");
  if (host) {
    const proto = header(req, "x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    const secure = proto === "https" || proto === "wss";
    const scheme = (socket ? "ws" : "http") + (secure ? "s" : "");
    out.push(`${scheme}://${host}${path}`);
  }
  return [...new Set(out)];
}

function headersOf(req: SignedRequest): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

/** The first passing verdict over the candidates, else the first failure. */
function firstOk(urls: string[], check: (url: string) => WebhookVerdict): WebhookVerdict {
  let failed: WebhookVerdict = { ok: false, reason: "no URL to verify against" };
  for (const [i, url] of urls.entries()) {
    const verdict = check(url);
    if (verdict.ok) return verdict;
    if (i === 0) failed = verdict;
  }
  return failed;
}

/**
 * The checks a server runs, or `undefined` when the agent configured no carrier
 * secret — in which case nothing is checked, as on the platform.
 *
 * @internal
 */
export function createPhoneSignatureGate(opts: {
  env: Record<string, string> | undefined;
  publicUrl?: string | undefined;
  logger: Logger;
}): PhoneSignatureGate | undefined {
  const env = opts.env ?? {};
  const authToken = env[TWILIO_AUTH_TOKEN_SECRET]?.trim() ? env[TWILIO_AUTH_TOKEN_SECRET] : "";
  const publicKey = env[TELNYX_PUBLIC_KEY_SECRET]?.trim() ? env[TELNYX_PUBLIC_KEY_SECRET] : "";
  if (!(authToken || publicKey)) return undefined;
  const mode = env[PHONE_SIGNATURE_MODE_ENV]?.trim().toLowerCase();
  if (mode !== undefined && mode !== "" && mode !== "log" && mode !== "enforce") {
    opts.logger.warn(
      `${PHONE_SIGNATURE_MODE_ENV}=${mode} is not "log" or "enforce"; enforcing carrier signatures`,
    );
  }
  const logOnly = mode === "log";
  // Only the secrets, so a blank one cannot satisfy the platform helper's
  // "configured" test and a check is never run against an empty key.
  const secrets: Record<string, string> = {};
  if (authToken) secrets[TWILIO_AUTH_TOKEN_SECRET] = authToken;
  if (publicKey) secrets[TELNYX_PUBLIC_KEY_SECRET] = publicKey;
  const { logger, publicUrl } = opts;

  function decide(verdict: WebhookVerdict, what: string, carrier: string): boolean {
    if (verdict.ok) return true;
    if (logOnly) {
      logger.warn(
        `telephony: ${what} signature check FAILED (${verdict.reason}); admitted because ` +
          `${PHONE_SIGNATURE_MODE_ENV}=log`,
        { carrier },
      );
      return true;
    }
    logger.warn(`telephony: refusing ${what} — ${verdict.reason}`, { carrier });
    return false;
  }

  return {
    logOnly,
    admitWebhook(req, carrier, rawBody) {
      const headers = headersOf(req);
      const verdict = firstOk(signedUrlCandidates(req, publicUrl, false), (url) =>
        verifyPhoneWebhook({ carrier, env: secrets, url, rawBody, headers }),
      );
      return decide(verdict, "/phone webhook", carrier);
    },
    admitUpgrade(req, carrier) {
      // Telnyx signs no media-socket handshake — see the module doc.
      if (carrier !== "twilio" || !authToken) return true;
      const signature = header(req, "x-twilio-signature") ?? null;
      const verdict = firstOk(signedUrlCandidates(req, publicUrl, true), (url) =>
        verifyTwilioSignature({ authToken, url, params: new URLSearchParams(), signature }),
      );
      return decide(verdict, "/phone upgrade", carrier);
    },
  };
}

/**
 * Read a webhook body up to {@link MAX_PHONE_WEBHOOK_BODY_BYTES}, or `null`
 * past it.
 *
 * @internal
 */
export async function readPhoneWebhookBody(req: AsyncIterable<unknown>): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > MAX_PHONE_WEBHOOK_BODY_BYTES) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf-8");
}
