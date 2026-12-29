import type { FilterState } from '@/app/components/FilterBar';

// Where a finance user was in the claims list, so coming back from a claim returns to the same page, filters and row.
// Kept per browser tab, only for the person who saved it, and forgotten on sign-out.
export interface FinanceListView {
  filters?: FilterState;
  page?: number;
  pageSize?: number;
  /** The claim last opened, edited, approved or paid from the list. */
  claimId?: string;
}

const KEY = 'ydesk.financeClaims';

export function loadFinanceListView(userId?: string): FinanceListView {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    return userId && saved?.userId === userId ? saved.view : {};
  } catch { return {}; } // storage blocked or unreadable: start from the top
}

export function saveFinanceListView(userId: string | undefined, change: FinanceListView) {
  if (!userId) return;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ userId, view: { ...loadFinanceListView(userId), ...change } }));
  } catch { /* storage blocked: the list still works, it just starts from the top */ }
}

export function clearFinanceListView() {
  try { sessionStorage.removeItem(KEY); } catch { /* nothing saved */ }
}
