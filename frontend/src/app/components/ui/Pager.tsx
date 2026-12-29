'use client';

import { useEffect, useRef, useState } from 'react';

// One pager for every list. Two ways to use it:
//   usePaged(items)  - the whole list is already in the browser; this slices it into pages.
//   <Pager ... />    - shows "Showing 1–20 of 134", Previous / Next and the page size. It also works for lists the server
//                      pages (give it page, pages, total and the setters).
export const PAGE_SIZES = [10, 20, 50, 100];

export function usePaged<T>(items: T[], initialSize = 20, resetKey = '', initialPage = 1) {
  const [page, setPage] = useState(initialPage);
  const [pageSize, setPageSize] = useState(initialSize);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  // A new search or filter starts again from the first page.
  const lastResetKey = useRef(resetKey);
  useEffect(() => {
    if (lastResetKey.current === resetKey) return;
    lastResetKey.current = resetKey;
    setPage(1);
  }, [resetKey]);
  // A filter or a deletion can leave us past the last page; step back instead of showing an empty list.
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);
  const current = Math.min(page, pages);
  const visible = items.slice((current - 1) * pageSize, current * pageSize);
  return { visible, pager: { page: current, pages, total: items.length, pageSize, onPage: setPage, onPageSize: (size: number) => { setPageSize(size); setPage(1); } } };
}

type PagerProps = { page: number; pages: number; total: number; pageSize: number; onPage: (page: number) => void; onPageSize?: (size: number) => void; label?: string };

export default function Pager({ page, pages, total, pageSize, onPage, onPageSize, label = 'items' }: PagerProps) {
  // Nothing to page through: stay out of the way.
  if (total <= Math.min(...PAGE_SIZES) && pages <= 1) return null;
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav aria-label="Pagination" className="ui-pager flex flex-wrap items-center justify-between gap-3 py-3 text-sm text-gray-600">
      <span aria-live="polite">Showing {from}–{to} of {total} {label}</span>
      <div className="flex flex-wrap items-center gap-3">
        {onPageSize && (
          <label className="flex items-center gap-2">Per page
            <select aria-label="Items per page" className="ui-control" style={{ width: '5rem' }} value={pageSize} onChange={event => onPageSize(Number(event.target.value))}>
              {PAGE_SIZES.map(size => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>)}
        <span>Page {page} of {pages}</span>
        <button type="button" className="ui-button ui-button-secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <button type="button" className="ui-button ui-button-secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
      </div>
    </nav>
  );
}
