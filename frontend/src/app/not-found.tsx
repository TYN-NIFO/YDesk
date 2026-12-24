import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <div className="ui-account-page">
      <div className="ui-account-card text-center">
        <Link href="/" className="desk-brand justify-center mb-9"><span className="desk-emblem small" aria-hidden="true">y<span /></span><span>YDesk<small>The Yellow Network</small></span></Link>
        <h1 className="text-2xl font-bold text-gray-900">We could not find that page</h1>
        <p className="ui-account-description">The link may be old or mistyped. Head back to your workspace to carry on.</p>
        <Link href="/" className="ui-button ui-button-primary justify-center">Back to workspace</Link>
      </div>
    </div>
  );
}
