import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, CheckCircle2, FileText, IndianRupee, Package, Truck } from 'lucide-react';
import { customerApi } from '../api';

export function DashboardPage({ me }: { me: any }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const { data, isLoading, error } = useQuery({
    queryKey: ['customer-dashboard', from, to],
    queryFn: () => {
      const p = new URLSearchParams();
      if (from) p.set('from', new Date(from + 'T00:00:00.000Z').toISOString());
      if (to) p.set('to', new Date(to + 'T23:59:59.999Z').toISOString());
      return customerApi(`/customer-portal/dashboard?${p.toString()}`);
    }
  });

  if (isLoading) return <div className="card p-10 text-center text-slate-500">Loading customer dashboard…</div>;
  if (error) return <div role="alert" className="bg-red-50 text-red-700 p-4 rounded-xl">{(error as Error).message}</div>;

  const k = data.kpis;
  const distEntries = Object.entries(data.statusDistribution || {}) as Array<[string, number]>;
  const maxDist = Math.max(1, ...distEntries.map(([, v]) => v));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between items-end gap-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-brand-700">{me.customer.displayName}</div>
          <h1 className="text-2xl font-bold text-slate-900 mt-0.5">Transportation Overview</h1>
          <p className="text-sm text-slate-500">Live operational summary from {me.company?.name || 'your transport provider'}.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="From date" type="date" className="field max-w-40" value={from} onChange={e => setFrom(e.target.value)} />
          <input aria-label="To date" type="date" className="field max-w-40" value={to} onChange={e => setTo(e.target.value)} />
          {me.permissions.includes('customer_portal.enquiries') && <Link to="/quotations" className="btn btn-secondary">Request Quotation</Link>}
          {me.permissions.includes('customer_portal.bookings') && <Link to="/bookings" className="btn btn-primary">New Booking</Link>}
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card p-4">
          <div className="text-xs text-slate-500 flex items-center justify-between">Active Shipments <Truck size={16} className="text-brand-700" /></div>
          <div className="text-2xl font-bold text-slate-900 mt-2">{k.activeShipments}</div>
          <div className="text-xs text-slate-500 mt-1">{k.inTransitShipments} in transit · {k.delayedShipments} delayed</div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-slate-500 flex items-center justify-between">Available Quotations <FileText size={16} className="text-brand-700" /></div>
          <div className="text-2xl font-bold text-slate-900 mt-2">{k.availableQuotations}</div>
          <div className="text-xs text-slate-500 mt-1">{k.totalEnquiries} enquiries submitted</div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-slate-500 flex items-center justify-between">Confirmed Bookings <Package size={16} className="text-brand-700" /></div>
          <div className="text-2xl font-bold text-slate-900 mt-2">{k.confirmedBookings}</div>
          <div className="text-xs text-slate-500 mt-1">{k.submittedBookingRequests} awaiting office review</div>
        </div>
        <div className="card p-4">
          <div className="text-xs text-slate-500 flex items-center justify-between">Delivered &amp; PODs <CheckCircle2 size={16} className="text-emerald-600" /></div>
          <div className="text-2xl font-bold text-slate-900 mt-2">{k.deliveredShipments}</div>
          <div className="text-xs text-slate-500 mt-1">{k.verifiedPods} verified PODs · {k.openSupportTickets} open tickets</div>
        </div>
      </div>

      {data.financial && (
        <div className="card p-5 border-l-4 border-l-brand-700 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-brand-50 text-brand-700 flex items-center justify-center"><IndianRupee size={20} /></div>
            <div>
              <div className="text-xs font-semibold text-slate-500 uppercase">Customer Billing Summary</div>
              <div className="text-xl font-bold text-slate-900">INR {data.financial.totalOutstandingAmount} <span className="text-sm font-normal text-slate-500">outstanding across {data.financial.outstandingInvoiceCount} invoice(s)</span></div>
              <div className="text-xs text-slate-500">Overdue: INR {data.financial.overdueAmount} ({data.financial.overdueInvoiceCount}) · Pending payment verifications: {data.financial.pendingPaymentReports}</div>
            </div>
          </div>
          <Link to="/finance" className="btn btn-secondary text-xs">View Invoices &amp; Statement <ArrowRight size={14} /></Link>
        </div>
      )}

      <div className="grid lg:grid-cols-3 gap-6">
        <div className="card p-5 lg:col-span-2">
          <div className="flex justify-between items-center mb-4">
            <h2 className="font-bold text-slate-900">Recent Shipments</h2>
            <Link to="/shipments" className="text-xs font-semibold text-brand-700 hover:underline">Track all</Link>
          </div>
          {(data.recentShipments || []).length === 0 ? (
            <div className="py-10 text-center text-slate-500 text-sm">
              <AlertCircle size={24} className="mx-auto mb-2 text-slate-400" />
              No shipments recorded for this organization yet. Submit a freight enquiry or booking request to get started.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500 border-b">
                  <tr><th className="py-2">Consignment</th><th>Route</th><th>Status</th><th>POD</th></tr>
                </thead>
                <tbody>
                  {data.recentShipments.map((s: any) => (
                    <tr key={s.id} className="border-b last:border-0">
                      <td className="py-2.5 font-semibold text-slate-900">{s.consignmentNumber}</td>
                      <td className="py-2.5">{s.originCity} → {s.destinationCity}</td>
                      <td className="py-2.5"><span className="badge bg-slate-100 text-slate-700">{s.status}</span></td>
                      <td className="py-2.5">{s.podVerified ? <span className="badge bg-emerald-100 text-emerald-800">Verified</span> : <span className="text-xs text-slate-400">Pending</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card p-5">
          <h2 className="font-bold text-slate-900 mb-4">Shipment Status Distribution</h2>
          {distEntries.length === 0 ? (
            <p className="text-sm text-slate-500 py-8 text-center">No shipment activity in selected range.</p>
          ) : (
            <div className="space-y-3">
              {distEntries.map(([st, cnt]) => (
                <div key={st}>
                  <div className="flex justify-between text-xs mb-1"><span className="font-medium text-slate-700">{st}</span><span className="text-slate-500">{cnt}</span></div>
                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div className="h-full bg-brand-600 rounded-full" style={{ width: `${Math.round((cnt / maxDist) * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
