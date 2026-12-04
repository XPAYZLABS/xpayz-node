/** An error answer from the XpayZ API, or a network failure (`code` = "network_error", `status` = 0). */
export class XpayZError extends Error {
  readonly code: string;
  readonly status: number;
  /** Plain-language detail, when XpayZ gives one (for example what blocks an action). */
  readonly detail?: string;
  /** Quote this to XpayZ support. */
  readonly requestId?: string;
  constructor(
    code: string,
    status: number,
    detail?: string,
    requestId?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "XpayZError";
    this.code = code;
    this.status = status;
    this.detail = detail;
    this.requestId = requestId;
  }
  /** True when the same request may succeed later (network trouble, rate limit, XpayZ busy). */
  get transient(): boolean {
    return (
      this.status === 0 ||
      this.status === 408 ||
      this.status === 429 ||
      this.status >= 500
    );
  }
}

/** A webhook delivery whose XpayZ-Signature header does not check out. Answer it with HTTP 400 or 401. */
export class XpayZSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XpayZSignatureError";
  }
}
