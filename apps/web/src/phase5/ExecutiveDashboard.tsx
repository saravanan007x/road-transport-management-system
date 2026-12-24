import React, { useEffect, useState } from 'react';
import { AlertOctagon, BarChart3, CheckCircle2, ClipboardCheck, FileWarning, Info, IndianRupee, PackageCheck, Route, ShieldAlert, TrendingUp, Truck, Wrench } from 'lucide-react';
import { api } from '../api';
import { fmtMoney, Me, Row, StatusBadge } from '../phase2/shared';

export function ExecutiveDashboard({
  me,
  company,
  branchId,
  onNavigate
}: {
  me: Me;
  company: Row;
  branchId: string;
  onNavigate: (section: string) => void;
}) {
  const [data, setData] = useState<Row | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [days, setDays] = useState('90');
  const [ownershipType, setOwnershipType] = useState('');
  const [view, setView] = useState('OWNER');
  const [showFormulas, setShowFormulas] = useState(false);

  const load = () => {
    setLoading(true);
    const p = new URLSearchParams();
    const to = new Date();
    const from = new Date(to.getTime() - Number(days) * 86400000);
    p.set('fromDate', from.toISOString());
    p.set('toDate', new Date(to.getTime() + 86400000).toISOString());
    if (branchId) p.set('branchId', branchId);
    if (ownershipType) p.set('ownershipType', ownershipType);
    if (view) p.set('view', view);
    api('/analytics/dashboard?' + p.toString())
      .then(d => { setData(d); setError(''); })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(load, [branchId, days, ownershipType, view]);

  const kpis = data?.kpis;
  const fin = kpis?.financial;
  const charts = data?.charts;
  const queues = data?.approvalQueues;
  const revSeries: Array<{ period: string; invoicedRevenue: number; directCost: number }> = charts?.revenueVsDirectCost || [];
  const maxRev = Math.max(1, ...revSeries.map(r => Math.max(r.invoicedRevenue, r.directCost)));
  const trendSeries: Array<{ period: string; bookings: number; deliveries: number }> = charts?.bookingDeliveryTrend || [];
  const maxTrend = Math.max(1, ...trendSeries.map(r => Math.max(r.bookings, r.deliveries)));

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-end mb-6">
        <div>
          <div className="text-sm text-slate-500">Executive Overview · {company.name || 'Workspace'}</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Good day, {me.name.split(' ')[0]}</h1>
          <p className="text-slate-500 mt-1">Real-time operational, fleet, compliance, and financial analytics from verified database records.</p>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <select aria-label="Dashboard role view" className="field text-sm max-w-44" value={view} onChange={e => setView(e.target.value)}>
            <option value="OWNER">Owner Executive View</option>
            <option value="BRANCH">Branch Manager View</option>
            <option value="TRANSPORT">Transport Ops View</option>
            <option value="MAINTENANCE">Maintenance & Fleet View</option>
            {data?.canViewFinancial && <option value="FINANCE">Finance Manager View</option>}
            <option value="AUDITOR">Auditor View</option>
          </select>
          <select aria-label="Dashboard period" className="field text-sm max-w-40" value={days} onChange={e => setDays(e.target.value)}>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="180">Last 6 months</option>
            <option value="365">Last 12 months</option>
          </select>
          <select aria-label="Vehicle ownership filter" className="field text-sm max-w-40" value={ownershipType} onChange={e => setOwnershipType(e.target.value)}>
            <option value="">All ownership</option>
            <option value="OWNED">Owned fleet</option>
            <option value="HIRED">Hired vehicles</option>
            <option value="LEASED">Leased vehicles</option>
          </select>
          <button type="button" className="btn btn-secondary text-sm" onClick={() => setShowFormulas(!showFormulas)}>
            <Info size={16} /> KPI Formulas
          </button>
          {me.permissions.includes('reports.read') && (
            <button type="button" className="btn btn-primary text-sm" onClick={() => onNavigate('reports_center')}>
              <BarChart3 size={16} /> 32 Reports
            </button>
          )}
        </div>
      </div>

      {error && <div role="alert" className="bg-red-50 text-red-700 p-3 rounded mb-4">{error}</div>}

      {showFormulas && data?.kpiDefinitions && (
        <div className="card p-5 mb-6 bg-slate-50 border-blue-200">
          <h2 className="font-bold text-navy-950 mb-3">Documented KPI Calculation Methodology & Exclusions</h2>
          <dl className="grid md:grid-cols-2 gap-3 text-xs">
            {Object.entries(data.kpiDefinitions).map(([k, v]) => (
              <div key={k} className="bg-white rounded p-3 border">
                <dt className="font-semibold text-navy-900 uppercase tracking-wide">{k}</dt>
                <dd className="text-slate-600 mt-1">{String(v)}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {loading ? (
        <div className="card p-12 text-center text-slate-500">Loading verified workspace analytics…</div>
      ) : data?.isEmptyWorkspace ? (
        <div className="card p-8 mb-6 border-dashed border-2 border-slate-300 text-center">
          <div className="mx-auto w-14 h-14 rounded-full bg-blue-50 text-navy-700 flex items-center justify-center mb-4">
            <Truck size={26} />
          </div>
          <h2 className="text-xl font-bold text-navy-950">Welcome to {company.name || 'Web D3 Transport ERP'}</h2>
          <p className="text-slate-500 max-w-xl mx-auto mt-2 text-sm">
            Your workspace currently has no operational transactions. Dashboards and financial KPIs will automatically populate from genuine records as you set up branches, customers, fleet vehicles, bookings, trips, and invoices.
          </p>
          <div className="flex flex-wrap justify-center gap-3 mt-5">
            {me.permissions.includes('branches.read') && <button className="btn btn-primary text-sm" onClick={() => onNavigate('branches')}>1. Setup Branches</button>}
            {me.permissions.includes('customers.read') && <button className="btn btn-secondary text-sm" onClick={() => onNavigate('customers')}>2. Add Customers</button>}
            {me.permissions.includes('vehicles.read') && <button className="btn btn-secondary text-sm" onClick={() => onNavigate('vehicles')}>3. Register Fleet</button>}
            {me.permissions.includes('enquiries.read') && <button className="btn btn-secondary text-sm" onClick={() => onNavigate('enquiries')}>4. Create Enquiry</button>}
          </div>
        </div>
      ) : null}

      {kpis && (
        <>
          {/* Primary Operations & Fleet KPI Row */}
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-3">Operations, Sales & Fleet Performance</h2>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
            <button onClick={() => onNavigate('enquiries')} className="card p-5 text-left hover:border-blue-300 transition">
              <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Enquiry Conversion</span><ClipboardCheck size={18} className="text-navy-700" /></div>
              <div className="text-2xl font-bold text-navy-950 mt-2">{kpis.enquiryConversion.conversionRatePct != null ? `${kpis.enquiryConversion.conversionRatePct}%` : 'N/A'}</div>
              <div className="text-xs text-slate-500 mt-1">{kpis.enquiryConversion.convertedCount} converted / {kpis.enquiryConversion.eligibleEnquiries} eligible</div>
            </button>
            <button onClick={() => onNavigate('bookings')} className="card p-5 text-left hover:border-blue-300 transition">
              <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Confirmed Bookings</span><PackageCheck size={18} className="text-navy-700" /></div>
              <div className="text-2xl font-bold text-navy-950 mt-2">{kpis.confirmedBookings}</div>
              <div className="text-xs text-slate-500 mt-1">{kpis.unallocatedConsignments} unallocated consignments</div>
            </button>
            <button onClick={() => onNavigate('trip_planning')} className="card p-5 text-left hover:border-blue-300 transition">
              <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Active / Completed Trips</span><Route size={18} className="text-navy-700" /></div>
              <div className="text-2xl font-bold text-navy-950 mt-2">{kpis.activeTrips} <span className="text-base font-normal text-slate-400">/ {kpis.completedTrips}</span></div>
              <div className="text-xs text-slate-500 mt-1">{kpis.delayedTrips} delayed · {kpis.pendingPodDocuments} pending PODs</div>
            </button>
            <button onClick={() => onNavigate('delivery_management')} className="card p-5 text-left hover:border-blue-300 transition">
              <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">On-Time Delivery</span><CheckCircle2 size={18} className="text-emerald-700" /></div>
              <div className="text-2xl font-bold text-navy-950 mt-2">{kpis.onTimeDelivery.onTimePct != null ? `${kpis.onTimeDelivery.onTimePct}%` : 'N/A'}</div>
              <div className="text-xs text-slate-500 mt-1">{kpis.onTimeDelivery.onTimeCount}/{kpis.onTimeDelivery.evaluatedCount} timed ({kpis.onTimeDelivery.excludedMissingTimestampCount} excluded)</div>
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
            <button onClick={() => onNavigate('vehicles')} className="card p-5 text-left hover:border-blue-300 transition">
              <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Fleet Utilization</span><Truck size={18} className="text-navy-700" /></div>
              <div className="text-2xl font-bold text-navy-950 mt-2">{kpis.fleetUtilization.utilizationPct != null ? `${kpis.fleetUtilization.utilizationPct}%` : 'N/A'}</div>
              <div className="text-xs text-slate-500 mt-1">{kpis.fleetUtilization.utilizedVehicleDays} / {kpis.fleetUtilization.availableVehicleDays} avail. vehicle-days</div>
            </button>
            <button onClick={() => onNavigate('vehicle_maintenance')} className="card p-5 text-left hover:border-blue-300 transition">
              <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Fleet Availability</span><Wrench size={18} className="text-amber-700" /></div>
              <div className="text-2xl font-bold text-navy-950 mt-2">{kpis.availableVehicles} avail · {kpis.vehiclesUnderMaintenance} maint</div>
              <div className="text-xs text-slate-500 mt-1">{kpis.overdueMaintenanceCount} overdue maintenance schedule(s)</div>
            </button>
            <button onClick={() => onNavigate('fleet_compliance')} className="card p-5 text-left hover:border-blue-300 transition">
              <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Compliance Alerts (30d)</span><ShieldAlert size={18} className="text-rose-700" /></div>
              <div className="text-2xl font-bold text-navy-950 mt-2">{kpis.expiringDocumentsCount}</div>
              <div className="text-xs text-slate-500 mt-1">Documents expiring or expired</div>
            </button>
            <button onClick={() => onNavigate('incidents_returns')} className="card p-5 text-left hover:border-blue-300 transition">
              <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Open Exceptions</span><AlertOctagon size={18} className="text-red-700" /></div>
              <div className="text-2xl font-bold text-navy-950 mt-2">{kpis.openIncidentsCount}</div>
              <div className="text-xs text-slate-500 mt-1">Active operational incidents</div>
            </button>
          </div>

          {/* Financial KPI Row (Strictly Permission-Gated) */}
          {data.canViewFinancial && fin && (
            <>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-3">Financial Performance & Working Capital (Pre-Tax Revenue vs Cash Collected)</h2>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
                <button onClick={() => onNavigate('freight_invoices')} className="card p-5 text-left hover:border-blue-300 transition">
                  <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Invoiced Revenue (Pre-Tax)</span><IndianRupee size={18} className="text-emerald-700" /></div>
                  <div className="text-2xl font-bold text-navy-950 mt-2">{fmtMoney(fin.invoicedPreTaxRevenue)}</div>
                  <div className="text-xs text-slate-500 mt-1">Cash Collected: {fmtMoney(fin.cashCollected)}</div>
                </button>
                <button onClick={() => onNavigate('trip_expenses')} className="card p-5 text-left hover:border-blue-300 transition">
                  <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Approved Operating Costs</span><TrendingUp size={18} className="text-amber-700" /></div>
                  <div className="text-2xl font-bold text-navy-950 mt-2">{fmtMoney(Number(fin.approvedDirectExpenses) + Number(fin.approvedHireCosts) + Number(fin.approvedMaintenanceCosts))}</div>
                  <div className="text-xs text-slate-500 mt-1">Direct: {fmtMoney(fin.approvedDirectExpenses)} · Hire: {fmtMoney(fin.approvedHireCosts)} · Est: {fmtMoney(fin.estimatedTripExpenses)}</div>
                </button>
                <button onClick={() => onNavigate('trip_profitability')} className="card p-5 text-left hover:border-blue-300 transition">
                  <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Trip Contribution</span><BarChart3 size={18} className="text-navy-700" /></div>
                  <div className="text-2xl font-bold text-navy-950 mt-2">{fmtMoney(fin.tripContribution)}</div>
                  <div className="text-xs text-slate-500 mt-1">Margin: {fin.contributionMarginPct != null ? `${fin.contributionMarginPct}%` : 'N/A'} · Excludes corp. overhead</div>
                </button>
                <button onClick={() => onNavigate('receivables')} className="card p-5 text-left hover:border-blue-300 transition">
                  <div className="flex justify-between items-start"><span className="text-xs font-medium text-slate-500">Receivables / Payables</span><FileWarning size={18} className="text-indigo-700" /></div>
                  <div className="text-2xl font-bold text-navy-950 mt-2">{fmtMoney(fin.outstandingReceivables)}</div>
                  <div className="text-xs text-slate-500 mt-1">Payables: {fmtMoney(fin.outstandingPayables)} · Driver Adv: {fmtMoney(fin.outstandingDriverAdvances)}</div>
                </button>
              </div>
            </>
          )}

          {/* Charts & Operational Tables */}
          <div className="grid lg:grid-cols-2 gap-5 mb-6">
            {data.canViewFinancial && (
              <div className="card p-6">
                <h3 className="font-bold text-navy-950 mb-1">Invoiced Revenue vs Approved Direct Cost</h3>
                <p className="text-xs text-slate-500 mb-4">Monthly pre-tax comparison from finalized invoices and approved actual expenses.</p>
                {revSeries.length === 0 ? (
                  <p className="text-sm text-slate-400 py-6 text-center">No finalized invoices or approved expenses in this period.</p>
                ) : (
                  <div className="space-y-3">
                    {revSeries.map(r => (
                      <div key={r.period} className="text-xs">
                        <div className="flex justify-between mb-1 font-medium">
                          <span>{r.period}</span>
                          <span>Rev {fmtMoney(r.invoicedRevenue)} · Cost {fmtMoney(r.directCost)}</span>
                        </div>
                        <div className="space-y-1">
                          <div className="h-2.5 bg-slate-100 rounded overflow-hidden"><div className="h-full bg-navy-800 rounded" style={{ width: `${Math.max(2, (r.invoicedRevenue / maxRev) * 100)}%` }} /></div>
                          <div className="h-2.5 bg-slate-100 rounded overflow-hidden"><div className="h-full bg-amber-500 rounded" style={{ width: `${Math.max(2, (r.directCost / maxRev) * 100)}%` }} /></div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="card p-6">
              <h3 className="font-bold text-navy-950 mb-1">Booking & Delivery Activity Trend</h3>
              <p className="text-xs text-slate-500 mb-4">Monthly bookings created vs delivery attempts recorded.</p>
              {trendSeries.length === 0 ? (
                <p className="text-sm text-slate-400 py-6 text-center">No bookings or deliveries recorded in this period.</p>
              ) : (
                <div className="space-y-3">
                  {trendSeries.map(r => (
                    <div key={r.period} className="text-xs">
                      <div className="flex justify-between mb-1 font-medium">
                        <span>{r.period}</span>
                        <span>{r.bookings} bookings · {r.deliveries} deliveries</span>
                      </div>
                      <div className="flex gap-2 items-center">
                        <div className="flex-1 h-2.5 bg-slate-100 rounded overflow-hidden"><div className="h-full bg-blue-600 rounded" style={{ width: `${Math.max(3, (r.bookings / maxTrend) * 100)}%` }} /></div>
                        <div className="flex-1 h-2.5 bg-slate-100 rounded overflow-hidden"><div className="h-full bg-emerald-600 rounded" style={{ width: `${Math.max(3, (r.deliveries / maxTrend) * 100)}%` }} /></div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="grid lg:grid-cols-3 gap-5">
            {/* Top Routes */}
            <div className="card p-6">
              <h3 className="font-bold text-navy-950 mb-3">High-Volume Routes</h3>
              {(charts?.topRoutes || []).length === 0 ? (
                <p className="text-sm text-slate-400">No trips recorded in selected range.</p>
              ) : (
                <div className="divide-y text-sm">
                  {charts.topRoutes.map((rt: Row) => (
                    <div key={rt.route} className="py-2.5 flex justify-between items-center">
                      <div>
                        <div className="font-medium text-navy-950">{rt.route}</div>
                        <div className="text-xs text-slate-500">{rt.completed} completed · {rt.delayed} delayed</div>
                      </div>
                      <span className="font-bold text-navy-800">{rt.trips} trips</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Receivables Aging or Fleet Status */}
            {data.canViewFinancial && charts?.receivablesAging ? (
              <div className="card p-6">
                <div className="flex justify-between items-center mb-3">
                  <h3 className="font-bold text-navy-950">Receivables Aging</h3>
                  <button className="text-xs text-navy-700 font-semibold" onClick={() => onNavigate('receivables')}>View Register</button>
                </div>
                <dl className="divide-y text-sm">
                  {[['Current', charts.receivablesAging.current], ['1–30 Days Overdue', charts.receivablesAging.days1To30], ['31–60 Days Overdue', charts.receivablesAging.days31To60], ['61–90 Days Overdue', charts.receivablesAging.days61To90], ['90+ Days Overdue', charts.receivablesAging.days90Plus]].map(([lbl, val]) => (
                    <div key={String(lbl)} className="py-2.5 flex justify-between"><dt className="text-slate-600">{lbl}</dt><dd className="font-semibold">{fmtMoney(val)}</dd></div>
                  ))}
                </dl>
              </div>
            ) : (
              <div className="card p-6">
                <h3 className="font-bold text-navy-950 mb-3">Fleet Status Breakdown</h3>
                <div className="space-y-2 text-sm">
                  {(charts?.fleetStatusBreakdown || []).map((f: Row) => (
                    <div key={f.status} className="flex justify-between items-center py-1.5 border-b last:border-0">
                      <StatusBadge status={f.status} />
                      <span className="font-bold">{f.count} vehicles</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Actionable Approval Queues */}
            <div className="card p-6">
              <h3 className="font-bold text-navy-950 mb-3">Actionable Approval Queues</h3>
              <div className="divide-y text-sm">
                <button onClick={() => onNavigate('quotations')} className="w-full py-2.5 flex justify-between hover:text-navy-700"><span>Quotations Pending Approval</span><strong>{queues?.pendingQuotations ?? 0}</strong></button>
                <button onClick={() => onNavigate('vehicle_maintenance')} className="w-full py-2.5 flex justify-between hover:text-navy-700"><span>Maintenance Work Orders Pending</span><strong>{queues?.pendingMaintenanceApprovals ?? 0}</strong></button>
                <button onClick={() => onNavigate('proof_of_delivery')} className="w-full py-2.5 flex justify-between hover:text-navy-700"><span>Pending POD Verifications</span><strong>{queues?.pendingPodVerifications ?? 0}</strong></button>
                {data.canViewFinancial && (
                  <>
                    <button onClick={() => onNavigate('trip_expenses')} className="w-full py-2.5 flex justify-between hover:text-navy-700"><span>Trip Expenses Submitted</span><strong>{queues?.pendingExpenseApprovals ?? 0}</strong></button>
                    <button onClick={() => onNavigate('driver_advances')} className="w-full py-2.5 flex justify-between hover:text-navy-700"><span>Driver Advances Requested</span><strong>{queues?.pendingDriverAdvances ?? 0}</strong></button>
                    <button onClick={() => onNavigate('vendor_bills')} className="w-full py-2.5 flex justify-between hover:text-navy-700"><span>Draft Vendor Bills</span><strong>{queues?.pendingVendorBills ?? 0}</strong></button>
                  </>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
