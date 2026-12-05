import type { RestorePlan } from './restorePlan';

export type RunProgress = { label: string; done: number; total: number } | null;

// The steps, saves and "not restored" entries of a plan, before anything is sent.
export function PlanView({ plan, title }: { plan: RestorePlan; title: string }) {
  if (plan.refused) return <p className="status" role="alert">{plan.refused}</p>;
  return (
    <div className="plan">
      <p className="status" role="status">{title}: {plan.writes} write(s) and {plan.saves} save(s), {plan.steps.length} verified transaction(s) in this order; {plan.notRestored.length} item(s) not restored.</p>
      {plan.steps.length > 0 && <div className="plan-list">
        <h4>Planned ({plan.steps.length})</h4>
        <ol aria-label={`${title}: planned transactions`}>{plan.steps.map((step, i) => <li key={i}>
          {step.kind === 'save' ? 'Save: ' : ''}{step.label}
        </li>)}</ol>
      </div>}
      {plan.notRestored.length > 0 && <div className="plan-list">
        <h4>Not restored ({plan.notRestored.length})</h4>
        <ul aria-label={`${title}: not restored`}>{plan.notRestored.map((entry, i) => <li key={i}>
          not restored: {entry.item} — {entry.reason}
        </li>)}</ul>
      </div>}
    </div>
  );
}

export function ProgressLine({ progress }: { progress: RunProgress }) {
  if (!progress) return null;
  return <p className="status" role="status">{progress.label}: {progress.done} of {progress.total} transaction(s) done…</p>;
}
