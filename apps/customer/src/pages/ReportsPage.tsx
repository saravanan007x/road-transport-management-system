import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { customerApi, portalDownloadUrl } from '../api';

export function ReportsPage({ me }: { me: any }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['cp-reports'],
    queryFn: () => customerApi('/customer-portal/reports/overview')
  });

  if (isLoading) return <div className="card p-10 text-center text-slate-500">Loading analytics…</div>;
  if (error) return <div role="alert" className="bg-red-50 text-red-700 p-4 rounded-xl">{(error as Error).message}</div>;

  const canFinance = me.permissions.includes('customer_portal.finance');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Customer Reports &amp; Analytics</h1>
          <p className="text-sm text-slate-500">Reconciled shipment volumes, route performance, on-time delivery, and downloadable registers.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a className="btn btn-secondary text-xs" href={portalDownloadUrl('/customer-portal/reports/shipments/export?format=csv')} target="_blank" rel="noreferrer"><Download size={14} /> Shipments CSV</a>
          <a className="btn btn-secondary text-xs" href={portalDownloadUrl('/customer-portal/reports/shipments/export?format=pdf')} target="_blank" rel="noreferrer"><Download size={14} /> Shipments PDF</a>
          {canFinance && <a className="btn btn-primary text-xs" href={portalDownloadUrl('/customer-portal/reports/outstanding_invoices/export?format=csv')} target="_blank" rel="noreferrer"><Download size={14} /> Outstanding Invoices CSV</a>}
        </div>
      </div>

      <div className="grid sm:grid-cols-3 gap-4">
        <div className="card p-4">
          <div className="text-xs text-slate-500">Total Shipments</div>
          <div className="text-2xl font-bold mt-1">{data.totalShipments}</div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-slate-500">On-Time Delivery Rate</div>
          <div className="text-2xl font-bold mt-1">{data.onTimeDelivery.onTimePct != null ? `${data.onTimeDelivery.onTimePct}%` : 'N/A'}</div>
          <div className="text-xs text-slate-500 mt-1">
            Evaluated: {data.onTimeDelivery.evaluatedCount} · Excluded (missing timestamps): {data.onTimeDelivery.excludedMissingDataCount}
          </div>
        </div>
        {data.expenditure && (
          <div className="card p-4">
            <div className="text-xs text-slate-500">Freight Expenditure (Invoiced)</div>
            <div className="text-2xl font-bold mt-1">INR {data.expenditure.totalInvoiced}</div>
            <div className="text-xs text-slate-500 mt-1">Paid: INR {data.expenditure.totalPaid} · Open: INR {data.expenditure.totalOutstanding}</div>
          </div>
        )}
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <div className="card p-5">
          <h2 className="font-bold text-slate-900 mb-3">Monthly Shipment Volumes</h2>
          {(data.monthlyVolumes || []).length === 0 ? <p className="text-sm text-slate-500">No shipment history yet.</p> : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500 border-b"><tr><th className="py-2">Month</th><th>Shipments</th><th>Packages</th><th>Weight (kg)</th></tr></thead>
              <tbody>
                {data.monthlyVolumes.map((m: any) => (
                  <tr key={m.month} className="border-b last:border-0"><td className="py-2 font-medium">{m.month}</td><td>{m.shipments}</td><td>{m.packages}</td><td>{m.weightKg.toFixed(1)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card p-5">
          <h2 className="font-bold text-slate-900 mb-3">Top Routes</h2>
          {(data.routeVolumes || []).length === 0 ? <p className="text-sm text-slate-500">No route data yet.</p> : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500 border-b"><tr><th className="py-2">Route</th><th>Shipments</th><th>Delivered</th></tr></thead>
              <tbody>
                {data.routeVolumes.map((r: any) => (
                  <tr key={r.route} className="border-b last:border-0"><td className="py-2 font-medium">{r.route}</td><td>{r.shipments}</td><td>{r.delivered}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
