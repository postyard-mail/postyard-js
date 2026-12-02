import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { verifyWebhook, WebhookVerificationError } from "../dist/index.js";

const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const OTHER = "whsec_c2Vjb25kLXNlY3JldC1mb3ItdGVzdHM=";
const BODY = JSON.stringify({ id: "evt_1", type: "message.received", data: { subject: "Żółw" } });
const now = () => Math.floor(Date.now() / 1000);

function sign(secret, timestamp, body = BODY) {
  const mac = createHmac("sha256", Buffer.from(secret.slice(6), "base64"));
  return `v1,${mac.update(`evt_1.${timestamp}.${body}`).digest("base64")}`;
}
function headers(signature, timestamp = now()) {
  return { "Webhook-Id": "evt_1", "Webhook-Timestamp": String(timestamp), "Webhook-Signature": signature };
}
const rejects = (promise) => assert.rejects(promise, WebhookVerificationError);

test("the Standard Webhooks vector", async () => {
  const body = '{"test": 2432232314}';
  const vector = {
    "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
    "webhook-timestamp": "1614265330",
    "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
  };
  const anyAge = { toleranceSeconds: Infinity };
  assert.deepEqual(await verifyWebhook(body, vector, SECRET, anyAge), { test: 2432232314 });
  await rejects(verifyWebhook(body.replace("4", "5"), vector, SECRET, anyAge));
});

test("a valid delivery, as text or bytes, with plain or Headers headers", async () => {
  const valid = headers(sign(SECRET, now()));
  assert.equal((await verifyWebhook(BODY, valid, SECRET)).type, "message.received");
  assert.equal((await verifyWebhook(Buffer.from(BODY), new Headers(valid), SECRET)).data.subject, "Żółw");
});

test("wrong secret, changed id, malformed signature, missing header", async () => {
  const valid = headers(sign(SECRET, now()));
  await rejects(verifyWebhook(BODY, valid, OTHER));
  await rejects(verifyWebhook(BODY, { ...valid, "Webhook-Id": "evt_2" }, SECRET));
  await rejects(verifyWebhook(BODY, headers(sign(SECRET, now()).replace("v1,", "v2,")), SECRET));
  await rejects(verifyWebhook(BODY, headers("v1,***"), SECRET));
  await rejects(verifyWebhook(BODY, headers("v1,"), SECRET));
  await rejects(verifyWebhook(BODY, { ...valid, "Webhook-Signature": undefined }, SECRET));
});

test("stale and future timestamps", async () => {
  for (const t of [now() - 301, now() + 305, "", "abc", "1e9"]) {
    await rejects(verifyWebhook(BODY, headers(sign(SECRET, t), t), SECRET));
  }
  const t = now() - 290;
  await verifyWebhook(BODY, headers(sign(SECRET, t), t), SECRET);
});

test("during a rotation either secret is enough", async () => {
  const t = now();
  const both = headers(`${sign(OTHER, t)} ${sign(SECRET, t)}`, t);
  await verifyWebhook(BODY, both, SECRET);
  await verifyWebhook(BODY, both, OTHER);
});

test("an empty secret is refused, not used as a key", async () => {
  const t = now();
  const forged = headers(sign("whsec_", t), t);
  for (const secret of ["", "whsec_"]) await assert.rejects(verifyWebhook(BODY, forged, secret), TypeError);
});
