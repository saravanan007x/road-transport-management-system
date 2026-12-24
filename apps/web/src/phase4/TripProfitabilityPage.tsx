import React, { useEffect, useState } from 'react';
import { BarChart3, CheckCircle2 } from 'lucide-react';
import { api } from '../api';
import { fmtMoney, Me, Row, StatusBadge } from '../phase2/shared';

export function TripProfitabilityPage({ me, branchId }: { me: Me; branchId: string }) {
  const [trips, setTrips] = useState<Row[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [method, setMethod] = useState<'WEIGHT' | 'PACKAGES' | 'REVENUE'>('WEIGHT');
  const [summary, setSummary] = useState<Row | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const canClose = me.permissions.includes('trips.financial_close');

  useEffect(() => {
    api(`/trips?limit=100${branchId ? '&branchId=' + branchId : ''}`)
      .then(d => {
        const list = d.items || [];
        setTrips(list);
        if (list.length && !selectedId) setSelectedId(list[0].id);
      })
      .catch(e => setError(e.message));
  }, [branchId]);

  const loadSummary = () => {
    if (!selectedId) { setSummary(null); return; }
    api(`/finance/trips/${selectedId}/summary?method=${method}`)
      .then(d => { setSummary(d); setError(''); })
      .catch(e => setError(e.message));
  };

  useEffect(loadSummary, [selectedId, method]);

  async function closeTrip() {
    if (!selectedId || !confirm('Close this trip financially? All expenses must be approved or rejected first.')) return;
    try {
      await api(`/finance/trips/${selectedId}/close`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `ui-finclose-${selectedId}` },
        body: JSON.stringify({ ptlAllocationMethod: method, notes: 'Closed via Trip Profitability review' })
      });
      setNotice('Trip financially closed');
      loadSummary();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="mb-6">
        <div className="text-sm text-slate-500">Finance & Accounts / Trip Profitability</div>
        <h1 className="text-3xl font-bold text-navy-950 mt-1">Trip Financial Summary & Profitability</h1>
        <p className="text-slate-500 mt-1">Genuine revenue, operating expenses, hired-vehicle costs, driver advances/settlements, and PTL cost allocations without double counting.</p>
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card p-4 mb-5 flex flex-wrap gap-3 items-center">
        <select aria-label="Select trip" className="field max-w-md" value={selectedId} onChange={e => setSelectedId(e.target.value)}>
          <option value="">Select trip…</option>
          {trips.map(t => <option key={t.id} value={t.id}>{t.tripNumber} · {t.originCity} → {t.destinationCity} ({t.status})</option>)}
        </select>
        <select aria-label="PTL allocation method" className="field max-w-48" value={method} onChange={e => setMethod(e.target.value as any)}>
          <option value="WEIGHT">PTL Allocation: By Weight</option>
          <option value="PACKAGES">PTL Allocation: By Packages</option>
          <option value="REVENUE">PTL Allocation: By Revenue</option>
        </select>
        {canClose && summary && summary.financialSettlementStatus !== 'CLOSED' && (
          <button className="btn btn-primary text-sm ml-auto" onClick={closeTrip}><CheckCircle2 size={16} /> Close Trip Financially</button>
        )}
      </div>

      {!summary ? (
        <div className="card p-12 text-center"><div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><BarChart3 size={22} /></div><div className="font-semibold">Select a trip to inspect its financial summary</div></div>
      ) : (
        <div className="space-y-5">
          <div className={`p-4 rounded border text-sm ${summary.isFinalProfit ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
            <strong>{summary.isFinalProfit ? 'Finalized Profitability' : 'Provisional Profitability'}:</strong> {summary.profitabilityNote} · Operational: <StatusBadge status={summary.operationalStatus} /> · Financial: <StatusBadge status={summary.financialSettlementStatus} />
          </div>

          <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="card p-5">
              <div className="text-xs text-slate-500">Recognized Operating Revenue (Excl. Tax)</div>
              <div className="text-2xl font-bold text-navy-950 mt-1">{fmtMoney(summary.revenue.recognizedOperatingRevenue)}</div>
              <div className="text-xs text-slate-500 mt-2">Invoiced: {fmtMoney(summary.revenue.invoicedPreTaxRevenue)} · Received: {fmtMoney(summary.revenue.receivedCustomerPayments)}</div>
            </div>
            <div className="card p-5">
              <div className="text-xs text-slate-500">Approved Direct Operating Expenses</div>
              <div className="text-2xl font-bold text-navy-950 mt-1">{fmtMoney(summary.costs.approvedDirectExpensesPreTax)}</div>
              <div className="text-xs text-slate-500 mt-2">Estimated: {fmtMoney(summary.costs.estimatedTripExpenses)} · Pending approvals: {summary.costs.pendingExpenseApprovals}</div>
            </div>
            <div className="card p-5">
              <div className="text-xs text-slate-500">Approved Hired-Vehicle Cost</div>
              <div className="text-2xl font-bold text-navy-950 mt-1">{fmtMoney(summary.costs.approvedHiredVehicleCost)}</div>
              <div className="text-xs text-slate-500 mt-2">Vendor Paid: {fmtMoney(summary.balancesAndSettlements.transporterPaymentsMade)} · Payable: {fmtMoney(summary.balancesAndSettlements.transporterOutstandingPayable)}</div>
            </div>
            <div className="card p-5 bg-navy-950 text-white">
              <div className="text-xs text-blue-200">Trip Contribution & Margin</div>
              <div className="text-2xl font-bold mt-1">{fmtMoney(summary.profitability.tripContribution)}</div>
              <div className="text-xs text-blue-200 mt-2">Margin: {summary.profitability.contributionMarginPct}% (Driver Advances {fmtMoney(summary.balancesAndSettlements.driverAdvancesDisbursed)} tracked separately)</div>
            </div>
          </div>

          {summary.ptlCostAllocations?.length > 0 && (
            <div className="card p-5">
              <h2 className="font-bold text-base mb-3">Consignment Cost Allocation ({summary.ptlAllocationMethod})</h2>
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-3">Consignment #</th><th className="text-right p-3">Share %</th><th className="text-right p-3">Allocated Operating Cost</th></tr></thead>
                <tbody>
                  {summary.ptlCostAllocations.map((a: Row) => (
                    <tr key={a.tripConsignmentId} className="border-t"><td className="p-3 font-semibold">{a.consignmentNumber}</td><td className="p-3 text-right">{a.sharePct}%</td><td className="p-3 text-right font-bold">{fmtMoney(a.allocatedCost)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
