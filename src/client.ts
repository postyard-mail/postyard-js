import { PostyardApiError } from "./errors.js";
import type { CallOptions, DownloadPath, Method, PathFor, RequestArgs, RequestOptions, ResponseOf } from "./operations.js";
import { Conversations, Domains, Drafts, Mailboxes, Me, Messages, Sends, Usage, Webhooks } from "./resources.js";
import { type HttpRequest, type PostyardOptions, Transport } from "./transport.js";

/** A Postyard API client. Keep the API key on a server: never in a browser or a mobile app. */
export class Postyard {
  readonly me: Me;
  readonly usage: Usage;
  readonly domains: Domains;
  readonly mailboxes: Mailboxes;
  readonly conversations: Conversations;
  readonly messages: Messages;
  readonly drafts: Drafts;
  readonly sends: Sends;
  readonly webhooks: Webhooks;

  readonly #transport: Transport;

  constructor(options: PostyardOptions) {
    this.#transport = new Transport(options);
    this.me = new Me(this);
    this.usage = new Usage(this);
    this.domains = new Domains(this);
    this.mailboxes = new Mailboxes(this);
    this.conversations = new Conversations(this);
    this.messages = new Messages(this);
    this.drafts = new Drafts(this);
    this.sends = new Sends(this);
    this.webhooks = new Webhooks(this);
  }

  /** Calls any JSON route of the API, typed from its OpenAPI document. */
  async request<M extends Method, P extends PathFor<M>>(
    method: M,
    path: P,
    ...[options]: RequestArgs<M, P>
  ): Promise<ResponseOf<M, P>> {
    const request = { method, path, ...options } as HttpRequest;
    return this.#transport.send(request, (res) => readJson(res, request)) as Promise<ResponseOf<M, P>>;
  }

  /** Downloads a file route of the API into memory, all of it within `timeoutMs`. */
  async download<P extends DownloadPath>(
    path: P,
    options: RequestOptions<"get", P> & CallOptions,
  ): Promise<Blob> {
    return this.#transport.send({ method: "get", path, ...options } as HttpRequest, (res) => res.blob());
  }

  /**
   * Downloads a file route of the API as a stream, for files as large as exports. `timeoutMs` ends
   * when the stream starts; from then on only `signal` stops it, and errors are the stream's own.
   */
  async downloadStream<P extends DownloadPath>(
    path: P,
    options: RequestOptions<"get", P> & CallOptions,
  ): Promise<ReadableStream<Uint8Array> & AsyncIterable<Uint8Array>> {
    const request = { method: "get", path, ...options } as HttpRequest;
    const body = await this.#transport.send(request, async (res) => res.body ?? new Blob().stream());
    // Servers can all iterate it; TypeScript's DOM types do not say so.
    return body as ReadableStream<Uint8Array> & AsyncIterable<Uint8Array>;
  }

  /** Posts a file to an upload route of the API. */
  async upload<T>(path: string, params: Record<string, string>, form: FormData, options: CallOptions = {}): Promise<T> {
    const { signal, timeoutMs } = options;
    const request: HttpRequest = { method: "post", path, params, body: form, signal, timeoutMs };
    return this.#transport.send(request, (res) => readJson(res, request)) as Promise<T>;
  }
}

async function readJson(res: Response, request: HttpRequest): Promise<unknown> {
  const text = await res.text();
  if (res.status === 204) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new PostyardApiError(`unexpected response: HTTP ${res.status} without JSON`, {
      status: res.status,
      code: "unexpected_response",
      requestId: res.headers.get("x-request-id"),
      idempotencyKey: request.idempotencyKey,
    });
  }
}
