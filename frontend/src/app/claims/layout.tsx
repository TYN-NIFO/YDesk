import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Expense claim' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
