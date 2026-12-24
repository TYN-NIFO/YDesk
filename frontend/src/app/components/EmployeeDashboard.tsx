'use client';

import { useState } from 'react';
import { useSelector } from 'react-redux';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';
import { RootState } from '@/lib/store';
import { useGetClaimsQuery, useGetClaimStatsQuery } from '@/lib/api';
import { formatCurrency } from '@/lib/currencyConverter';
import { parseClaimStats } from '@/lib/claimStats';
import {
  Plus,
  FileText,
  Clock,
  CheckCircle,
  AlertCircle,
  Eye,
  Edit,
  Calendar,
  List,
  Plane,
  LayoutDashboard,
  Receipt
} from 'lucide-react';
import ImprovedClaimForm from './ImprovedClaimForm';
import LeaveMonthlyView from './LeaveMonthlyView';
import EmployeeLeaveDashboard from './EmployeeLeaveDashboard';
import TravelGuidelines from './TravelGuidelines';
import ClaimAmountBreakdown from './ClaimAmountBreakdown';
import { PageHeading } from './ui/WorkspaceUI';
import { claimStatusLabels, claimStatusClasses } from './claimStatus';


type ViewMode = 'claims' | 'leaves' | 'travel-guidelines' | 'my-calendar' | 'leave-dashboard';

const statusLabels = claimStatusLabels;
const statusClasses = claimStatusClasses;

export default function EmployeeDashboard() {
  const [showClaimForm, setShowClaimForm] = useState(false);
  const [currentView, setCurrentView] = useState<ViewMode>('claims');
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(new Date().getMonth() + 1);
  const { user, isAuthenticated } = useSelector((state: RootState) => state.auth);
  const { data: claimsData, isLoading: claimsLoading, error: claimsError } = useGetClaimsQuery({ limit: 1000 });
  const {
    data: claimStats,
    isLoading: statsLoading,
    isError: statsError,
    refetch: refetchStats,
  } = useGetClaimStatsQuery({ scope: 'own' });
  const allClaims = claimsData?.claims || [];
  // GET /claims also returns subordinates' claims for supervisors (and every claim for
  // executives), so 'My claims' must only list the signed-in user's own rows.
  const isOwnClaim = (claim: any) => String(claim.employeeId?._id ?? claim.employeeId) === String(user?._id);
  const claims = allClaims.filter(isOwnClaim);
  const teamClaims = user?.role === 'supervisor' ? allClaims.filter((claim: any) => !isOwnClaim(claim)) : [];
  const router = useRouter();

  const stats = parseClaimStats(claimStats);

  if (!isAuthenticated || !user) {
    return (
      <div className="ui-page text-center text-sm text-[var(--ui-muted)]">Loading…</div>
    );
  }

  if (showClaimForm) {
    return (
      <div className="ui-page">
        <ImprovedClaimForm
          onClose={() => setShowClaimForm(false)}
          employeeId={user?._id}
        />
      </div>
    );
  }

  const statTiles = [
    { label: 'Total claims', value: stats.total, icon: FileText, iconBg: 'bg-blue-100', iconColor: 'text-blue-600' },
    { label: 'Awaiting review', value: stats.pending, icon: Clock, iconBg: 'bg-yellow-100', iconColor: 'text-yellow-600' },
    { label: 'Approved', value: stats.approved, icon: CheckCircle, iconBg: 'bg-green-100', iconColor: 'text-green-600' },
    { label: 'Needs attention', value: stats.rejected, icon: AlertCircle, iconBg: 'bg-red-100', iconColor: 'text-red-600' },
  ];

  return (
    <div className="ui-page">
      <PageHeading
        title="My workspace"
        description={`Welcome back, ${user.name}. Track your expense claims, time off and travel guidance.`}
        icon={LayoutDashboard}
        actions={currentView === 'claims' && (
          <button type="button" onClick={() => setShowClaimForm(true)} className="ui-button ui-button-primary">
            <Plus size={16} />
            New claim
          </button>
        )}
      />

      {/* Navigation Tabs */}
      <nav className="ui-tabs flex flex-wrap md:flex-nowrap gap-7 md:overflow-x-auto md:overflow-y-hidden border-b border-[var(--ui-line)] mb-8" aria-label="Workspace sections">
        {[
          { key: 'claims' as ViewMode, label: 'Claims', icon: FileText },
          { key: 'leaves' as ViewMode, label: 'Leaves', icon: List },
          { key: 'travel-guidelines' as ViewMode, label: 'Travel guidelines', icon: Plane },
          { key: 'my-calendar' as ViewMode, label: 'My calendar', icon: Calendar },
          ...(user?.role === 'executive' ? [{ key: 'leave-dashboard' as ViewMode, label: 'Leave dashboard', icon: Calendar }] : [])
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setCurrentView(tab.key)}
            aria-current={currentView === tab.key ? 'page' : undefined}
            className={`ui-tab flex items-center gap-2 whitespace-nowrap border-b-[3px] ${currentView === tab.key ? 'border-blue-500' : 'border-transparent hover:text-[var(--ui-ink)]'}`}
          >
            <tab.icon size={16} strokeWidth={1.8} />
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      {currentView === 'claims' && (
        <div className="space-y-6">
          {/* Statistics */}
          {statsLoading ? (
            <div className="ui-kpi-grid" aria-busy="true">
              {statTiles.map((tile) => (
                <div key={tile.label} className="ui-kpi-card animate-pulse">
                  <span className="ui-kpi-icon bg-gray-100" />
                  <div className="ui-kpi-body">
                    <p className="ui-kpi-label">{tile.label}</p>
                    <p className="ui-kpi-value text-[var(--ui-muted)]">…</p>
                  </div>
                </div>
              ))}
              <span className="sr-only" role="status">Loading your totals…</span>
            </div>
          ) : statsError || !claimStats ? (
            <div className="ui-empty" role="alert">
              <span className="ui-empty-icon"><AlertCircle size={22} /></span>
              <h3>Could not load your totals</h3>
              <p>Your claim totals are not available right now.</p>
              <button type="button" onClick={() => refetchStats()} className="ui-button ui-button-secondary mt-5">
                Retry
              </button>
            </div>
          ) : (
          <>
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_290px] gap-6">
            <div className="ui-kpi-grid">
              {statTiles.map((tile) => (
                <div key={tile.label} className="ui-kpi-card">
                  <span className={`ui-kpi-icon ${tile.iconBg} ${tile.iconColor}`}><tile.icon size={18} /></span>
                  <div className="ui-kpi-body">
                    <p className="ui-kpi-label">{tile.label}</p>
                    <p className="ui-kpi-value">{tile.value}</p>
                  </div>
                </div>
              ))}
            </div>
            <div className="ui-summary-total rounded-[14px]">
              <p>Total claimed</p>
              <strong>{formatCurrency(stats.totalAmount, 'INR')}</strong>
              <small>Across all your claims, including those still in review.</small>
            </div>
          </div>

          <ClaimAmountBreakdown stats={stats} />
          </>
          )}

          {/* Claims List */}
          <section className="ui-form-section">
            <div className="ui-section-heading">
              <div className="ui-section-title">
                <span className="ui-section-icon"><Receipt size={18} /></span>
                <div>
                  <h2>My claims</h2>
                  <p>View and manage your expense claims</p>
                </div>
              </div>
            </div>

            {claimsLoading ? (
              <div className="ui-section-content text-center text-sm text-[var(--ui-muted)]">Loading claims…</div>
            ) : claimsError ? (
              <div className="ui-section-content">
                <div className="ui-empty">
                  <span className="ui-empty-icon"><AlertCircle size={22} /></span>
                  <h3>Couldn&apos;t load your claims</h3>
                  <p>The server may be waking up. Refresh the page in a few seconds.</p>
                </div>
              </div>
            ) : claims.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="ui-table ui-table-cards">
                  <thead className="ui-table-head">
                    <tr>
                      {['Claim ID', 'Category', 'Amount', 'Status', 'Submitted', ''].map((label, i) => (
                        <th key={label || i} className={`ui-table-th ${label === 'Amount' ? 'text-right' : 'text-left'}`}>
                          {label || <span className="sr-only">Actions</span>}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {claims.map((claim: any) => (
                      <tr key={claim._id}>
                        <td data-label="Claim ID" className="ui-table-td whitespace-nowrap">
                          <button type="button" onClick={() => router.push(`/claims/${claim._id}`)} className="inline-flex min-h-10 items-center font-medium text-[var(--ui-ink)] hover:underline">
                            {claim.claimId || claim._id.slice(-8)}
                          </button>
                        </td>
                        <td data-label="Category" className="ui-table-td">{claim.category}</td>
                        <td data-label="Amount" className="ui-table-td whitespace-nowrap text-right tabular-nums font-medium text-[var(--ui-ink)]">
                          {formatCurrency(claim.grandTotal || 0, 'INR')}
                        </td>
                        <td data-label="Status" className="ui-table-td whitespace-nowrap">
                          <span className={`status-badge ${statusClasses[claim.status] || 'bg-gray-100 text-gray-700'}`}>
                            {statusLabels[claim.status] || claim.status}
                          </span>
                        </td>
                        <td data-label="Submitted" className="ui-table-td whitespace-nowrap">{format(new Date(claim.createdAt), 'dd MMM yyyy')}</td>
                        <td data-label="Actions" className="ui-table-td whitespace-nowrap">
                          <div className="flex justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => router.push(`/claims/${claim._id}`)}
                              className="ui-icon-button"
                              aria-label={`View ${claim.claimId || 'claim'}`}
                              title="View details"
                            >
                              <Eye size={16} />
                            </button>
                            {['submitted', 'rejected'].includes(claim.status) && (
                              <button
                                type="button"
                                onClick={() => router.push(`/claims/${claim._id}/edit`)}
                                className="ui-icon-button"
                                aria-label={`Edit ${claim.claimId || 'claim'}`}
                                title="Edit claim"
                              >
                                <Edit size={16} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="ui-section-content">
                <div className="ui-empty">
                  <span className="ui-empty-icon"><Receipt size={22} /></span>
                  <h3>No claims yet</h3>
                  <p>Create your first expense claim to get started.</p>
                  <button type="button" onClick={() => setShowClaimForm(true)} className="ui-button ui-button-primary mt-5">
                    <Plus size={16} />
                    New claim
                  </button>
                </div>
              </div>
            )}
          </section>

          {teamClaims.length > 0 && (
            <section className="ui-form-section">
              <div className="ui-section-heading">
                <div className="ui-section-title">
                  <span className="ui-section-icon"><Receipt size={18} /></span>
                  <div>
                    <h2>Team claims</h2>
                    <p>Claims from the people you supervise</p>
                  </div>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="ui-table ui-table-cards">
                  <thead className="ui-table-head">
                    <tr>
                      {['Claim ID', 'Employee', 'Category', 'Amount', 'Status', 'Submitted', ''].map((label, i) => (
                        <th key={label || i} className={`ui-table-th ${label === 'Amount' ? 'text-right' : 'text-left'}`}>
                          {label || <span className="sr-only">Actions</span>}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {teamClaims.map((claim: any) => (
                      <tr key={claim._id}>
                        <td data-label="Claim ID" className="ui-table-td whitespace-nowrap">
                          <button type="button" onClick={() => router.push(`/claims/${claim._id}`)} className="inline-flex min-h-10 items-center font-medium text-[var(--ui-ink)] hover:underline">
                            {claim.claimId || claim._id.slice(-8)}
                          </button>
                        </td>
                        <td data-label="Employee" className="ui-table-td">{claim.employeeId?.name || '—'}</td>
                        <td data-label="Category" className="ui-table-td">{claim.category}</td>
                        <td data-label="Amount" className="ui-table-td whitespace-nowrap text-right tabular-nums font-medium text-[var(--ui-ink)]">
                          {formatCurrency(claim.grandTotal || 0, 'INR')}
                        </td>
                        <td data-label="Status" className="ui-table-td whitespace-nowrap">
                          <span className={`status-badge ${statusClasses[claim.status] || 'bg-gray-100 text-gray-700'}`}>
                            {statusLabels[claim.status] || claim.status}
                          </span>
                        </td>
                        <td data-label="Submitted" className="ui-table-td whitespace-nowrap">{format(new Date(claim.createdAt), 'dd MMM yyyy')}</td>
                        <td data-label="Actions" className="ui-table-td whitespace-nowrap">
                          <div className="flex justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => router.push(`/claims/${claim._id}`)}
                              className="ui-icon-button"
                              aria-label={`View ${claim.claimId || 'claim'}`}
                              title="View details"
                            >
                              <Eye size={16} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {currentView === 'leaves' && (
              <div className="space-y-6">
                <div className="flex flex-wrap gap-4 justify-between items-center">
                  <h2 className="text-xl font-semibold text-[var(--ui-ink)]">Leaves</h2>
                  <div className="flex gap-3">
                    <select
                      value={selectedYear}
                      onChange={(e) => setSelectedYear(parseInt(e.target.value))}
                      className="ui-control !w-auto"
                      aria-label="Year"
                    >
                      {[selectedYear - 2, selectedYear - 1, selectedYear, selectedYear + 1].map(year => (
                        <option key={year} value={year}>{year}</option>
                      ))}
                    </select>

                    <select
                      value={selectedMonth}
                      onChange={(e) => setSelectedMonth(parseInt(e.target.value))}
                      className="ui-control !w-auto"
                      aria-label="Month"
                    >
                      {Array.from({ length: 12 }, (_, i) => (
                        <option key={i + 1} value={i + 1}>
                          {new Date(0, i).toLocaleDateString('en-US', { month: 'long' })}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <LeaveMonthlyView
                  year={selectedYear}
                  month={selectedMonth}
                  isCurrentUser={true}
                />
              </div>
            )}

            {currentView === 'travel-guidelines' && (
              <TravelGuidelines />
            )}

            {currentView === 'my-calendar' && (
              <EmployeeLeaveDashboard userId={user?._id} forceView="calendar" />
            )}

            {currentView === 'leave-dashboard' && (
              <EmployeeLeaveDashboard userId={user?._id} />
            )}
    </div>
  );
}
