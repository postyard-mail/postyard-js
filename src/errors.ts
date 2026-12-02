/** The codes the API documents. New ones may appear, so the type stays open. */
export type ErrorCode =
  | "address_taken"
  | "already_sent"
  | "billing_required"
  | "conversation_changed"
  | "domain_claimed"
  | "domain_exists"
  | "domain_has_mailboxes"
  | "domain_not_verified"
  | "draft_changed"
  | "draft_not_in_drafts"
  | "export_expired"
  | "export_failed"
  | "export_in_progress"
  | "export_not_ready"
  | "external_sending_disabled"
  | "forbidden"
  | "idempotency_in_flight"
  | "idempotency_key_reused"
  | "insufficient_scope"
  | "internal"
  | "invalid"
  | "invalid_request"
  | "limit_reached"
  | "mail_state_reset"
  | "mailbox_suspended"
  | "method_not_allowed"
  | "missing_scope"
  | "no_active_organization"
  | "no_recipient_accepted"
  | "not_a_draft"
  | "not_configured"
  | "not_found"
  | "payload_too_large"
  | "rate_limited"
  | "reserved_domain"
  | "schedule_sending"
  | "unauthenticated"
  | "unavailable"
  | "upstream_error"
  /** Not the API's answer: a proxy's error page, a redirect, or a success without JSON. */
  | "unexpected_response"
  | (string & {});

/** Everything this SDK throws on purpose, except a `TypeError` for a wrong argument. */
export class PostyardError extends Error {
  override name = "PostyardError";
}

/** The API answered with an error. */
export class PostyardApiError extends PostyardError {
  override name = "PostyardApiError";
  readonly status: number;
  readonly code: ErrorCode;
  /** Quote it when asking for help. */
  readonly requestId: string | null;
  /** Seconds to wait before trying again, when the API says so. */
  readonly retryAfter: number | null;
  /** Fields some errors add, such as `limit_cents` of `limit_reached`. */
  readonly details: Record<string, unknown>;
  /** The key of a send. Pass it again to repeat that send without sending twice. */
  readonly idempotencyKey: string | undefined;

  constructor(
    message: string,
    fields: {
      status: number;
      code: ErrorCode;
      requestId?: string | null;
      retryAfter?: number | null;
      details?: Record<string, unknown>;
      idempotencyKey?: string | undefined;
    },
  ) {
    super(message);
    this.status = fields.status;
    this.code = fields.code;
    this.requestId = fields.requestId ?? null;
    this.retryAfter = fields.retryAfter ?? null;
    this.details = fields.details ?? {};
    this.idempotencyKey = fields.idempotencyKey;
  }
}

/**
 * No usable answer: the network failed, the request timed out, or its `signal` aborted it. A send may
 * have happened.
 */
export class PostyardConnectionError extends PostyardError {
  override name = "PostyardConnectionError";
  /** The key of a send. Pass it again to repeat that send without sending twice. */
  readonly idempotencyKey: string | undefined;

  constructor(message: string, options: { cause?: unknown; idempotencyKey?: string | undefined } = {}) {
    super(message, { cause: options.cause });
    this.idempotencyKey = options.idempotencyKey;
  }
}

/** The webhook is not from Postyard, was changed, or is too old. Answer 400 and ignore it. */
export class WebhookVerificationError extends PostyardError {
  override name = "WebhookVerificationError";
}

/** The error of a response that is not 2xx. `text` is its body. */
export function errorFromResponse(res: Response, text: string, idempotencyKey?: string): PostyardApiError {
  const common = {
    status: res.status,
    retryAfter: parseRetryAfter(res.headers.get("retry-after")),
    idempotencyKey,
  };
  const requestIdHeader = res.headers.get("x-request-id");
  // Status 0 is how browsers show a redirect that is not followed.
  const redirect = res.status < 400;
  const envelope = redirect ? null : parseEnvelope(text);
  if (!envelope) {
    const why = redirect ? ", and redirects are not followed" : "";
    return new PostyardApiError(`unexpected response: HTTP ${res.status}${why}`, {
      ...common,
      code: "unexpected_response",
      requestId: requestIdHeader,
    });
  }
  const { code, message, request_id, ...details } = envelope;
  return new PostyardApiError(message, { ...common, code, requestId: request_id || requestIdHeader, details });
}

function parseEnvelope(text: string) {
  try {
    const error = (JSON.parse(text) as { error?: Record<string, unknown> }).error;
    if (typeof error?.code === "string" && typeof error.message === "string") {
      const request_id = typeof error.request_id === "string" ? error.request_id : null;
      return { ...error, code: error.code, message: error.message, request_id };
    }
  } catch {
    // Not JSON.
  }
  return null;
}

function parseRetryAfter(header: string | null): number | null {
  return header !== null && /^\d+$/.test(header) ? Number(header) : null;
}
