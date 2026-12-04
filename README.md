# XpayZ for Node.js

Server-side client for the XpayZ API: checkout sessions, deposit addresses, payments, payouts and webhook signature
checks. No dependencies. Node.js 18 or later. ESM and CommonJS. TypeScript types included.

## Installation

Run one command in your Node.js or TypeScript project.

| Package manager | Command |
| --- | --- |
| npm | `npm install @xpayz/node` |
| Yarn | `yarn add @xpayz/node` |
| pnpm | `pnpm add @xpayz/node` |

## Start

```js
import { XpayZ } from "@xpayz/node";

const xpayz = new XpayZ({ apiKey: process.env.XPAYZ_API_KEY });

const session = await xpayz.checkoutSessions.create(
  { player_ref: "customer-42", asset: "USDT_TRON", method: "address", amount: "25.00", order_ref: "order-1001" },
  { idempotencyKey: "order-1001" }, // same key = same session, even if you retry after a timeout
);
// Send session.id and session.client_token to the customer's browser for XpayZ's checkout. Never the API key.
```

The API key stays on your server. Create one in the console under Developers → API keys.

## What it covers

| Call | API |
| --- | --- |
| `checkoutSessions.create / retrieve / cancel` | `/v1/checkout/sessions` |
| `addresses.create` (permanent address per customer and network) | `POST /v1/addresses` |
| `registry.list` (coins, networks, your limits) | `GET /v1/registry` |
| `payments.retrieve / list / all` | `/v1/payments` |
| `paymentExceptions.list` | `GET /v1/payment-exceptions` |
| `serviceCredit.retrieve` | `GET /v1/service-credit` |
| `webhookEndpoints.create / rotateSecret` | `/v1/webhook-endpoints` |
| `controls.emergencyStop` | `POST /v1/controls/emergency-stop` |
| `payouts.create / retrieve`, `payoutBatches.create` | `/v1/payouts`, `/v1/payout-batches` |

Amounts are decimal strings (`"25.00"`), never floating-point numbers.

## Webhooks

Check the signature on the raw body before you trust anything in it:

```js
import express from "express";
import { verifyWebhook, XpayZSignatureError } from "@xpayz/node";

app.post("/xpayz/webhook", express.raw({ type: "application/json" }), (req, res) => {
  let event;
  try {
    event = verifyWebhook(process.env.XPAYZ_WEBHOOK_SECRET, req.get("XpayZ-Signature"), req.body);
  } catch (e) {
    if (e instanceof XpayZSignatureError) return res.status(400).end();
    throw e;
  }
  // Deliveries can repeat or arrive out of order: use event.id to skip repeats and
  // event.state_version to ignore older news. For money, read the session or payment back from the API.
  res.status(200).end();
});
```

- Deliveries older than 5 minutes are refused (replay protection).
- While you rotate the secret, pass both: `verifyWebhook([newSecret, oldSecret], …)`.

## Errors and retries

Failures throw `XpayZError` with `code` (for example `below_minimum`), `status`, `detail` and `requestId`.
Network trouble, 429 and 5xx answers are retried twice with the same idempotency key, so a retry never acts twice.
Redirects are never followed, so the key cannot be sent to another address. Plain `http://` is refused except on
`localhost`.

## Tests

    npm test                                                       # offline checks
    XPAYZ_BASE=http://127.0.0.1:3291 XPAYZ_KEY=xpz_test_… npm test  # also against a running XpayZ test backend

The live checks refuse `xpz_live_` keys.
