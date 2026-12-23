// Type helpers that turn the generated `paths` of the contract into the
// signatures of the API client. Nothing here exists at run time.
import type { components, paths } from './generated/schema.js';

export type Method = 'get' | 'put' | 'post' | 'patch' | 'delete';
export type Meta = components['schemas']['Meta'];

/** Every path that has an operation for the method. */
export type PathsWith<M extends Method> = {
  [P in keyof paths]: paths[P] extends { [K in M]: object } ? P : never;
}[keyof paths];

export type Operation<P extends keyof paths, M extends Method> = paths[P] extends { [K in M]: infer O } ? O : never;

type Params<O> = O extends { parameters: infer X } ? X : never;
export type PathParams<O> = Params<O> extends { path: infer X } ? X : never;
export type QueryParams<O> = Params<O> extends { query?: infer X } ? Exclude<X, undefined> : never;
export type RequestBody<O> = O extends { requestBody: { content: { 'application/json': infer B } } }
  ? B
  : O extends { requestBody?: { content: { 'application/json': infer B } } }
    ? B | undefined
    // An operation whose body is the bytes of a file (evidence uploads): sent as they are.
    : O extends { requestBody: { content: { 'application/octet-stream': unknown } } }
      ? BinaryBody
      : never;

/** Bytes sent as `application/octet-stream`, unchanged. */
export type BinaryBody = Blob | ArrayBuffer | Uint8Array;

type Responses<O> = O extends { responses: infer R } ? R : never;
type SuccessStatus = 200 | 201 | 202 | 203 | 204;
type JsonContent<R> = R extends { content: { 'application/json': infer B } } ? B : undefined;
export type SuccessBody<O> = JsonContent<Responses<O>[Extract<keyof Responses<O>, SuccessStatus>]>;
/** The `data` of the success envelope. */
export type ResponseData<O> = SuccessBody<O> extends { data: infer D } ? D : undefined;
/** The element type of a collection response. */
export type ItemOf<O> = ResponseData<O> extends readonly (infer I)[] ? I : never;

/** Options every request accepts. */
export interface CommonRequestOptions {
  /**
   * Key for operations that the contract says need `Idempotency-Key`. Give a
   * key that lives as long as the user's intent (for example per form
   * submission) so that a resubmission is recognised by the server; without
   * one the client makes a fresh key per call and reuses it for its retries.
   */
  idempotencyKey?: string;
  /** Workspace for workspace-scoped operations; overrides the client's current workspace. */
  workspaceId?: string | null;
  signal?: AbortSignal;
}

type Empty = Record<never, never>;
export type RequestOptions<O> = CommonRequestOptions &
  ([PathParams<O>] extends [never] ? Empty : { path: PathParams<O> }) &
  ([QueryParams<O>] extends [never] ? Empty : { query?: QueryParams<O> }) &
  ([RequestBody<O>] extends [never] ? Empty : undefined extends RequestBody<O> ? { body?: RequestBody<O> } : { body: RequestBody<O> });

/** Makes the options argument optional when nothing in it is required. */
export type OptionsArg<O> = Empty extends RequestOptions<O> ? [options?: RequestOptions<O>] : [options: RequestOptions<O>];

/** Paths whose GET is a collection paged by cursor. */
export type PaginatedPaths = {
  [P in PathsWith<'get'>]: [QueryParams<Operation<P, 'get'>>] extends [never] ? never : 'cursor' extends keyof QueryParams<Operation<P, 'get'>> ? P : never;
}[PathsWith<'get'>];

export interface ApiResponse<D> {
  data: D;
  /** The envelope's meta; absent for 204 and non-JSON responses. */
  meta: Meta | undefined;
  status: number;
  requestId: string;
}

export interface Page<I> {
  items: I[];
  nextCursor: string | null;
  hasMore: boolean;
  requestId: string;
}
