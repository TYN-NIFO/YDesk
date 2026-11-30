'use client';

import { CheckCircle, Clock, CreditCard, DollarSign } from 'lucide-react';
import { formatCurrency } from '@/lib/currencyConverter';
import type { ParsedClaimStats } from '@/lib/claimStats';

interface ClaimAmountBreakdownProps {
  stats: ParsedClaimStats;
  includeTotal?: boolean;
  totalLabel?: string;
  className?: string;
}

export default function ClaimAmountBreakdown({
  stats,
  includeTotal = false,
  totalLabel = 'Total claimed',
  className = '',
}: ClaimAmountBreakdownProps) {
  const cards = [
    ...(includeTotal
      ? [
          {
            label: totalLabel,
            amount: stats.totalAmount,
            sublabel: `${stats.total} ${stats.total === 1 ? 'claim' : 'claims'} overall`,
            icon: DollarSign,
            iconClass: 'bg-slate-100 text-slate-700',
          },
        ]
      : []),
    {
      label: 'Awaiting review',
      amount: stats.awaitingReviewAmount,
      sublabel: `${stats.pending} ${stats.pending === 1 ? 'claim' : 'claims'} pending review`,
      icon: Clock,
      iconClass: 'bg-yellow-100 text-yellow-700',
    },
    {
      label: 'Approved by finance',
      amount: stats.financeApprovedAmount,
      sublabel: `${stats.financeApprovedCount} awaiting payout`,
      icon: CheckCircle,
      iconClass: 'bg-blue-100 text-blue-600',
    },
    {
      label: 'Amount paid',
      amount: stats.paidAmount,
      sublabel: `${stats.paidCount} ${stats.paidCount === 1 ? 'claim' : 'claims'} settled`,
      icon: CreditCard,
      iconClass: 'bg-green-100 text-green-600',
    },
  ];

  return (
    <div className={`ui-kpi-grid ${className}`.trim()}>
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <div key={card.label} className="ui-kpi-card">
            <span className={`ui-kpi-icon ${card.iconClass}`}>
              <Icon size={18} />
            </span>
            <div className="ui-kpi-body">
              <p className="ui-kpi-label">{card.label}</p>
              <p className="ui-kpi-value">{formatCurrency(card.amount, 'INR')}</p>
              <p className="text-xs text-[var(--ui-muted)] mt-1">{card.sublabel}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
