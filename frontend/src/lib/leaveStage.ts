// Where a leave or WFH request is. Approval has two steps: the Manager, then the final approver. A request the Manager
// approved is marked "Approved by Manager" and keeps waiting until the final approver decides.
type LeaveLike = { status?: string; stage?: string; approval?: { managerApprovedByName?: string; managerApprovedAt?: string; decidedStep?: string | null } };

export const isApprovedByManager = (leave: LeaveLike) => leave.status === 'submitted' && !!leave.approval?.managerApprovedAt;

export const stageLabel = (leave: LeaveLike) => {
  if (isApprovedByManager(leave)) return 'Approved by Manager';
  if (leave.status === 'rejected') return leave.approval?.decidedStep === 'manager' ? 'Rejected by Manager' : 'Rejected';
  if (leave.status === 'submitted') return 'Submitted';
  return leave.status ? leave.status.charAt(0).toUpperCase() + leave.status.slice(1) : '';
};

export const stageColor = (leave: LeaveLike) => {
  if (isApprovedByManager(leave)) return 'bg-blue-100 text-blue-800';
  switch (leave.status) {
    case 'approved': return 'bg-green-100 text-green-800';
    case 'rejected': return 'bg-red-100 text-red-800';
    case 'submitted': return 'bg-yellow-100 text-yellow-800';
    default: return 'bg-gray-100 text-gray-800';
  }
};

// The employee may change or delete a request only until the Manager has approved it.
export const canChangeLeave = (leave: LeaveLike) => leave.status === 'submitted' && !leave.approval?.managerApprovedAt;

export const managerApprovalNote = (leave: LeaveLike) => {
  if (!isApprovedByManager(leave)) return '';
  const when = leave.approval?.managerApprovedAt ? new Date(leave.approval.managerApprovedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  return `Approved by ${leave.approval?.managerApprovedByName || 'the Manager'}${when ? ` on ${when}` : ''}. Waiting for the final approval.`;
};
