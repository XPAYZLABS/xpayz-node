// Response shapes. Amounts are decimal strings ("12.50"), never floats. XpayZ may add fields; it never removes them
// without a new API version.

export type Asset =
  | "USDT_TRON"
  | "USDC_TRON"
  | "USDT_BSC"
  | "USDC_BSC"
  | "USDT_SOLANA"
  | "USDC_SOLANA"
  | (string & {});
export type Network = "TRON" | "BSC" | "SOLANA" | (string & {});

export interface CreateSessionParams {
  /** Your customer's ID. One customer keeps one deposit address per network. */
  player_ref: string;
  asset: Asset;
  /** "address": the customer sends to a deposit address. "connected": the customer pays from a connected wallet. */
  method: "address" | "connected";
  /** Exact amount due, e.g. "25.00". Leave out for an open amount (any amount at or above the minimum). */
  amount?: string;
  /** Your order number, returned on the session and in webhooks. */
  order_ref?: string;
}

export interface SessionPayment {
  id: string;
  amount: string;
  status:
    "detected" | "confirmed" | "needs_review" | "orphaned" | (string & {});
  tx_hash: string;
  detected_at: string;
  [field: string]: unknown;
}

export interface CheckoutSession {
  id: string;
  player_ref: string;
  order_ref: string | null;
  asset: Asset;
  network: Network;
  method: "address" | "connected";
  status:
    | "created"
    | "awaiting_payment"
    | "partially_paid"
    | "paid"
    | "expired"
    | "cancelled"
    | (string & {});
  state_version: number;
  expires_at: string;
  address: string | null;
  minimum: string;
  amount: string | null;
  payments: SessionPayment[];
  [field: string]: unknown;
}

/** The answer to creating a session. Read the session afterwards for player_ref, order_ref and payments. */
export interface CreatedCheckoutSession {
  id: string;
  /** Give it to the customer's browser for XpayZ's checkout. Shown only here; keep it out of logs. */
  client_token: string;
  address: string;
  qr_payload: string;
  minimum: string;
  /** null = no limit. */
  maximum: string | null;
  amount: string | null;
  asset: Asset;
  network: Network;
  method: "address" | "connected";
  status: "awaiting_payment" | (string & {});
  expires_at: string;
  mode: "sandbox" | "live";
  [field: string]: unknown;
}

export interface RegistryAsset {
  id: Asset;
  network_id: Network;
  symbol: string;
  decimals: number;
  contract: string | null;
  /** Accepted by you and switched on by XpayZ. */
  enabled: boolean;
  live_enabled: boolean;
  platform_minimum: string | null;
  minimum: string | null;
  /** null = no limit. */
  maximum: string | null;
  min_withdrawal: string | null;
  max_withdrawal: string | null;
  methods: string[];
  [field: string]: unknown;
}

export interface Payment {
  id: string;
  player_ref: string;
  status: string;
  exception: string | null;
  disposition: string | null;
  state_version: number;
  detected_at: string;
  confirmed_at: string | null;
  amount: string;
  asset: Asset;
  network: Network;
  tx_hash: string;
  log_index: number;
  [field: string]: unknown;
}

export interface Page<T> {
  data: T[];
  next_cursor: string | null;
}

export interface CreatePayoutParams {
  asset: Asset;
  destination: string;
  amount: string;
  /** Your own reference. The same merchant_ref is never paid twice. */
  merchant_ref: string;
  customer_ref?: string;
}

export interface WebhookEvent<T = Record<string, unknown>> {
  id: string;
  type:
    | "payment.detected"
    | "payment.exception"
    | "payment.confirmed"
    | "payment.needs_review"
    | "payment.orphaned"
    | "session.paid"
    | "session.expired"
    | "payout.awaiting_signature"
    | "payout.blocked"
    | "payout.confirmed"
    | "payout.failed"
    | "payout.rejected"
    | "payout.cancelled"
    | "refund.awaiting_signature"
    | "refund.rejected"
    | "refund.cancelled"
    | "sweep.awaiting_signature"
    | "sweep.blocked"
    | (string & {});
  created: string;
  mode: "sandbox" | "live";
  /** Higher = newer. Deliveries can arrive out of order: ignore one older than what you already have. */
  state_version: number;
  data: T;
}
