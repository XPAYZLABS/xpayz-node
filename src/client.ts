import { randomUUID } from "node:crypto";
import { XpayZError } from "./errors.js";
import type {
  CheckoutSession,
  CreatedCheckoutSession,
  CreatePayoutParams,
  CreateSessionParams,
  Page,
  Payment,
  RegistryAsset,
} from "./types.js";

export const VERSION = "0.1.1";

export interface XpayZOptions {
  /** Secret API key from the console (Developers → API keys): `xpz_test_…` (sandbox) or `xpz_live_…`. Server side only. */
  apiKey: string;
  /** XpayZ API address. Default: the sandbox, https://www.xpayz.com */
  baseUrl?: string;
  /** Milliseconds per attempt. Default 15000. */
  timeout?: number;
  /** Extra attempts after network trouble, 429 or 5xx. Default 2. Writes reuse their idempotency key, so a retry never acts twice. */
  maxRetries?: number;
  /** Replace fetch (tests, proxies). */
  fetch?: typeof fetch;
}

export interface WriteOptions {
  /** Same key = same result: XpayZ does the action once and repeats the first answer. A random key is used if you leave it out. */
  idempotencyKey?: string;
}

const KEY = /^xpz_(test|live)_[a-f\d]{16}\.[A-Za-z\d_-]{43}$/;
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const path = (s: string) => encodeURIComponent(s);

export class XpayZ {
  readonly checkoutSessions: {
    create(
      params: CreateSessionParams,
      options?: WriteOptions,
    ): Promise<CreatedCheckoutSession>;
    retrieve(id: string): Promise<CheckoutSession>;
    cancel(id: string, options?: WriteOptions): Promise<CheckoutSession>;
  };
  readonly addresses: {
    /** The customer's permanent deposit address on the asset's network (the same one every time). */
    create(
      params: { player_ref: string; asset: string },
      options?: WriteOptions,
    ): Promise<{ id: string; address: string; [k: string]: unknown }>;
  };
  readonly registry: {
    /** Coins and networks, with your limits. `enabled` = you accept it and XpayZ has it switched on. */
    list(): Promise<{ mode: string; data: RegistryAsset[] }>;
  };
  readonly payments: {
    retrieve(id: string): Promise<Payment>;
    /** Newest first, 50 per page. Pass `next_cursor` back as `cursor` for the next page. */
    list(params?: {
      player_ref?: string;
      cursor?: string;
    }): Promise<Page<Payment>>;
    /** Every payment, page by page: `for await (const p of xpayz.payments.all()) …` */
    all(params?: { player_ref?: string }): AsyncGenerator<Payment>;
  };
  readonly paymentExceptions: {
    /** Transfers XpayZ saw but could not match to a payment (wrong coin, unknown address, …). */
    list(params?: { cursor?: string }): Promise<Page<Record<string, unknown>>>;
  };
  readonly serviceCredit: {
    retrieve(): Promise<{
      data: {
        asset: string;
        balance: string;
        reserved: string;
        available: string;
        low_credit: boolean;
      }[];
    }>;
  };
  readonly webhookEndpoints: {
    /** Returns the signing secret once. Store it; XpayZ cannot show it again. */
    create(
      params: { url: string; events: string[] },
      options?: WriteOptions,
    ): Promise<{ id: string; secret: string }>;
    /** New secret now; the old one keeps signing too for 24 hours. */
    rotateSecret(
      id: string,
      options?: WriteOptions,
    ): Promise<{ id: string; secret: string }>;
  };
  readonly controls: {
    /** Stops new payments and outgoing transfers at once. Only the Owner (in the console) turns it off. */
    emergencyStop(options?: WriteOptions): Promise<{ emergency_stop: true }>;
  };
  readonly payouts: {
    /** Prepares a withdrawal. It follows your approval rules in the console; XpayZ never holds your keys. */
    create(
      params: CreatePayoutParams,
      options?: WriteOptions,
    ): Promise<Record<string, unknown>>;
    retrieve(id: string): Promise<Record<string, unknown>>;
  };
  readonly payoutBatches: {
    /** Up to 1000 rows. `preview: true` checks the rows and creates nothing. */
    create(
      params: { rows: CreatePayoutParams[]; preview?: boolean },
      options?: WriteOptions,
    ): Promise<Record<string, unknown>>;
  };

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly maxRetries: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: XpayZOptions) {
    if (
      !options ||
      typeof options.apiKey !== "string" ||
      !KEY.test(options.apiKey)
    )
      throw new TypeError(
        "XpayZ: apiKey must be a secret API key (xpz_test_… or xpz_live_…).",
      );
    const base = new URL(
      options.baseUrl ?? "https://www.xpayz.com",
    );
    // The key travels only over HTTPS (plain HTTP is allowed on this computer, for local testing).
    if (
      !(
        base.protocol === "https:" ||
        (base.protocol === "http:" && LOCAL.has(base.hostname))
      ) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    )
      throw new TypeError("XpayZ: baseUrl must be an https:// address.");
    this.apiKey = options.apiKey;
    this.baseUrl = base.origin + base.pathname.replace(/\/+$/, "");
    this.timeout = options.timeout ?? 15_000;
    this.maxRetries = Math.max(0, Math.min(options.maxRetries ?? 2, 5));
    this.fetchFn = options.fetch ?? globalThis.fetch;
    if (typeof this.fetchFn !== "function")
      throw new TypeError(
        "XpayZ: fetch is not available; use Node.js 18 or later.",
      );

    const get = <T>(p: string) => this.request<T>("GET", p);
    const post = <T>(p: string, body: unknown, o?: WriteOptions) =>
      this.request<T>("POST", p, body, o?.idempotencyKey ?? randomUUID());
    const query = (q: Record<string, string | undefined>) => {
      const s = new URLSearchParams(
        Object.entries(q).filter(
          (e): e is [string, string] => typeof e[1] === "string",
        ),
      ).toString();
      return s ? `?${s}` : "";
    };

    this.checkoutSessions = {
      create: (params, o) => post("/v1/checkout/sessions", params, o),
      retrieve: (id) => get(`/v1/checkout/sessions/${path(id)}`),
      cancel: (id, o) =>
        post(`/v1/checkout/sessions/${path(id)}/cancel`, {}, o),
    };
    this.addresses = {
      create: (params, o) => post("/v1/addresses", params, o),
    };
    this.registry = { list: () => get("/v1/registry") };
    this.payments = {
      retrieve: (id) => get(`/v1/payments/${path(id)}`),
      list: (params = {}) => get(`/v1/payments${query(params)}`),
      all: async function* (this: XpayZ, params: { player_ref?: string } = {}) {
        let cursor: string | undefined;
        do {
          const page: Page<Payment> = await this.payments.list({
            ...params,
            cursor,
          });
          yield* page.data;
          cursor = page.next_cursor ?? undefined;
        } while (cursor);
      }.bind(this),
    };
    this.paymentExceptions = {
      list: (params = {}) => get(`/v1/payment-exceptions${query(params)}`),
    };
    this.serviceCredit = { retrieve: () => get("/v1/service-credit") };
    this.webhookEndpoints = {
      create: (params, o) => post("/v1/webhook-endpoints", params, o),
      rotateSecret: (id, o) =>
        post(`/v1/webhook-endpoints/${path(id)}/rotate-secret`, {}, o),
    };
    this.controls = {
      emergencyStop: (o) => post("/v1/controls/emergency-stop", {}, o),
    };
    this.payouts = {
      create: (params, o) => post("/v1/payouts", params, o),
      retrieve: (id) => get(`/v1/payouts/${path(id)}`),
    };
    this.payoutBatches = {
      create: (params, o) => post("/v1/payout-batches", params, o),
    };
  }

  /** Sandbox or live, from the key. */
  get mode(): "sandbox" | "live" {
    return this.apiKey.startsWith("xpz_live_") ? "live" : "sandbox";
  }

  private async request<T>(
    method: "GET" | "POST",
    p: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: "application/json",
      "User-Agent": `xpayz-node/${VERSION}`,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    for (let attempt = 0; ; attempt++) {
      let error: XpayZError;
      try {
        const res = await this.fetchFn(this.baseUrl + p, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          // Never follow a redirect: the key must not go to another address.
          redirect: "manual",
          signal: AbortSignal.timeout(this.timeout),
        });
        const text = await res.text();
        let data: any = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          /* not JSON */
        }
        if (res.status >= 200 && res.status < 300) {
          if (data === null || typeof data !== "object")
            throw new XpayZError("invalid_response", res.status);
          return data as T;
        }
        error = new XpayZError(
          typeof data?.code === "string" ? data.code : `http_${res.status}`,
          res.status,
          typeof data?.detail === "string" ? data.detail : undefined,
          typeof data?.request_id === "string" ? data.request_id : undefined,
        );
      } catch (e) {
        if (e instanceof XpayZError) throw e;
        error = new XpayZError(
          "network_error",
          0,
          e instanceof Error ? e.message : String(e),
        );
      }
      if (!error.transient || attempt >= this.maxRetries) throw error;
      await sleep(Math.min(250 * 2 ** attempt, 2000) + Math.random() * 100);
    }
  }
}
