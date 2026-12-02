// The request and response types of every route, read from the generated `paths`. `request()` is
// typed with them, so a method with a wrong path, parameter or body does not compile.
import type { paths } from "./generated/openapi.js";

export type Method = "get" | "post" | "patch" | "delete";

/** The paths that have this method. */
export type PathFor<M extends Method> = {
  [P in keyof paths]: paths[P] extends { [K in M]: { responses: unknown } } ? P : never;
}[keyof paths];

type Operation<M extends Method, P extends keyof paths> = paths[P] extends { [K in M]: infer O } ? O : never;

type PathParams<O> = O extends { parameters: { path: infer T } } ? { params: T } : { params?: never };
type QueryParams<O> = O extends { parameters: { query?: infer T } } ? { query?: T } : { query?: never };
type Body<O> = O extends { requestBody: { content: { "application/json": infer T } } } ? { body: T } : { body?: never };

/** Options every call takes. */
export interface CallOptions {
  /** Aborting it throws a `PostyardConnectionError` with the signal's reason as its `cause`. */
  signal?: AbortSignal | undefined;
  /** For each attempt of this call, instead of the client's. */
  timeoutMs?: number | undefined;
}

/** Options of the calls that send mail. */
export interface SendOptions extends CallOptions {
  /**
   * 1 to 255 printable ASCII characters, without spaces. Default: a new random key for each call. A
   * key counts for the API key that sent it: with another API key, the repeat is a new send.
   */
  idempotencyKey?: string | undefined;
}

export type RequestOptions<M extends Method, P extends keyof paths> = PathParams<Operation<M, P>> &
  QueryParams<Operation<M, P>> &
  Body<Operation<M, P>> &
  (Operation<M, P> extends { parameters: { header?: { "Idempotency-Key"?: unknown } } } ? SendOptions : CallOptions);

/** The options argument, which may be left out when nothing in it is required. */
export type RequestArgs<M extends Method, P extends keyof paths> =
  Record<never, never> extends RequestOptions<M, P>
    ? [options?: RequestOptions<M, P>]
    : [options: RequestOptions<M, P>];

type JsonContent<R> = R extends { content: { "application/json": infer T } } ? T : never;
type Responses<O> = O extends { responses: infer R } ? R : never;
type SuccessStatus<R> = keyof R & (200 | 201 | 202);

export type ResponseOf<M extends Method, P extends keyof paths> =
  Responses<Operation<M, P>> extends infer R
    ? [SuccessStatus<R>] extends [never]
      ? void
      : { [S in SuccessStatus<R>]: JsonContent<R[S]> }[SuccessStatus<R>]
    : never;

/** The paths that answer with a file instead of JSON. */
export type DownloadPath = {
  [P in PathFor<"get">]: [ResponseOf<"get", P>] extends [never] ? P : never;
}[PathFor<"get">];

/** Query parameters of a `GET`. */
export type Query<P extends keyof paths> = NonNullable<RequestOptions<"get", P>["query"]>;
