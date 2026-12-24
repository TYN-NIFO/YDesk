import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'New expense' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
