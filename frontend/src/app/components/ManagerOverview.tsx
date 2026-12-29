'use client';

import { useRouter } from 'next/navigation';
import { useSelector } from 'react-redux';
import { format } from 'date-fns';
import { Eye, Receipt, Users } from 'lucide-react';
import { RootState } from '@/lib/store';
import { useGetClaimsQuery } from '@/lib/api';
import { formatCurrency } from '@/lib/currencyConverter';
import { claimStatusClasses, claimStatusLabel } from './claimStatus';
import { PageHeading } from './ui/WorkspaceUI';
import Pager, { usePaged } from './ui/Pager';
import ManagerAttention from './ManagerAttention';

// The Manager workspace home: what needs attention today, and the claims of the people on the team.
// A Manager's own expenses, leave and time are in My workspace, with the same login.
export default function ManagerOverview() {
  const { user } = useSelector((state: RootState) => state.auth);
  const router = useRouter();
  const { data, isLoading, error } = useGetClaimsQuery({ limit: 1000 });
  const team = (data?.claims || []).filter((claim: any) => String(claim.employeeId?._id || claim.employeeId) !== user?._id);
  const { visible: teamPage, pager } = usePaged(team);
  return (
    <div className="ui-page">
      <PageHeading title="Manager workspace" description="Your team's leave, daily reports and expense claims. Your own requests are in My workspace." icon={Users} />
      <ManagerAttention />
      <section className="ui-form-section">
        <div className="ui-section-heading">
          <div className="ui-section-title">
            <span className="ui-section-icon"><Receipt size={18} /></span>
            <div><h2>Team claims</h2><p>Expense claims from the people on your team</p></div>
          </div>
        </div>
        {isLoading ? <div className="ui-section-content text-center text-sm text-[var(--ui-muted)]">Loading claims…</div>
          : error ? <div className="ui-section-content"><div className="ui-empty"><h3>Couldn&apos;t load the team&apos;s claims</h3><p>Refresh the page in a few seconds.</p></div></div>
          : team.length === 0 ? <div className="ui-section-content"><div className="ui-empty"><span className="ui-empty-icon"><Receipt size={22} /></span><h3>No team claims</h3><p>Claims from your team will show here.</p></div></div>
          : <div className="overflow-x-auto">
            <table className="ui-table">
              <thead className="ui-table-head"><tr>{['Employee', 'Claim ID', 'Category', 'Amount', 'Status', 'Submitted', ''].map((label, index) => <th key={label || index} className={`ui-table-th ${label === 'Amount' ? 'text-right' : 'text-left'}`}>{label || <span className="sr-only">Actions</span>}</th>)}</tr></thead>
              <tbody>
                {teamPage.map((claim: any) => (
                  <tr key={claim._id}>
                    <td className="ui-table-td whitespace-nowrap">{claim.employeeId?.name}</td>
                    <td className="ui-table-td whitespace-nowrap">{claim.claimId || String(claim._id).slice(-8)}</td>
                    <td className="ui-table-td">{claim.category}</td>
                    <td className="ui-table-td whitespace-nowrap text-right tabular-nums font-medium">{formatCurrency(claim.grandTotal || 0, 'INR')}</td>
                    <td className="ui-table-td whitespace-nowrap"><span className={`status-badge ${claimStatusClasses[claim.status] || ''}`}>{claimStatusLabel(claim.status)}</span></td>
                    <td className="ui-table-td whitespace-nowrap">{format(new Date(claim.createdAt), 'dd MMM yyyy')}</td>
                    <td className="ui-table-td whitespace-nowrap"><button type="button" onClick={() => router.push(`/claims/${claim._id}`)} className="ui-icon-button" aria-label={`View ${claim.claimId || 'claim'}`} title="View details"><Eye size={16} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager {...pager} label="claims" />
          </div>}
      </section>
    </div>
  );
}
