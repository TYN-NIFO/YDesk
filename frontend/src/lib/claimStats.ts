export interface ClaimStatusStat {
  _id: string;
  count?: number;
  totalAmount?: number;
}

export interface ClaimAmountSummary {
  totalClaimed?: number;
  awaitingReview?: number;
  approvedByFinance?: number;
  paid?: number;
  rejected?: number;
  done?: number;
}

export interface ClaimStatsResponse {
  statusStats?: ClaimStatusStat[];
  totalClaims?: number;
  totalAmount?: number;
  amountSummary?: ClaimAmountSummary;
}

export interface ParsedClaimStats {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
  financeApprovedCount: number;
  paidCount: number;
  totalAmount: number;
  awaitingReviewAmount: number;
  financeApprovedAmount: number;
  paidAmount: number;
}

export function parseClaimStats(statsData?: ClaimStatsResponse | null): ParsedClaimStats {
  if (!statsData) {
    return {
      total: 0,
      pending: 0,
      approved: 0,
      rejected: 0,
      financeApprovedCount: 0,
      paidCount: 0,
      totalAmount: 0,
      awaitingReviewAmount: 0,
      financeApprovedAmount: 0,
      paidAmount: 0,
    };
  }

  const findStatus = (status: string) =>
    statsData.statusStats?.find((item) => item._id === status);

  const countByStatus = (status: string) => findStatus(status)?.count || 0;
  const amountByStatus = (status: string) => findStatus(status)?.totalAmount || 0;

  const summary = statsData.amountSummary;

  return {
    total: statsData.totalClaims || 0,
    pending: countByStatus('submitted'),
    approved:
      countByStatus('approved') +
      countByStatus('finance_approved') +
      countByStatus('paid') +
      countByStatus('done'),
    rejected: countByStatus('rejected'),
    financeApprovedCount: countByStatus('finance_approved'),
    paidCount: countByStatus('paid'),
    totalAmount: summary?.totalClaimed ?? statsData.totalAmount ?? 0,
    awaitingReviewAmount: summary?.awaitingReview ?? amountByStatus('submitted'),
    financeApprovedAmount: summary?.approvedByFinance ?? amountByStatus('finance_approved'),
    paidAmount: summary?.paid ?? amountByStatus('paid'),
  };
}
