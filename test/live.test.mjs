// Against a running XpayZ backend (sandbox or a local test backend). Skipped unless both are set:
//   XPAYZ_BASE=http://127.0.0.1:3291 XPAYZ_KEY=xpz_test_… node --test test/live.test.mjs
// Creates sessions, an address and a webhook endpoint on that merchant. Never use a live key.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { XpayZ, XpayZError } from "../dist/esm/index.js";

const base = process.env.XPAYZ_BASE,
  key = process.env.XPAYZ_KEY;
const skip =
  !base || !key
    ? "set XPAYZ_BASE and XPAYZ_KEY"
    : key.startsWith("xpz_live_")
      ? "refusing a live key"
      : false;

test("SDK against a real XpayZ backend", { skip }, async () => {
  const x = new XpayZ({ apiKey: key, baseUrl: base });
  const reg = await x.registry.list();
  const coin = reg.data.find((a) => a.enabled);
  assert.ok(coin, "the merchant accepts at least one coin");

  const player = "sdk-" + randomUUID().slice(0, 8);
  const idem = randomUUID();
  const params = {
    player_ref: player,
    asset: coin.id,
    method: "address",
    amount: "25.00",
    order_ref: "sdk-order-1",
  };
  const s = await x.checkoutSessions.create(params, { idempotencyKey: idem });
  assert.equal(s.status, "awaiting_payment");
  assert.ok(s.client_token && s.address);
  // Same idempotency key = same session, even when retried.
  assert.equal(
    (await x.checkoutSessions.create(params, { idempotencyKey: idem })).id,
    s.id,
  );
  // Same key with different details is refused.
  await assert.rejects(
    x.checkoutSessions.create(
      { ...params, amount: "26.00" },
      { idempotencyKey: idem },
    ),
    XpayZError,
  );

  const read = await x.checkoutSessions.retrieve(s.id);
  assert.equal(read.id, s.id);
  assert.equal(read.order_ref, "sdk-order-1");
  assert.equal(read.player_ref, player);
  assert.equal(
    read.client_token,
    undefined,
    "the client token is only shown once",
  );
  assert.equal((await x.checkoutSessions.cancel(s.id)).status, "cancelled");

  const a1 = await x.addresses.create({ player_ref: player, asset: coin.id });
  const a2 = await x.addresses.create({ player_ref: player, asset: coin.id });
  assert.equal(
    a1.address,
    a2.address,
    "one permanent address per customer and network",
  );
  assert.equal(a1.address, s.address);

  const page = await x.payments.list({ player_ref: player });
  assert.deepEqual(page.data, []);
  assert.ok(Array.isArray((await x.serviceCredit.retrieve()).data));
  assert.ok(Array.isArray((await x.paymentExceptions.list()).data));

  await assert.rejects(
    x.checkoutSessions.retrieve(randomUUID()),
    (e) => e instanceof XpayZError && e.status === 404,
  );
  await assert.rejects(
    x.checkoutSessions.create({ ...params, asset: "NOPE_COIN" }),
    (e) => e instanceof XpayZError && e.status >= 400 && e.status < 500,
  );

  const hook = await x.webhookEndpoints.create({
    url: "https://example.com/xpayz-sdk-test",
    events: ["session.paid"],
  });
  assert.ok(hook.id && hook.secret);
  const rotated = await x.webhookEndpoints.rotateSecret(hook.id);
  assert.notEqual(rotated.secret, hook.secret);

  const wrong = new XpayZ({
    apiKey: key.slice(0, -1) + (key.endsWith("A") ? "B" : "A"),
    baseUrl: base,
  });
  await assert.rejects(
    wrong.registry.list(),
    (e) => e.code === "unauthorized" && e.status === 401,
  );
});
