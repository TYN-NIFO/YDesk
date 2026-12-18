// Groups and colours for the project and activity lists.
// The category comes from the start of the name (C-P-Design -> CP, TYN-HR -> TYN, Yz-App -> Yzone), so there is
// nothing to set up. To add a category or change a rule, edit CATEGORIES below: the first rule that matches wins.

export type ListCategory = { key: string; label: string; match?: RegExp; bg: string; fg: string; solid: string };

export const CATEGORIES: ListCategory[] = [
  { key: 'cp', label: 'CP', match: /^c-p-/i, bg: '#E0E7FF', fg: '#3730A3', solid: '#6366F1' },
  { key: 'tyn', label: 'TYN', match: /^tyn(?![a-z])/i, bg: '#DBEAFE', fg: '#1E40AF', solid: '#2563EB' },
  { key: 'sales', label: 'Sales', match: /^(sales|prospect)(?![a-z])/i, bg: '#FFEDD5', fg: '#9A3412', solid: '#F97316' },
  { key: 'yzone', label: 'Yzone', match: /^yz/i, bg: '#D1FAE5', fg: '#065F46', solid: '#10B981' },
  { key: 'nifo', label: 'Nifo', match: /^nifo/i, bg: '#CCFBF1', fg: '#115E59', solid: '#14B8A6' },
  { key: 'mia', label: 'MIA', match: /^mia(?![a-z])/i, bg: '#F3E3CF', fg: '#7C4A1E', solid: '#B8763A' },
  { key: 'gpl', label: 'GPL', match: /^gpl(?![a-z])/i, bg: '#EDE9FE', fg: '#5B21B6', solid: '#8B5CF6' },
  { key: 'ltv', label: 'LTV', match: /^ltv(?![a-z])/i, bg: '#FEF3C7', fg: '#92400E', solid: '#F59E0B' },
  { key: 'tvs', label: 'TVS', match: /^tvs/i, bg: '#CFFAFE', fg: '#155E75', solid: '#06B6D4' },
  { key: 'kissflow', label: 'Kissflow', match: /kissflow/i, bg: '#FCE7F3', fg: '#9D174D', solid: '#EC4899' },
  { key: 'corestack', label: 'Corestack', match: /corestack/i, bg: '#ECFCCB', fg: '#3F6212', solid: '#84CC16' },
  { key: 'duroflex', label: 'Duroflex', match: /^duroflex/i, bg: '#E0F2FE', fg: '#075985', solid: '#0EA5E9' },
  { key: 'godrej', label: 'Godrej', match: /^godrej/i, bg: '#FEE2E2', fg: '#991B1B', solid: '#EF4444' },
  { key: 'other', label: 'Other', bg: '#F1F5F9', fg: '#475569', solid: '#94A3B8' },
];

const OTHER = CATEGORIES[CATEGORIES.length - 1];

export const categoryOf = (item?: { name?: string | null } | null): ListCategory => {
  const name = (item?.name || '').trim();
  return CATEGORIES.find(category => category.match?.test(name)) || OTHER;
};

// Groups items by category, in the order of CATEGORIES (Other last), each group sorted by name.
export function groupByCategory<T extends { name?: string | null }>(items: T[]): { category: ListCategory; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = categoryOf(item).key;
    groups.set(key, [...(groups.get(key) || []), item]);
  }
  return CATEGORIES.filter(category => groups.has(category.key)).map(category => ({
    category,
    items: [...groups.get(category.key)!].sort((a, b) => (a.name || '').localeCompare(b.name || '')),
  }));
}
