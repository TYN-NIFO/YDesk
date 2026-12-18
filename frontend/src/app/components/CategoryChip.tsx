import { categoryOf, type ListCategory } from '@/lib/listCategories';

// A small coloured label for a project or activity category. The text is always shown,
// so the colour is never the only way to tell categories apart.
export default function CategoryChip({ item, category, className = '' }: { item?: { name?: string | null } | null; category?: ListCategory; className?: string }) {
  const value = category || categoryOf(item);
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${className}`} style={{ backgroundColor: value.bg, color: value.fg }}>{value.label}</span>;
}
