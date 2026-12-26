import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Time off' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
