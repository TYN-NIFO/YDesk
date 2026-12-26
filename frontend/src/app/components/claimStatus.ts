// Same wording on every claim screen (dashboards, claim lists and the claim detail page)
export const claimStatusLabels: Record<string, string> = {
  submitted: 'Awaiting review',
  finance_approved: 'Approved by finance',
  approved: 'Approved',
  paid: 'Paid',
  done: 'Completed',
  rejected: 'Needs attention',
};

// Full class names so Tailwind keeps the badge styles in the build
export const claimStatusClasses: Record<string, string> = {
  submitted: 'status-submitted',
  finance_approved: 'status-finance-approved',
  approved: 'status-approved',
  paid: 'status-paid',
  done: 'status-done',
  rejected: 'status-rejected',
};

export const claimStatusLabel = (status: string) =>
  claimStatusLabels[status] || status.replaceAll('_', ' ');
