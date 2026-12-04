// Offline checks: request shape, retries, errors, webhook signatures. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  XpayZ,
  XpayZError,
  XpayZSignatureError,
  verifyWebhook,
  signWebhook,
} from "../dist/esm/index.js";

const KEY = "xpz_test_0123456789abcdef." + "A".repeat(43);
function fake(responses) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init, headers: { ...init.headers } });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return new Response(
      typeof next.body === "string" ? next.body : JSON.stringify(next.body),
      { status: next.status },
    );
  };
  return { calls, fetch };
}

test("refuses bad keys and plain-HTTP addresses", () => {
  assert.throws(() => new XpayZ({ apiKey: "sk_live_x" }), TypeError);
  assert.throws(
    () => new XpayZ({ apiKey: KEY, baseUrl: "http://api.example.com" }),
    /https/,
  );
  assert.throws(
    () =>
      new XpayZ({ apiKey: KEY, baseUrl: "https://user:pw@api.example.com" }),
    /https/,
  );
  assert.ok(new XpayZ({ apiKey: KEY, baseUrl: "http://127.0.0.1:3291" }));
  assert.equal(new XpayZ({ apiKey: KEY }).mode, "sandbox");
});

test("creates a session: key, JSON body, idempotency key, no redirects", async () => {
  const f = fake([
    { status: 201, body: { id: "cs_1", status: "open", client_token: "t" } },
  ]);
  const x = new XpayZ({
    apiKey: KEY,
    baseUrl: "https://api.example.com/",
    fetch: f.fetch,
  });
  const s = await x.checkoutSessions.create({
    player_ref: "p1",
    asset: "USDT_TRON",
    method: "address",
    amount: "10.00",
  });
  assert.equal(s.id, "cs_1");
  const c = f.calls[0];
  assert.equal(c.url, "https://api.example.com/v1/checkout/sessions");
  assert.equal(c.method, "POST");
  assert.equal(c.headers.Authorization, `Bearer ${KEY}`);
  assert.match(c.headers["Idempotency-Key"], /^[0-9a-f-]{36}$/);
  assert.equal(c.redirect, "manual");
  assert.deepEqual(JSON.parse(c.body), {
    player_ref: "p1",
    asset: "USDT_TRON",
    method: "address",
    amount: "10.00",
  });
});

test("retries network trouble and 5xx with the same idempotency key; stops on 4xx", async () => {
  const f = fake([
    new TypeError("socket hang up"),
    { status: 503, body: { code: "unavailable" } },
    { status: 201, body: { id: "cs_2" } },
  ]);
  const x = new XpayZ({ apiKey: KEY, fetch: f.fetch });
  await x.checkoutSessions.create(
    { player_ref: "p", asset: "USDT_BSC", method: "address" },
    { idempotencyKey: "order-42" },
  );
  assert.equal(f.calls.length, 3);
  assert.ok(f.calls.every((c) => c.headers["Idempotency-Key"] === "order-42"));

  const g = fake([
    {
      status: 422,
      body: {
        code: "below_minimum",
        detail: "At least 1.00",
        request_id: "req-9",
      },
    },
  ]);
  const y = new XpayZ({ apiKey: KEY, fetch: g.fetch });
  await assert.rejects(
    y.checkoutSessions.create({
      player_ref: "p",
      asset: "USDT_BSC",
      method: "address",
      amount: "0.1",
    }),
    (e) =>
      e instanceof XpayZError &&
      e.code === "below_minimum" &&
      e.status === 422 &&
      e.detail === "At least 1.00" &&
      e.requestId === "req-9" &&
      !e.transient,
  );
  assert.equal(g.calls.length, 1);

  const h = fake([new TypeError("down"), new TypeError("down")]);
  const z = new XpayZ({ apiKey: KEY, fetch: h.fetch, maxRetries: 1 });
  await assert.rejects(
    z.registry.list(),
    (e) => e.code === "network_error" && e.status === 0,
  );
});

test("a redirect is an error, not followed", async () => {
  const f = fake([{ status: 302, body: "" }]);
  await assert.rejects(
    new XpayZ({ apiKey: KEY, fetch: f.fetch }).payments.retrieve("x"),
    (e) => e.code === "http_302",
  );
});

test("paths are encoded; lists page through next_cursor", async () => {
  const f = fake([
    {
      status: 200,
      body: { data: [{ id: "a" }, { id: "b" }], next_cursor: "c2" },
    },
    { status: 200, body: { data: [{ id: "c" }], next_cursor: null } },
  ]);
  const x = new XpayZ({ apiKey: KEY, fetch: f.fetch });
  const ids = [];
  for await (const p of x.payments.all({ player_ref: "p 1" })) ids.push(p.id);
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.equal(new URL(f.calls[0].url).search, "?player_ref=p+1");
  assert.equal(new URL(f.calls[1].url).searchParams.get("cursor"), "c2");
  const g = fake([{ status: 200, body: { id: "../x" } }]);
  await new XpayZ({ apiKey: KEY, fetch: g.fetch }).checkoutSessions.retrieve(
    "../admin",
  );
  assert.ok(g.calls[0].url.endsWith("/v1/checkout/sessions/..%2Fadmin"));
});

test("webhooks: valid, rotated secret, wrong secret, tampered body, replay, malformed", () => {
  const body = JSON.stringify({
    id: "evt_1",
    type: "session.paid",
    state_version: 3,
    data: { id: "cs_1" },
  });
  const now = 1_800_000_000;
  const header = signWebhook("whsec_new", body, now);
  assert.equal(
    verifyWebhook("whsec_new", header, body, { now }).type,
    "session.paid",
  );
  assert.equal(
    verifyWebhook("whsec_new", header, Buffer.from(body), { now }).id,
    "evt_1",
  );
  // During rotation XpayZ sends two v1 values; either secret works.
  const both = header + "," + signWebhook("whsec_old", body, now).split(",")[1];
  assert.equal(verifyWebhook(["whsec_old"], both, body, { now }).id, "evt_1");
  assert.equal(
    verifyWebhook(["whsec_new", "whsec_old"], both, body, { now }).id,
    "evt_1",
  );
  assert.throws(
    () => verifyWebhook("whsec_wrong", header, body, { now }),
    XpayZSignatureError,
  );
  assert.throws(
    () =>
      verifyWebhook("whsec_new", header, body.replace("cs_1", "cs_2"), { now }),
    /does not match/,
  );
  assert.throws(
    () => verifyWebhook("whsec_new", header, body, { now: now + 301 }),
    /replay/,
  );
  assert.ok(verifyWebhook("whsec_new", header, body, { now: now + 300 }));
  assert.throws(
    () => verifyWebhook("whsec_new", undefined, body, { now }),
    /Missing/,
  );
  assert.throws(
    () => verifyWebhook("whsec_new", "v1=abc", body, { now }),
    /Malformed/,
  );
  assert.throws(
    () => verifyWebhook("", header, body, { now }),
    /No webhook secret/,
  );
});

test("CommonJS build works with require()", () => {
  const require = createRequire(import.meta.url);
  const cjs = require("../dist/cjs/index.js");
  assert.equal(typeof cjs.XpayZ, "function");
  assert.equal(typeof cjs.verifyWebhook, "function");
});

test("accepts a signature made by the XpayZ backend itself", async () => {
  const { readFile } = await import("node:fs/promises");
  const v = JSON.parse(
    await readFile(
      new URL("../../fixtures/webhook-vector.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(
    verifyWebhook(v.secret, v.header, v.body, { now: v.time }).data.amount,
    "12.50",
  );
  assert.throws(
    () => verifyWebhook(v.secret, v.header, v.body, { now: v.time + 301 }),
    XpayZSignatureError,
  );
});
