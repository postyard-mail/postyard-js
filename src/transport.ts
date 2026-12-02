import { errorFromResponse, PostyardApiError, PostyardConnectionError } from "./errors.js";
import { VERSION } from "./version.js";

export interface PostyardOptions {
  /** An API key, `py_live_...`. */
  apiKey: string;
  /** Default `https://api.postyard.dev`. */
  baseUrl?: string | undefined;
  /** Replaces the global `fetch`. */
  fetch?: typeof globalThis.fetch | undefined;
  /** Retries after a 429 or 503 that is safe to repeat. Default 2. */
  maxRetries?: number | undefined;
  /** For each attempt, until the whole answer is read. Default 60 000; `Infinity` for none. */
  timeoutMs?: number | undefined;
}

export interface HttpRequest {
  method: string;
  /** A path template, such as `/v1/drafts/{id}`. */
  path: string;
  params?: Record<string, string> | undefined;
  query?: Record<string, unknown> | undefined;
  /** Sent as JSON, unless it is `FormData`. */
  body?: unknown;
  idempotencyKey?: string | undefined;
  signal?: AbortSignal | undefined;
  /** Instead of the client's. */
  timeoutMs?: number | undefined;
}

/** A longer `Retry-After` is thrown to the caller instead of waited for. */
const MAX_RETRY_WAIT_SECONDS = 60;

/** The longest `setTimeout` takes: past it, it fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export class Transport {
  // Private fields, so that logging a client never prints the key.
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #maxRetries: number;
  readonly #timeoutMs: number;

  constructor(options: PostyardOptions) {
    const apiKey = options.apiKey?.trim();
    if (!apiKey) throw new TypeError("apiKey is required");
    // Checked here because fetch would put a key it cannot send in its error message.
    if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new TypeError("apiKey contains characters that cannot be sent");
    this.#apiKey = apiKey;
    this.#baseUrl = (options.baseUrl ?? "https://api.postyard.dev").replace(/\/+$/, "");
    this.#fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
    this.#maxRetries = options.maxRetries ?? 2;
    this.#timeoutMs = options.timeoutMs ?? 60_000;
  }

  /** Sends the request and reads a 2xx answer with `read`, retrying where that is safe. */
  async send<T>(request: HttpRequest, read: (res: Response) => Promise<T>): Promise<T> {
    const { idempotencyKey } = request;
    if (idempotencyKey !== undefined && !/^[\x21-\x7e]{1,255}$/.test(idempotencyKey)) {
      throw new TypeError("idempotencyKey must be 1 to 255 printable ASCII characters, without spaces");
    }
    for (let retries = 0; ; retries++) {
      try {
        return await this.#attempt(request, read);
      } catch (error) {
        const wait = retries < this.#maxRetries ? retryWaitSeconds(error, request, retries) : null;
        if (wait === null) throw error;
        await sleep(wait * 1000, request.signal).catch((cause: unknown) => {
          throw connectionError(request, "was aborted", cause);
        });
      }
    }
  }

  async #attempt<T>(request: HttpRequest, read: (res: Response) => Promise<T>): Promise<T> {
    const { body, idempotencyKey, signal } = request;
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Bearer ${this.#apiKey}`,
      "user-agent": `postyard-js/${VERSION}`,
    };
    if (idempotencyKey !== undefined) headers["idempotency-key"] = idempotencyKey;
    // A redirect is never followed: it would send the request, and with it the mail, somewhere else.
    const init: RequestInit = { method: request.method.toUpperCase(), headers, redirect: "manual" };
    if (body instanceof FormData) {
      init.body = body;
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const url = this.#baseUrl + buildPath(request.path, request.params) + buildQuery(request.query);
    const timeoutMs = request.timeoutMs ?? this.#timeoutMs;
    if (!(timeoutMs > 0)) throw new TypeError("timeoutMs must be more than 0");
    const timeout = new AbortController();
    init.signal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;

    const fetch = this.#fetch;
    const onTimeout = () => timeout.abort(new DOMException("The operation timed out", "TimeoutError"));
    const timer = timeoutMs <= MAX_TIMER_MS ? setTimeout(onTimeout, timeoutMs) : undefined;
    try {
      const res = await fetch(url, init);
      if (res.ok) return await read(res);
      throw errorFromResponse(res, await res.text(), idempotencyKey);
    } catch (cause) {
      if (cause instanceof PostyardApiError) throw cause;
      const timedOut = timeout.signal.aborted ? `timed out after ${timeoutMs} ms` : "failed";
      throw connectionError(request, signal?.aborted ? "was aborted" : timedOut, cause);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Also when the caller aborts: without the key, an aborted send could not be repeated safely. */
function connectionError(request: HttpRequest, what: string, cause: unknown): PostyardConnectionError {
  const message = `${request.method.toUpperCase()} ${request.path} ${what}`;
  return new PostyardConnectionError(message, { cause, idempotencyKey: request.idempotencyKey });
}

/** Seconds to wait before repeating the request, or `null` when it must not be repeated. */
function retryWaitSeconds(error: unknown, request: HttpRequest, retries: number): number | null {
  if (!(error instanceof PostyardApiError)) return null;
  // A 429 is refused before anything happens. A 503 may have taken effect, so it is repeated only
  // for reads and for sends, whose key makes the repeat return the first result. `limit_reached`
  // and `not_configured` do not go away by waiting.
  const repeatable = request.method === "get" || request.idempotencyKey !== undefined;
  const retryable =
    (error.status === 429 && error.code !== "limit_reached") ||
    (error.status === 503 && error.code !== "not_configured" && repeatable);
  if (!retryable) return null;
  const wait = error.retryAfter ?? 0.5 * 2 ** retries * (1 + Math.random());
  return wait <= MAX_RETRY_WAIT_SECONDS ? wait : null;
}

function buildPath(template: string, params: Record<string, string> = {}): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name];
    // URL parsing would resolve dot segments and turn the request into a different one.
    if (!value || value === "." || value === "..") throw new TypeError(`${name} is not a valid path value`);
    return encodeURIComponent(value);
  });
}

function buildQuery(query: Record<string, unknown> = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) search.set(key, String(value));
  }
  return search.size > 0 ? `?${search}` : "";
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
