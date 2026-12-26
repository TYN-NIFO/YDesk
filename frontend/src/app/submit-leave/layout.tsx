import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Request time off' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
