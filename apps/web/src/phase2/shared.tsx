import React from 'react';

export type Row = Record<string, any>;
export type Me = {
  id: string;
  name: string;
  email: string;
  companyId: string;
  platformAdmin: boolean;
  permissions: string[];
  allBranches: boolean;
  branchIds: string[];
  roleName?: string;
};

const STATUS_STYLES: Record<string, string> = {
  NEW: 'bg-blue-100 text-blue-800',
  UNDER_REVIEW: 'bg-indigo-100 text-indigo-800',
  QUOTATION_PENDING: 'bg-amber-100 text-amber-800',
  QUOTED: 'bg-cyan-100 text-cyan-800',
  CONVERTED: 'bg-emerald-100 text-emerald-800',
  DRAFT: 'bg-slate-100 text-slate-700',
  PENDING_APPROVAL: 'bg-amber-100 text-amber-800',
  PENDING_CONFIRMATION: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-emerald-100 text-emerald-800',
  SENT: 'bg-sky-100 text-sky-800',
  ACCEPTED: 'bg-green-100 text-green-800',
  CONFIRMED: 'bg-green-100 text-green-800',
  AWAITING_VEHICLE_ALLOCATION: 'bg-violet-100 text-violet-800',
  READY: 'bg-teal-100 text-teal-800',
  ISSUED: 'bg-green-100 text-green-800',
  AMENDED: 'bg-blue-100 text-blue-800',
  ON_HOLD: 'bg-orange-100 text-orange-800',
  REJECTED: 'bg-red-100 text-red-800',
  EXPIRED: 'bg-rose-100 text-rose-800',
  CANCELLED: 'bg-red-100 text-red-800',
  PLANNED: 'bg-sky-100 text-sky-800',
  VEHICLE_ALLOCATED: 'bg-indigo-100 text-indigo-800',
  LOADING: 'bg-amber-100 text-amber-800',
  READY_FOR_DISPATCH: 'bg-teal-100 text-teal-800',
  DISPATCHED: 'bg-blue-100 text-blue-800',
  IN_TRANSIT: 'bg-cyan-100 text-cyan-800',
  AT_STOP: 'bg-purple-100 text-purple-800',
  OUT_FOR_DELIVERY: 'bg-indigo-100 text-indigo-800',
  COMPLETED: 'bg-emerald-100 text-emerald-800',
  ALLOCATED: 'bg-indigo-100 text-indigo-800',
  LOADED: 'bg-amber-100 text-amber-800',
  PARTIALLY_DELIVERED: 'bg-amber-100 text-amber-800',
  DELIVERED: 'bg-green-100 text-green-800',
  COMPLETE: 'bg-green-100 text-green-800',
  PARTIAL: 'bg-amber-100 text-amber-800',
  FAILED: 'bg-red-100 text-red-800',
  FAILED_DELIVERY: 'bg-red-100 text-red-800',
  DAMAGED: 'bg-orange-100 text-orange-800',
  REFUSED: 'bg-red-100 text-red-800',
  TRANSFERRED: 'bg-slate-200 text-slate-700',
  PENDING_UPLOAD: 'bg-slate-100 text-slate-700',
  SUBMITTED: 'bg-blue-100 text-blue-800',
  RESUBMITTED: 'bg-indigo-100 text-indigo-800',
  VERIFIED: 'bg-emerald-100 text-emerald-800',
  OPEN: 'bg-red-100 text-red-800',
  INVESTIGATING: 'bg-amber-100 text-amber-800',
  ACTION_TAKEN: 'bg-blue-100 text-blue-800',
  RESOLVED: 'bg-emerald-100 text-emerald-800',
  CLOSED: 'bg-slate-200 text-slate-700',
  REQUESTED: 'bg-amber-100 text-amber-800',
  IN_RETURN_TRANSIT: 'bg-cyan-100 text-cyan-800',
  RETURN_INITIATED: 'bg-orange-100 text-orange-800',
  RETURNED: 'bg-teal-100 text-teal-800',
  RETURNED_DELIVERED: 'bg-emerald-100 text-emerald-800',
  DISBURSED: 'bg-blue-100 text-blue-800',
  REVERSED: 'bg-rose-100 text-rose-800',
  PARTIALLY_SETTLED: 'bg-amber-100 text-amber-800',
  SETTLED: 'bg-emerald-100 text-emerald-800',
  DISPUTED: 'bg-orange-100 text-orange-800',
  FINALIZED: 'bg-blue-100 text-blue-800',
  PARTIALLY_PAID: 'bg-amber-100 text-amber-800',
  PAID: 'bg-emerald-100 text-emerald-800',
  RECORDED: 'bg-slate-100 text-slate-700',
  CLEARED: 'bg-emerald-100 text-emerald-800',
  BOUNCED: 'bg-red-100 text-red-800',
  LOCKED: 'bg-red-100 text-red-800',
  PENDING: 'bg-amber-100 text-amber-800',
  OVERDUE: 'bg-red-100 text-red-800',
  DUE: 'bg-amber-100 text-amber-800',
  UPCOMING: 'bg-sky-100 text-sky-800',
  OK: 'bg-emerald-100 text-emerald-800',
  INSPECTED: 'bg-indigo-100 text-indigo-800',
  IN_PROGRESS: 'bg-blue-100 text-blue-800',
  RELEASED: 'bg-emerald-100 text-emerald-800',
  UNVERIFIED: 'bg-amber-100 text-amber-800',
  INTERNALLY_VERIFIED: 'bg-emerald-100 text-emerald-800',
  EXTERNALLY_VERIFIED: 'bg-green-100 text-green-800',
  QUEUED: 'bg-slate-100 text-slate-700',
  DEAD_LETTER: 'bg-red-100 text-red-800',
  MANUALLY_RECORDED: 'bg-blue-100 text-blue-800',
  HEALTHY: 'bg-emerald-100 text-emerald-800',
  DEGRADED: 'bg-amber-100 text-amber-800',
  UNCONFIGURED: 'bg-slate-100 text-slate-700',
  SUCCESS: 'bg-emerald-100 text-emerald-800',
  REPLAY_REJECTED: 'bg-red-100 text-red-800',
  RATE_LIMITED: 'bg-orange-100 text-orange-800',
  PREVIEWED: 'bg-sky-100 text-sky-800',
  APPLIED: 'bg-emerald-100 text-emerald-800'
};

export function StatusBadge({ status }: { status: string }) {
  const cls = STATUS_STYLES[status] || 'bg-slate-100 text-slate-700';
  return <span className={`badge ${cls}`}>{String(status || '').replaceAll('_', ' ')}</span>;
}

export function fmtDate(value?: string | null) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-IN');
}

export function fmtMoney(value?: string | number | null, currency = 'INR') {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (Number.isNaN(n)) return String(value);
  return `${currency} ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function ActivityTimeline({ activities }: { activities?: Row[] }) {
  if (!activities?.length) return <p className="text-sm text-slate-500">No activity recorded yet.</p>;
  return (
    <div className="space-y-3">
      {activities.map(a => (
        <div key={a.id} className="border-l-2 border-navy-700 pl-3 py-1 text-sm">
          <div className="flex justify-between gap-2">
            <span className="font-semibold text-navy-950">{String(a.action).replaceAll('_', ' ')}</span>
            <span className="text-xs text-slate-500">{new Date(a.createdAt).toLocaleString('en-IN')}</span>
          </div>
          {(a.fromStatus || a.toStatus) && (
            <div className="text-xs text-slate-600 mt-0.5">
              {a.fromStatus ? `${a.fromStatus} → ` : ''}{a.toStatus || ''}
            </div>
          )}
          {a.note && <div className="text-slate-700 mt-0.5">{a.note}</div>}
          {a.actorName && <div className="text-xs text-slate-400">By {a.actorName}</div>}
        </div>
      ))}
    </div>
  );
}
