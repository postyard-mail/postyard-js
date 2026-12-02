import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { inspect } from "node:util";
import { Postyard, PostyardApiError, PostyardConnectionError } from "../dist/index.js";
import { VERSION } from "../dist/version.js";

/** A client whose fetch answers with `replies` in turn, and the requests it made. */
function mock(...replies) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), ...init });
    const reply = replies[calls.length - 1];
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { calls, client: new Postyard({ apiKey: "py_live_test", fetch }) };
}
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers });
const failure = (status, code, headers = {}, extra = {}) =>
  json({ error: { code, message: `${code} happened`, request_id: "req_1", ...extra } }, status, headers);
const send = { id: "send_1", recipients: [] };

test("a send keeps one generated idempotency key over its retries", async () => {
  const { calls, client } = mock(
    failure(429, "rate_limited", { "retry-after": "0" }),
    failure(503, "unavailable", { "retry-after": "0" }),
    json(send),
  );
  assert.deepEqual(await client.messages.send("mb", { to: ["a@example.com"], text: "hi" }), send);

  const keys = calls.map((c) => c.headers["idempotency-key"]);
  assert.match(keys[0], /^[0-9a-f-]{36}$/);
  assert.deepEqual(keys, [keys[0], keys[0], keys[0]]);
  assert.deepEqual(calls.map((c) => c.body), Array(3).fill('{"to":["a@example.com"],"text":"hi"}'));
  assert.equal(calls[0].url, "https://api.postyard.dev/v1/mailboxes/mb/messages");
});

test("each send gets its own key, and the caller's key wins", async () => {
  const { calls, client } = mock(json(send), json(send), json(send));
  await client.drafts.send("d1");
  await client.drafts.send("d1");
  await client.messages.reply("m1", { text: "hi" }, { idempotencyKey: "order-42" });
  const keys = calls.map((c) => c.headers["idempotency-key"]);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(keys[2], "order-42");
});

test("Retry-After is waited for, unless it is longer than a minute", async () => {
  const short = mock(failure(429, "rate_limited", { "retry-after": "1" }), json({ data: [] }));
  const started = Date.now();
  await short.client.domains.list();
  assert.ok(Date.now() - started >= 990);

  const long = mock(failure(429, "rate_limited", { "retry-after": "3600" }));
  await assert.rejects(long.client.domains.list(), { code: "rate_limited", retryAfter: 3600 });
});

test("what must not be repeated is sent once", async () => {
  const draft = (c) => c.drafts.create("mb", { text: "hi" });
  const list = (c) => c.domains.list();
  const cases = [
    // A 503 may have taken effect: repeating this could leave two drafts.
    [draft, failure(503, "unavailable", { "retry-after": "0" })],
    [list, failure(503, "not_configured")],
    [list, failure(429, "limit_reached")],
    [(c) => c.drafts.send("d1"), failure(409, "idempotency_in_flight")],
    [list, failure(404, "not_found")],
    [list, failure(500, "internal")],
    [list, failure(502, "upstream_error")],
  ];
  for (const [call, reply] of cases) {
    const { calls, client } = mock(reply);
    await assert.rejects(call(client), PostyardApiError);
    assert.equal(calls.length, 1);
  }
  // A 429 is refused before anything happens, so any request may be repeated.
  const { calls, client } = mock(failure(429, "rate_limited", { "retry-after": "0" }), json({ id: "d1" }, 201));
  await draft(client);
  assert.equal(calls.length, 2);
});

test("retries stop after maxRetries", async () => {
  const { calls, client } = mock(...Array(9).fill(0).map(() => failure(503, "unavailable", { "retry-after": "0" })));
  await assert.rejects(client.domains.list(), { code: "unavailable" });
  assert.equal(calls.length, 3);
});

test("errors carry the envelope, its extra fields and the send's key", async () => {
  const { client } = mock(failure(429, "limit_reached", {}, { limit_cents: 5000 }));
  const error = await client.drafts.send("d1", { idempotencyKey: "k1" }).catch((e) => e);
  assert.ok(error instanceof PostyardApiError);
  assert.deepEqual(
    [error.status, error.code, error.message, error.requestId, error.retryAfter, error.details, error.idempotencyKey],
    [429, "limit_reached", "limit_reached happened", "req_1", null, { limit_cents: 5000 }, "k1"],
  );
});

test("an answer without the envelope and a network failure are errors too", async () => {
  const proxy = mock(new Response("<h1>Bad gateway</h1>", { status: 502, headers: { "x-request-id": "req_2" } }));
  await assert.rejects(proxy.client.me.get(), { status: 502, code: "unexpected_response", requestId: "req_2" });

  const offline = mock(new TypeError("fetch failed"));
  const error = await offline.client.drafts.send("d1").catch((e) => e);
  assert.ok(error instanceof PostyardConnectionError);
  assert.equal(error.idempotencyKey, offline.calls[0].headers["idempotency-key"]);
});

test("an aborted send keeps its key and the reason, also between retries", async () => {
  const hanging = (url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  const busy = async () => failure(503, "unavailable", { "retry-after": "30" });
  for (const fetch of [hanging, busy]) {
    const controller = new AbortController();
    const client = new Postyard({ apiKey: "py_live_test", fetch });
    const sending = client.drafts.send("d1", { signal: controller.signal, idempotencyKey: "k1" }).catch((e) => e);
    setTimeout(() => controller.abort(new Error("stop")), 20);
    const error = await sending;
    assert.ok(error instanceof PostyardConnectionError, String(error));
    assert.deepEqual([error.idempotencyKey, error.cause.message], ["k1", "stop"]);
    assert.match(error.message, /aborted/);
  }
});

test("a redirect is an error, and nothing is sent to its target", async (t) => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(307, { location: "/elsewhere" }).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const client = new Postyard({ apiKey: "py_live_test", baseUrl: `http://127.0.0.1:${server.address().port}` });
  const error = await client.drafts.send("d1", { idempotencyKey: "k1" }).catch((e) => e);
  assert.deepEqual([error.status, error.code, error.idempotencyKey], [307, "unexpected_response", "k1"]);
  assert.deepEqual(seen, ["/v1/drafts/d1/send"]);
});

test("a 2xx without JSON is an error with the send's key", async () => {
  const { client } = mock(new Response("<h1>Welcome</h1>"));
  await assert.rejects(client.drafts.send("d1", { idempotencyKey: "k1" }), { status: 200, code: "unexpected_response", idempotencyKey: "k1" });
});

test("a key that cannot be a header is refused before anything is sent", async () => {
  const { calls, client } = mock();
  for (const idempotencyKey of ["", "a b", "a\n", "é", "k".repeat(256)]) {
    await assert.rejects(client.drafts.send("d1", { idempotencyKey }), TypeError);
  }
  assert.equal(calls.length, 0);
});

test("timeoutMs ends a call but not a stream that has started", async () => {
  const slow = async (url, { signal }) => {
    const body = new ReadableStream({
      async pull(c) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        if (signal.aborted) return c.error(signal.reason);
        c.enqueue(new TextEncoder().encode("late"));
        c.close();
      },
    });
    return new Response(body);
  };
  const client = new Postyard({ apiKey: "py_live_test", fetch: slow, timeoutMs: 20 });
  const path = "/v1/exports/{id}/download";
  const params = { id: "e1" };
  await assert.rejects(client.download(path, { params }), /timed out after 20 ms/);
  assert.equal(await (await client.download(path, { params, timeoutMs: Infinity })).text(), "late");
  assert.equal(await new Response(await client.downloadStream(path, { params })).text(), "late");
});

test("iterate follows the cursors and keeps the filters", async () => {
  const { calls, client } = mock(
    json({ items: [{ id: "1" }, { id: "2" }], next_cursor: "c/2" }),
    json({ items: [{ id: "3" }], next_cursor: null }),
  );
  const ids = [];
  for await (const c of client.conversations.iterate({ folder: "sent", unread_only: true })) ids.push(c.id);
  assert.deepEqual(ids, ["1", "2", "3"]);
  assert.deepEqual(
    calls.map((c) => new URL(c.url).search),
    ["?folder=sent&unread_only=true", "?folder=sent&unread_only=true&cursor=c%2F2"],
  );
});

test("path values are escaped, and cannot change the path", async () => {
  const { calls, client } = mock(new Response(null, { status: 204 }));
  await client.sends.removeSuppression("a/b?@example.com");
  assert.equal(calls[0].url, "https://api.postyard.dev/v1/suppressions/a%2Fb%3F%40example.com");
  await assert.rejects(client.domains.delete(".."), TypeError);
  await assert.rejects(client.domains.delete(""), TypeError);
  assert.equal(calls.length, 1);
});

test("the API key is not printed", () => {
  const { client } = mock();
  assert.doesNotMatch(inspect(client, { depth: 9, showHidden: true }), /py_live/);
  assert.throws(() => new Postyard({ apiKey: "py_live_a\nb" }), (e) => !e.message.includes("py_live"));
});

test("VERSION is the package's version", () => {
  assert.equal(VERSION, JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version);
});
