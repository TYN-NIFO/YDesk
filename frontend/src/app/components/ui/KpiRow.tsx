import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

// A row of equal metric cards, the same card the Time off screen uses. Layout only: the numbers are passed in.
export type KpiTone = 'slate' | 'yellow' | 'green' | 'red' | 'blue' | 'purple';
export type Kpi = { label: string; value: ReactNode; icon: LucideIcon; tone: KpiTone };

export default function KpiRow({ kpis, loading = false }: { kpis: Kpi[]; loading?: boolean }) {
  return (
    <section className="ui-kpi-grid" aria-label="Summary" aria-busy={loading || undefined}>
      {kpis.map(({ label, value, icon: Icon, tone }) => (
        <div key={label} className={`ui-kpi-card ${loading ? 'animate-pulse' : ''}`}>
          <span className={`ui-kpi-icon ui-tone-${tone}`} aria-hidden="true"><Icon size={18} /></span>
          <div className="ui-kpi-body">
            <p className="ui-kpi-label">{label}</p>
            <p className="ui-kpi-value">{loading ? '…' : value}</p>
          </div>
        </div>
      ))}
      {loading && <span className="sr-only" role="status">Loading totals…</span>}
    </section>
  );
}
