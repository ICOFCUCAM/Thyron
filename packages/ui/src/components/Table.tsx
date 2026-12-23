import type { Page } from '@thyron/web-core';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { Button } from './Button.js';
import { cx } from './util.js';

export type SortDirection = 'ascending' | 'descending';
export interface SortState { key: string; direction: SortDirection }

export interface Column<R> {
  key: string;
  header: ReactNode;
  /** The cell; defaults to the row's property of the same key. */
  cell?: (row: R) => ReactNode;
  sortable?: boolean;
  /** `end` for numbers and amounts; follows the text direction. */
  align?: 'start' | 'end';
  /** The column that names the row (rendered as a row header). */
  rowHeader?: boolean;
  /** The column's name on a card (reflow="cards"); defaults to `header` when it is text. */
  cardLabel?: string;
}

export interface CursorPaginationState {
  hasNext: boolean;
  hasPrevious: boolean;
  onNext: () => void;
  onPrevious: () => void;
  loading?: boolean;
  /** The 1-based number of the page shown. */
  page?: number;
}

/**
 * How a table fits a narrow space (a phone, a narrow column, a zoomed window):
 * - `scroll` (default): the table keeps its columns and scrolls sideways in a
 *   keyboard-scrollable region (WCAG 1.4.10 allows two-dimensional data to scroll).
 * - `cards`: when the table itself is narrower than about 36rem, each row
 *   becomes a card that lists its cells under their column names, and the
 *   sortable column headers stay as buttons above the cards. Wider, it is
 *   an ordinary table. Table semantics are kept (explicit roles), so a
 *   screen reader still announces rows, columns and headers.
 */
export type TableReflow = 'scroll' | 'cards';

const TableReflowContext = createContext<TableReflow>('scroll');

/** Sets the narrow-screen behaviour of every Table inside it (a Table's own `reflow` wins). */
export function TableReflowProvider({ value, children }: { value: TableReflow; children: ReactNode }) {
  return <TableReflowContext.Provider value={value}>{children}</TableReflowContext.Provider>;
}

export interface TableProps<R> {
  /** The table's visible title; it names the table for assistive technology. */
  caption: ReactNode;
  columns: readonly Column<R>[];
  rows: readonly R[];
  rowKey: (row: R) => string;
  sort?: SortState | null;
  onSortChange?: (sort: SortState) => void;
  pagination?: CursorPaginationState;
  /** Shown instead of the body when there are no rows. */
  empty?: ReactNode;
  loading?: boolean;
  /** Narrow-screen behaviour; defaults to the nearest TableReflowProvider, else `scroll`. */
  reflow?: TableReflow;
}

/**
 * A data table with sortable columns (the server sorts: the table only says
 * which column and direction) and cursor pagination (previous and next, as
 * the API pages by cursor and has no page count).
 */
export function Table<R>({ caption, columns, rows, rowKey, sort, onSortChange, pagination, empty, loading, reflow }: TableProps<R>) {
  const { t, fmt } = useI18n();
  const captionId = useId();
  const inherited = useContext(TableReflowContext);
  const cards = (reflow ?? inherited) === 'cards';
  // Cards change the display of table elements, which can drop their implicit roles: state them.
  const role = (r: string) => (cards ? r : undefined);
  return (
    <div className={cx('thy-table-wrap', cards && 'thy-table-wrap--cards')}>
      {/* A keyboard-scrollable region, so a wide table can be read on a narrow screen (WCAG 1.4.10). */}
      <div className="thy-table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table className="thy-table" aria-busy={loading || undefined} role={role('table')} aria-labelledby={cards ? captionId : undefined}>
          <caption id={captionId} className="thy-table__caption">{caption}</caption>
          <thead role={role('rowgroup')}>
            <tr role={role('row')}>
              {columns.map((c) => {
                const active = sort?.key === c.key;
                const ariaSort = c.sortable ? (active ? sort!.direction : 'none') : undefined;
                return (
                  <th key={c.key} scope="col" role={role('columnheader')} aria-sort={ariaSort}
                    className={cx('thy-table__head', c.align === 'end' && 'thy-table__cell--end', c.sortable && onSortChange && 'thy-table__head--sortable')}>
                    {c.sortable && onSortChange ? (
                      <button
                        type="button"
                        className="thy-table__sort"
                        onClick={() => onSortChange({ key: c.key, direction: active && sort!.direction === 'ascending' ? 'descending' : 'ascending' })}
                      >
                        {c.header}
                        <span className={cx('thy-table__sort-icon', active && `thy-table__sort-icon--${sort!.direction}`)} aria-hidden="true" />
                      </button>
                    ) : c.header}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody role={role('rowgroup')}>
            {rows.length === 0 && !loading && empty ? (
              <tr role={role('row')}><td colSpan={columns.length} role={role('cell')} className="thy-table__empty">{empty}</td></tr>
            ) : rows.map((row) => (
              <tr key={rowKey(row)} role={role('row')} className={cx(cards && 'thy-table__row')}>
                {columns.map((c) => {
                  const value = c.cell ? c.cell(row) : String((row as Record<string, unknown>)[c.key] ?? '');
                  // One box for the value, beside (or under) the generated name on a card.
                  const content = cards ? <span className="thy-table__cell-value">{value}</span> : value;
                  const cls = cx('thy-table__cell', c.align === 'end' && 'thy-table__cell--end');
                  // On a card, each cell shows its column's name: generated by the style sheet from data-label, so it is
                  // not part of the cell's text, and hidden from assistive technology (which has the column header).
                  const label = cards ? (c.cardLabel ?? (typeof c.header === 'string' ? c.header : undefined)) || undefined : undefined;
                  return c.rowHeader
                    ? <th key={c.key} scope="row" role={role('rowheader')} className={cls} data-label={label}>{content}</th>
                    : <td key={c.key} role={role('cell')} className={cls} data-label={label}>{content}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pagination && (pagination.hasNext || pagination.hasPrevious) && (
        <nav className="thy-pagination" aria-label={t('ui.pagination.label')}>
          <Button size="small" onClick={pagination.onPrevious} disabled={!pagination.hasPrevious || pagination.loading}>
            <span className="thy-icon--directional" aria-hidden="true">‹</span> {t('ui.pagination.previous')}
          </Button>
          {pagination.page !== undefined && <span className="thy-pagination__page">{t('ui.pagination.page', { page: fmt.number(pagination.page) })}</span>}
          <Button size="small" onClick={pagination.onNext} disabled={!pagination.hasNext || pagination.loading} loading={pagination.loading}>
            {t('ui.pagination.next')} <span className="thy-icon--directional" aria-hidden="true">›</span>
          </Button>
        </nav>
      )}
    </div>
  );
}

export interface CursorPages<I> {
  items: I[];
  loading: boolean;
  error: unknown;
  pagination: CursorPaginationState;
  reload: () => void;
}

/**
 * Pages through a collection by cursor: keeps the cursors of the pages seen
 * so that "previous" works, and starts again when `deps` change (a new sort
 * or filter). `fetchPage` is typically `(cursor) => client.page(path, { query: { cursor, limit } })`.
 */
export function useCursorPagination<I>(fetchPage: (cursor: string | null) => Promise<Page<I>>, deps: readonly unknown[] = []): CursorPages<I> {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [index, setIndex] = useState(0);
  const [page, setPage] = useState<Page<I> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setCursors([null]); setIndex(0); }, deps);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    fetchRef.current(cursors[index] ?? null).then(
      (p) => { if (live) { setPage(p); setLoading(false); } },
      (e: unknown) => { if (live) { setError(e); setLoading(false); } },
    );
    return () => { live = false; };
  }, [cursors, index, nonce]);

  const onNext = useCallback(() => {
    if (!page?.nextCursor) return;
    const nextCursor = page.nextCursor;
    setCursors((c) => [...c.slice(0, index + 1), nextCursor]);
    setIndex((i) => i + 1);
  }, [page, index]);
  const onPrevious = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  return {
    items: page?.items ?? [],
    loading,
    error,
    reload: () => setNonce((n) => n + 1),
    pagination: { hasNext: !!page?.hasMore && !!page.nextCursor, hasPrevious: index > 0, onNext, onPrevious, loading, page: index + 1 },
  };
}
