import { Lock, Wallet } from 'lucide-react';
import { fmtMoney } from '../lib/format.js';
import { Meter, TONE } from './viz.jsx';

const money2 = (v, c) => (v == null ? '—' : new Intl.NumberFormat(undefined, { style: 'currency', currency: c || 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v));
const h = (n) => `${Math.round((n || 0) * 100) / 100} h`;

/**
 * Project budget — confidential. The server only sends `budget` to the project director and administrators,
 * so this renders nothing for anyone else. Spent = hourly rate × hours each person logged on the project.
 */
export default function BudgetPanel({ budget: b, progress, compact = false }) {
  if (!b) return null;
  const used = b.usedPct ?? null;
  const over = b.remaining != null && b.remaining < 0;
  const tone = over ? TONE.bad : used > 85 ? TONE.warn : TONE.ok;
  const ahead = used != null && progress != null && used - progress > 10;
  return (
    <section className="bp">
      <header className="bp-head">
        <span className="bp-ic"><Wallet size={16} /></span>
        <div className="flex-grow-1"><h2>Budget</h2><p>Rate × hours logged</p></div>
        <span className="bp-conf"><Lock size={11} /> Confidential</span>
      </header>
      <div className="bp-body">
        <div className="bp-main">
          <div><span className="bp-k">Spent</span><b className="bp-v" style={{ color: over ? 'var(--red-ink)' : undefined }}>{fmtMoney(b.spent, b.currency)}</b></div>
          <div className="text-end"><span className="bp-k">Budget</span><b className="bp-v sm">{b.amount == null ? 'Not set' : fmtMoney(b.amount, b.currency)}</b></div>
        </div>
        {b.amount != null && <>
          <Meter value={Math.min(100, used || 0)} color={tone} marker={progress} height={9} />
          <div className="bp-sub"><span style={{ color: tone, fontWeight: 600 }}>{used == null ? '—' : `${used}% used`}</span><span>{over ? <b className="text-danger">Over by {fmtMoney(-b.remaining, b.currency)}</b> : <>{fmtMoney(b.remaining, b.currency)} left</>}</span></div>
          {progress != null && <div className={`bp-note ${ahead ? 'warn' : ''}`}>{ahead ? `Spending is ahead of progress: ${used}% of the budget for ${Math.round(progress)}% of the work.` : `${used}% of the budget for ${Math.round(progress)}% of the work.`}</div>}
        </>}
        <div className="bp-facts">
          <div><span className="bp-k">Hourly rate</span><b>{b.rate == null ? 'Not set' : money2(b.rate, b.currency)}</b></div>
          <div><span className="bp-k">Hours logged</span><b>{h(b.hours)}</b></div>
          <div><span className="bp-k">People</span><b>{b.people?.length || 0}</b></div>
        </div>
        {!compact && b.rate != null && b.people?.length > 0 && (
          <table className="bp-table">
            <thead><tr><th>Person</th><th className="r">Hours</th><th className="r rate">× Rate</th><th className="r">Cost</th></tr></thead>
            <tbody>{b.people.map((p) => <tr key={p.userId}><td>{p.name}</td><td className="r">{h(p.hours)}</td><td className="r rate">{money2(b.rate, b.currency)}</td><td className="r">{money2(p.cost, b.currency)}</td></tr>)}</tbody>
            <tfoot><tr><td>Total</td><td className="r">{h(b.hours)}</td><td className="rate" /><td className="r">{money2(b.spent, b.currency)}</td></tr></tfoot>
          </table>)}
        {b.rate == null && <div className="bp-note warn">Set an hourly rate in the project settings to see what has been spent.</div>}
      </div>
    </section>
  );
}
