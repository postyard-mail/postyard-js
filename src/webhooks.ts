import { WebhookVerificationError } from "./errors.js";

export type WebhookEventType =
  | "message.received"
  | "message.sent"
  | "message.delivered"
  | "message.bounced"
  | "message.complained"
  | "message.failed"
  | "domain.verified"
  | "domain.status_changed"
  | "usage.threshold_reached"
  | "organization.sending_paused"
  | "webhook.test"
  | (string & {});

export interface WebhookEvent {
  /** The same for every attempt to deliver the event: use it to ignore repeats. */
  id: string;
  type: WebhookEventType;
  created_at: string;
  organization_id: string;
  data: Record<string, unknown>;
}

export interface VerifyWebhookOptions {
  /** How far the timestamp may be from now, either way. Default 300. */
  toleranceSeconds?: number | undefined;
}

/**
 * Checks a webhook's signature (Standard Webhooks) and timestamp and returns its event. Throws
 * `WebhookVerificationError` otherwise.
 *
 * `payload` must be the raw body, before any JSON parsing. The signature header may hold several
 * signatures (while a rotated secret is still valid); one that matches is enough.
 */
export async function verifyWebhook(
  payload: string | Uint8Array | ArrayBuffer,
  headers: Headers | Record<string, string | string[] | undefined>,
  secret: string,
  options: VerifyWebhookOptions = {},
): Promise<WebhookEvent> {
  const id = header(headers, "webhook-id");
  const timestamp = header(headers, "webhook-timestamp");
  const signatures = header(headers, "webhook-signature");

  const tolerance = options.toleranceSeconds ?? 300;
  const age = Date.now() / 1000 - Number(timestamp);
  if (!/^\d+$/.test(timestamp) || !(Math.abs(age) <= tolerance)) {
    throw new WebhookVerificationError("the webhook's timestamp is not within the tolerance");
  }

  const body = typeof payload === "string" ? new TextEncoder().encode(payload) : new Uint8Array(payload);
  const prefix = new TextEncoder().encode(`${id}.${timestamp}.`);
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix);
  signed.set(body, prefix.length);

  const key = await importSecret(secret);
  let valid = false;
  for (const signature of signatures.split(" ")) {
    const bytes = signature.startsWith("v1,") ? decodeBase64(signature.slice(3)) : null;
    // `subtle.verify` compares in constant time.
    if (bytes && (await crypto.subtle.verify("HMAC", key, bytes, signed))) valid = true;
  }
  if (!valid) throw new WebhookVerificationError("no signature of the webhook matches");

  try {
    return JSON.parse(new TextDecoder().decode(body)) as WebhookEvent;
  } catch {
    throw new WebhookVerificationError("the webhook's body is not JSON");
  }
}

function header(headers: Headers | Record<string, string | string[] | undefined>, name: string): string {
  let value: string | string[] | null | undefined;
  if (typeof headers.get === "function") value = (headers as Headers).get(name);
  else value = Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
  if (Array.isArray(value)) value = value.join(" ");
  if (!value) throw new WebhookVerificationError(`the ${name} header is missing`);
  return value;
}

async function importSecret(secret: string): Promise<CryptoKey> {
  const bytes = decodeBase64(secret.startsWith("whsec_") ? secret.slice(6) : secret);
  // An empty key would accept signatures anyone can make.
  if (!bytes || bytes.length === 0) throw new TypeError("secret is not a webhook signing secret (whsec_...)");
  return crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
}

function decodeBase64(text: string): Uint8Array<ArrayBuffer> | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}
