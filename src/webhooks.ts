import { createHmac, timingSafeEqual } from "node:crypto";
import { XpayZSignatureError } from "./errors.js";
import type { WebhookEvent } from "./types.js";

/** Deliveries more than 5 minutes old (or ahead) are refused, so a captured request cannot be replayed later. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

export interface VerifyOptions {
  /** Seconds a delivery may be old. Default 300. */
  tolerance?: number;
  /** Current Unix time in seconds (for tests). */
  now?: number;
}

/**
 * Checks a webhook delivery and returns the event.
 *
 * - `secret`: the endpoint's signing secret. While you rotate it, pass both: `[newSecret, oldSecret]`.
 * - `header`: the `XpayZ-Signature` request header: `t=<unix time>,v1=<hex HMAC-SHA256 of "t.body">`.
 * - `rawBody`: the request body exactly as received (a string or Buffer). Do not parse and re-serialise it first.
 *
 * Throws `XpayZSignatureError` when the signature is missing, wrong or too old.
 */
export function verifyWebhook(
  secret: string | string[],
  header: string | string[] | undefined | null,
  rawBody: string | Uint8Array,
  options: VerifyOptions = {},
): WebhookEvent {
  const secrets = (Array.isArray(secret) ? secret : [secret]).filter(
    (s) => typeof s === "string" && s !== "",
  );
  if (!secrets.length)
    throw new XpayZSignatureError("No webhook secret given.");
  const value = Array.isArray(header) ? header.join(",") : header;
  if (!value) throw new XpayZSignatureError("Missing XpayZ-Signature header.");
  let time: number | null = null;
  const signatures: string[] = [];
  for (const part of value.split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t" && v && /^\d{1,12}$/.test(v)) time = Number(v);
    else if (k === "v1" && v && /^[0-9a-f]{64}$/.test(v)) signatures.push(v);
  }
  if (time === null || !signatures.length)
    throw new XpayZSignatureError("Malformed XpayZ-Signature header.");
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - time) > (options.tolerance ?? DEFAULT_TOLERANCE_SECONDS))
    throw new XpayZSignatureError(
      "Webhook timestamp is outside the allowed window (possible replay).",
    );
  const body =
    typeof rawBody === "string"
      ? Buffer.from(rawBody, "utf8")
      : Buffer.from(rawBody);
  const signed = Buffer.concat([Buffer.from(`${time}.`, "utf8"), body]);
  const ok = secrets.some((s) => {
    const expected = Buffer.from(
      createHmac("sha256", s).update(signed).digest("hex"),
    );
    return signatures.some((sig) =>
      timingSafeEqual(expected, Buffer.from(sig)),
    );
  });
  if (!ok) throw new XpayZSignatureError("Webhook signature does not match.");
  let event: unknown;
  try {
    event = JSON.parse(body.toString("utf8"));
  } catch {
    throw new XpayZSignatureError("Webhook body is not JSON.");
  }
  return event as WebhookEvent;
}

/** Builds an XpayZ-Signature header, for testing your own webhook handler. */
export function signWebhook(
  secret: string,
  rawBody: string,
  time = Math.floor(Date.now() / 1000),
): string {
  return `t=${time},v1=${createHmac("sha256", secret).update(`${time}.${rawBody}`).digest("hex")}`;
}
