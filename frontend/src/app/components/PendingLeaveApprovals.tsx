'use client';

import Pager from './ui/Pager';
import { useState } from 'react';
import { useGetPendingLeavesQuery } from '@/lib/api';
import LeaveApprovalModal from './LeaveApprovalModal';
import LoadingSpinner from './LoadingSpinner';
import LeaveHours from './LeaveHours';
import { isApprovedByManager, managerApprovalNote, stageColor, stageLabel } from '@/lib/leaveStage';

export default function PendingLeaveApprovals({ asPage = false }: { asPage?: boolean }) {
  const [page, setPage] = useState(1);
  const { data, isLoading, error, refetch } = useGetPendingLeavesQuery({ page, limit: 20 });
  const [selectedLeave, setSelectedLeave] = useState<any>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  };

  const getDuration = (leave: any) => {
    if (leave.type === 'Permission' && leave.hours) {
      return `${leave.hours} hours`;
    }
    // The server's count (Leave.durationInDays) already halves half-day requests.
    if (typeof leave.durationInDays === 'number') {
      return `${leave.durationInDays} day${leave.durationInDays === 1 ? '' : 's'}`;
    }
    
    const start = new Date(leave.startDate);
    const end = new Date(leave.endDate);
    const days = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;
    
    return `${days} day${days > 1 ? 's' : ''}`;
  };

  const getDaysAgo = (dateString: string) => {
    const now = new Date();
    const submitted = new Date(dateString);
    const diffTime = now.getTime() - submitted.getTime();
    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
    
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return '1 day ago';
    return `${diffDays} days ago`;
  };

  const handleApprove = (leave: any) => {
    setSelectedLeave(leave);
    setIsModalOpen(true);
  };

  const handleModalClose = () => {
    setIsModalOpen(false);
    setSelectedLeave(null);
  };

  const handleApprovalSuccess = () => {
    refetch();
    handleModalClose();
  };

  const Title = asPage ? 'h1' : 'h2';
  const SectionTitle = asPage ? 'h2' : 'h3';
  const header = (
    <div className="flex items-center justify-between">
      <Title className={`${asPage ? 'text-2xl font-bold' : 'text-xl font-semibold'} text-gray-900`}>
        Pending Leave Approvals{data?.pagination ? ` (${data.pagination.total})` : ''}
      </Title>
      <button
        onClick={() => refetch()}
        className="min-h-[44px] px-2 text-blue-600 hover:text-blue-800 text-sm font-medium"
      >
        Refresh
      </button>
    </div>
  );

  if (isLoading) {
    return (
      <div className="flex justify-center items-center py-12">
        <LoadingSpinner />
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-4">
      {header}
      <div className="text-center py-12">
        <div className="text-red-600 mb-4">
          <svg className="mx-auto h-12 w-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </div>
        <h3 className="text-lg font-medium text-gray-900 mb-2">Error Loading Pending Leaves</h3>
        <p className="text-gray-600 mb-4">There was an error loading the pending leave requests.</p>
        <button
          onClick={() => refetch()}
          className="ui-button ui-button-primary bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 transition-colors"
        >
          Try Again
        </button>
      </div>
      </div>
    );
  }

  const leaves = data?.leaves || [];
  // Read-only lists: requests still with the Manager (shown to the final approver) and recent decisions.
  const waiting: any[] = data?.waiting || [];
  const decided: any[] = data?.decided || [];

  const readOnlySections = (
    <>
      {waiting.length > 0 && (
        <section className="space-y-2" aria-labelledby="leave-waiting-heading">
          <SectionTitle id="leave-waiting-heading" className="text-lg font-semibold text-gray-900">Waiting for the Manager ({waiting.length})</SectionTitle>
          <p className="text-sm text-gray-600">You can decide these once the Manager has approved them.</p>
          <div className="ui-panel bg-white shadow overflow-hidden sm:rounded-md">
            <ul className="divide-y divide-gray-200">
              {waiting.map((leave: any) => (
                <li key={leave._id} className="px-6 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-medium text-gray-900">{leave.employeeId?.name}</p>
                    <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-800">{leave.type}</span>
                    <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-yellow-100 text-yellow-800">Waiting for the Manager</span>
                  </div>
                  <p className="text-sm text-gray-600 mt-1">
                    {formatDate(leave.startDate)} - {formatDate(leave.endDate)} · {getDuration(leave)} · Submitted {getDaysAgo(leave.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {decided.length > 0 && (
        <section className="space-y-2" aria-labelledby="leave-decided-heading">
          <SectionTitle id="leave-decided-heading" className="text-lg font-semibold text-gray-900">Recently decided</SectionTitle>
          <div className="ui-panel bg-white shadow overflow-hidden sm:rounded-md">
            <ul className="divide-y divide-gray-200">
              {decided.map((leave: any) => (
                <li key={leave._id} className="px-6 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-medium text-gray-900">{leave.employeeId?.name}</p>
                    <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-800">{leave.type}</span>
                    <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${stageColor(leave)}`}>{stageLabel(leave)}</span>
                  </div>
                  <p className="text-sm text-gray-600 mt-1">
                    {formatDate(leave.startDate)} - {formatDate(leave.endDate)} · {getDuration(leave)}
                    {leave.status !== 'submitted' && leave.approval?.approvedBy?.name ? ` · Decided by ${leave.approval.approvedBy.name}` : ''}
                  </p>
                  {isApprovedByManager(leave) && <p className="mt-1 text-sm text-blue-700">{managerApprovalNote(leave)}</p>}
                  {leave.status === 'rejected' && leave.approval?.rejectionReason && (
                    <p className="mt-1 text-sm text-red-700 break-words">Rejection reason: {leave.approval.rejectionReason}</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </>
  );

  if (leaves.length === 0) {
    return (
      <div className="space-y-4">
      {header}
      <div className="text-center py-12">
        <div className="text-gray-400 mb-4">
          <svg className="mx-auto h-12 w-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </div>
        <h3 className="text-lg font-medium text-gray-900 mb-2">No Pending Approvals</h3>
        <p className="text-gray-600">Nothing is waiting for your decision.</p>
      </div>
      {readOnlySections}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {header}
      <Pager page={page} pages={data?.pagination?.pages || 1} total={data?.pagination?.total || 0} pageSize={20} onPage={setPage} label="requests" />

      <div className="ui-panel bg-white shadow overflow-hidden sm:rounded-md">
        <ul className="divide-y divide-gray-200">
          {leaves.map((leave: any) => (
            <li key={leave._id} className="px-6 py-4 hover:bg-gray-50">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex-1 min-w-0">
                  <div className="flex items-start sm:items-center space-x-3">
                    <div className="flex-shrink-0">
                      <div className="h-10 w-10 rounded-full bg-gray-300 flex items-center justify-center">
                        <span className="text-sm font-medium text-gray-700">
                          {leave.employeeId?.name?.split(' ').map((n: string) => n[0]).join('').toUpperCase()}
                        </span>
                      </div>
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-medium text-gray-900 truncate">
                          {leave.employeeId?.name}
                        </p>
                        <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                          leave.type === 'Planned Leave' ? 'bg-green-100 text-green-800' :
                          leave.type === 'Unplanned Leave' ? 'bg-red-100 text-red-800' :
                          leave.type === 'WFH' ? 'bg-blue-100 text-blue-800' :
                          leave.type === 'Permission' ? 'bg-yellow-100 text-yellow-800' :
                          'bg-gray-100 text-gray-800'
                        }`}>
                          {leave.type}
                        </span>
                        <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${!leave.step ? 'bg-amber-100 text-amber-800' : leave.step === 'final' ? 'bg-blue-100 text-blue-800' : 'bg-gray-100 text-gray-700'}`}>
                          {!leave.step ? 'Waiting for the Manager' : leave.step === 'final' ? (isApprovedByManager(leave) ? 'Approved by Manager · final approval' : 'No Manager · final approval') : 'Your approval'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1">
                        <p className="text-sm text-gray-600">
                          {formatDate(leave.startDate)} - {formatDate(leave.endDate)}
                        </p>
                        <p className="text-sm text-gray-600">
                          Duration: {getDuration(leave)}
                        </p>
                        <p className="text-sm text-gray-500">
                          Submitted {getDaysAgo(leave.createdAt)}
                        </p>
                      </div>
                      {leave.reason && (
                        <p className="text-sm text-gray-600 mt-1 break-words sm:truncate">
                          Reason: {leave.reason}
                        </p>
                      )}
                      {isApprovedByManager(leave) && <p className="mt-1 text-sm font-medium text-blue-700">{managerApprovalNote(leave)}</p>}
                      <LeaveHours timesheet={leave.timesheet} />
                    </div>
                  </div>
                </div>
                <div className="flex-shrink-0 flex space-x-2">
                  {!leave.step ? <span className="text-sm text-gray-500">You can decide after the Manager</span> : <button
                    onClick={() => handleApprove(leave)}
                    className="ui-button ui-button-primary w-full sm:w-auto bg-blue-600 text-white px-3 py-1 rounded-md text-sm font-medium hover:bg-blue-700 transition-colors"
                  >
                    Review
                  </button>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {readOnlySections}

      {/* Approval Modal */}
      <LeaveApprovalModal
        key={selectedLeave?._id || 'none'}
        leave={selectedLeave}
        isOpen={isModalOpen}
        onClose={handleModalClose}
        onSuccess={handleApprovalSuccess}
      />
    </div>
  );
}
