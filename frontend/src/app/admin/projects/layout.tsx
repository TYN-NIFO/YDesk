import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Clients, projects and activities' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
