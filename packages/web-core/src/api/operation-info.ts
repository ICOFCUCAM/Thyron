/** What the client needs to know about an operation at run time. */
export interface OperationInfo {
  operationId: string;
  method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE';
  /** Path template relative to the API base URL, e.g. `/content/{contentId}`. */
  path: string;
  /** Whether the contract requires an `Idempotency-Key` header. */
  idempotencyKey: 'required' | 'optional' | 'none';
  /** The operation reads `X-Workspace-Id`. */
  workspaceScoped: boolean;
  /** The operation is a collection paged by cursor. */
  paginated: boolean;
  /** Only THYRON staff tokens are accepted (global control plane). */
  staff: boolean;
}
