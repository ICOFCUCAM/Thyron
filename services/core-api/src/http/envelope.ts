import type { Request } from 'express';

export interface Meta { request_id: string; next_cursor: string | null; has_more: boolean }
export interface Envelope<T> { data: T; meta: Meta }

export function envelope<T>(req: Request, data: T, page?: { nextCursor: string | null }): Envelope<T> {
  return {
    data,
    meta: { request_id: req.requestId ?? '', next_cursor: page?.nextCursor ?? null, has_more: Boolean(page?.nextCursor) },
  };
}
