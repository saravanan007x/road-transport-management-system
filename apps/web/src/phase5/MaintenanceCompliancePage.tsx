import React, { useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Plus, ShieldCheck, Wrench, X } from 'lucide-react';
import { api } from '../api';
import { fmtDate, fmtMoney, Me, Row, StatusBadge } from '../phase2/shared';

export function MaintenanceCompliancePage({ me, branchId, mode }: { me: Me; branchId: string; mode: 'maintenance' | 'compliance' }) {
  const [tab, setTab] = useState<'work_orders' | 'schedules' | 'workshops' | 'costs'>('work_orders');
  const [workOrders, setWorkOrders] = useState<Row[]>([]);
  const [schedules, setSchedules] = useState<Row[]>([]);
  const [workshops, setWorkshops] = useState<Row[]>([]);
  const [costSummary, setCostSummary] = useState<Row | null>(null);
  const [compDash, setCompDash] = useState<Row | null>(null);
  const [compRules, setCompRules] = useState<Row[]>([]);
  const [branches, setBranches] = useState<Row[]>([]);
  const [vehicles, setVehicles] = useState<Row[]>([]);
  const [modal, setModal] = useState<'' | 'wo' | 'schedule' | 'workshop' | 'rule' | 'complete'>('');
  const [activeWo, setActiveWo] = useState<Row | null>(null);
  const [form, setForm] = useState<Row>({});
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const refresh = () => {
    const bp = branchId ? `?branchId=${branchId}` : '';
    if (mode === 'maintenance') {
      Promise.all([
        api('/maintenance/work-orders' + bp),
        api('/maintenance/schedules'),
        api('/maintenance/workshops'),
        api('/maintenance/reports/summary' + bp),
        api('/branches?limit=100&active=true'),
        api('/vehicles?limit=100&active=true')
      ]).then(([wos, schs, wss, sum, br, veh]) => {
        setWorkOrders(wos);
        setSchedules(schs);
        setWorkshops(wss);
        setCostSummary(sum);
        setBranches(br.items);
        setVehicles(veh.items);
        setError('');
      }).catch(e => setError(e.message));
    } else {
      Promise.all([
        api('/compliance/dashboard' + bp),
        api('/compliance/rules')
      ]).then(([dash, rules]) => {
        setCompDash(dash);
        setCompRules(rules);
        setError('');
      }).catch(e => setError(e.message));
    }
  };

  useEffect(refresh, [mode, branchId]);

  async function createWorkOrder(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/maintenance/work-orders', {
        method: 'POST',
        body: JSON.stringify({
          branchId: form.branchId,
          vehicleId: form.vehicleId,
          workshopId: form.workshopId || null,
          scheduleId: form.scheduleId || null,
          maintenanceType: form.maintenanceType || 'CORRECTIVE',
          priority: form.priority || 'MEDIUM',
          blocksAllocation: form.blocksAllocation !== false,
          problemDescription: form.problemDescription,
          estimatedCost: form.estimatedCost || '0',
          paidBy: form.paidBy || 'COMPANY_BANK'
        })
      });
      setModal('');
      setNotice(`Work order ${row.workOrderNumber} created`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function createSchedule(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await api('/maintenance/schedules', {
        method: 'POST',
        body: JSON.stringify({
          vehicleId: form.vehicleId,
          title: form.title,
          maintenanceType: form.maintenanceType || 'PREVENTIVE',
          intervalDays: form.intervalDays ? Number(form.intervalDays) : null,
          intervalKm: form.intervalKm ? Number(form.intervalKm) : null,
          warningDays: Number(form.warningDays || 7),
          warningKm: Number(form.warningKm || 500),
          nextDueDate: form.nextDueDate ? new Date(`${form.nextDueDate}T00:00:00.000Z`).toISOString() : null,
          nextDueOdometer: form.nextDueOdometer ? Number(form.nextDueOdometer) : null
        })
      });
      setModal('');
      setNotice('Maintenance schedule created');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function createWorkshop(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await api('/maintenance/workshops', {
        method: 'POST',
        body: JSON.stringify({ code: form.code, name: form.name, category: form.category || 'LOCAL_WORKSHOP', phone: form.phone || null, address: form.address || null })
      });
      setModal('');
      setNotice('Workshop created');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function createRule(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await api('/compliance/rules', {
        method: 'POST',
        body: JSON.stringify({
          documentType: form.documentType,
          entityScope: form.entityScope || 'VEHICLE',
          ownershipTypes: form.ownershipType ? [form.ownershipType] : [],
          reminderDays: Number(form.reminderDays || 30),
          mandatory: true,
          blockOnMissing: Boolean(form.blockOnMissing),
          blockOnExpired: form.blockOnExpired !== false,
          blockOnUnverified: Boolean(form.blockOnUnverified)
        })
      });
      setModal('');
      setNotice('Compliance rule saved');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function woAction(id: string, action: string, body?: object) {
    setError('');
    try {
      await api(`/maintenance/work-orders/${id}/${action}`, { method: action === 'post-expense' ? 'POST' : 'PATCH', body: body ? JSON.stringify(body) : undefined });
      setNotice(`Work order ${action.replace('-', ' ')} completed`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function completeWoSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWo) return;
    const items = form.partName
      ? [{ itemType: form.itemType || 'SPARE_PART', partName: form.partName, serialNumber: form.serialNumber || null, quantity: form.partQty || '1', unitCost: form.partCost || '0' }]
      : [];
    await woAction(activeWo.id, 'complete', {
      actualLabourCost: form.actualLabourCost || '0',
      taxAmount: form.taxAmount || '0',
      odometerAtService: form.odometerAtService ? Number(form.odometerAtService) : null,
      vendorInvoiceRef: form.vendorInvoiceRef || null,
      items
    });
    setModal('');
    setActiveWo(null);
  }

  async function verifyDoc(docId: string, status: 'INTERNALLY_VERIFIED' | 'REJECTED') {
    setError('');
    try {
      await api(`/documents/${docId}/verify`, { method: 'PATCH', body: JSON.stringify({ verificationStatus: status, verificationSource: 'INTERNAL' }) });
      setNotice(`Compliance document marked ${status}`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  if (mode === 'compliance') {
    const s = compDash?.summary;
    return (
      <>
        <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
          <div>
            <div className="text-sm text-slate-500">Fleet & Compliance / Fleet Compliance</div>
            <h1 className="text-3xl font-bold text-navy-950 mt-1">Fleet Compliance</h1>
            <p className="text-slate-500 mt-1">Configurable compliance applicability rules, document verification queue, and vehicle allocation blocks.</p>
          </div>
          {me.permissions.includes('compliance.write') && (
            <button className="btn btn-primary" onClick={() => { setForm({ entityScope: 'VEHICLE', reminderDays: 30, blockOnExpired: true }); setModal('rule'); }}>
              <Plus size={18} /> Add Compliance Rule
            </button>
          )}
        </div>

        {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
        {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

        {s && (
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 mb-6">
            {[['Expiring Docs', s.expiringDocumentsCount], ['Overdue Renewals', s.overdueRenewalsCount], ['Blocked Vehicles', s.blockedVehiclesCount], ['Expired Licences', s.expiredDriverLicencesCount], ['Pending Verification', s.pendingVerificationCount], ['Upcoming Maint.', s.upcomingMaintenanceCount]].map(([lbl, val]) => (
              <div key={String(lbl)} className="card p-4"><div className="text-xs text-slate-500">{lbl}</div><div className="text-2xl font-bold text-navy-950 mt-1">{val}</div></div>
            ))}
          </div>
        )}

        <div className="grid lg:grid-cols-2 gap-5 mb-6">
          <div className="card p-5">
            <h2 className="font-bold text-lg mb-3 flex items-center gap-2"><ShieldCheck size={18} className="text-navy-700" /> Blocked Vehicles (Compliance / Maintenance)</h2>
            {(compDash?.blockedVehicles || []).length === 0 ? <p className="text-sm text-slate-500">No vehicles currently blocked.</p> : (
              <div className="divide-y text-sm">
                {(compDash?.blockedVehicles || []).map((v: Row) => (
                  <div key={v.id} className="py-3">
                    <div className="font-semibold">{v.registrationNumber} <span className="text-xs text-slate-400">({v.ownershipType})</span></div>
                    <div className="text-xs text-red-700 mt-1">{(v.reasons || []).join('; ')}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card p-5">
            <h2 className="font-bold text-lg mb-3">Pending Document Verification Queue</h2>
            {(compDash?.pendingVerifications || []).length === 0 ? <p className="text-sm text-slate-500">No unverified compliance documents.</p> : (
              <div className="divide-y text-sm">
                {(compDash?.pendingVerifications || []).map((d: Row) => (
                  <div key={d.id} className="py-3 flex justify-between items-center gap-2">
                    <div>
                      <div className="font-semibold">{d.type} · {d.vehicle?.registrationNumber || d.driver?.name || d.originalName}</div>
                      <div className="text-xs text-slate-500">Expires: {fmtDate(d.expiryDate)} · Scan: {d.scanStatus}</div>
                    </div>
                    {me.permissions.includes('compliance.verify') && (
                      <div className="flex gap-2">
                        <button className="text-emerald-700 font-semibold text-xs" onClick={() => verifyDoc(d.id, 'INTERNALLY_VERIFIED')}>Verify</button>
                        <button className="text-red-700 font-semibold text-xs" onClick={() => verifyDoc(d.id, 'REJECTED')}>Reject</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="card overflow-hidden">
          <div className="p-4 border-b font-bold">Configured Compliance Applicability Rules</div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Document Type</th><th className="text-left p-4">Scope</th><th className="text-left p-4">Ownerships</th><th className="text-left p-4">Reminder</th><th className="text-left p-4">Allocation Blocking</th></tr></thead>
              <tbody>
                {compRules.length === 0 ? <tr><td colSpan={5} className="p-8 text-center text-slate-400">No custom compliance rules yet. Expired latest documents still block allocation by default.</td></tr> : compRules.map(r => (
                  <tr key={r.id} className="border-t">
                    <td className="p-4 font-semibold">{r.documentType}</td>
                    <td className="p-4">{r.entityScope}</td>
                    <td className="p-4">{r.ownershipTypes?.length ? r.ownershipTypes.join(', ') : 'All'}</td>
                    <td className="p-4">{r.reminderDays} days</td>
                    <td className="p-4 text-xs">{[r.blockOnMissing && 'Missing', r.blockOnExpired && 'Expired', r.blockOnUnverified && 'Unverified'].filter(Boolean).join(', ') || 'Warning Only'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {modal === 'rule' && (
          <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setModal(''); }}>
            <form onSubmit={createRule} className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 space-y-4">
              <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">Add Compliance Rule</h2><button type="button" onClick={() => setModal('')}><X size={20} /></button></div>
              <label className="block text-sm font-medium">Document Type *<input required className="field mt-1" placeholder="e.g. INSURANCE, FITNESS, PUC, PERMIT" value={form.documentType || ''} onChange={e => setForm({ ...form, documentType: e.target.value })} /></label>
              <label className="block text-sm font-medium">Entity Scope *<select className="field mt-1" value={form.entityScope} onChange={e => setForm({ ...form, entityScope: e.target.value })}><option value="VEHICLE">Vehicle</option><option value="DRIVER">Driver</option></select></label>
              <label className="block text-sm font-medium">Ownership Applicability<select className="field mt-1" value={form.ownershipType || ''} onChange={e => setForm({ ...form, ownershipType: e.target.value })}><option value="">All ownership types</option><option value="OWNED">OWNED</option><option value="ATTACHED">ATTACHED</option><option value="HIRED">HIRED</option><option value="LEASED">LEASED</option></select></label>
              <label className="block text-sm font-medium">Reminder Lead Days<input type="number" className="field mt-1" value={form.reminderDays ?? 30} onChange={e => setForm({ ...form, reminderDays: e.target.value })} /></label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(form.blockOnMissing)} onChange={e => setForm({ ...form, blockOnMissing: e.target.checked })} /> Block trip allocation if missing</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.blockOnExpired !== false} onChange={e => setForm({ ...form, blockOnExpired: e.target.checked })} /> Block trip allocation if expired</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(form.blockOnUnverified)} onChange={e => setForm({ ...form, blockOnUnverified: e.target.checked })} /> Block trip allocation if unverified</label>
              <div className="flex gap-3 pt-4"><button className="btn btn-primary">Save Rule</button><button type="button" className="btn btn-secondary" onClick={() => setModal('')}>Cancel</button></div>
            </form>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Fleet & Compliance / Vehicle Maintenance</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Vehicle Maintenance</h1>
          <p className="text-slate-500 mt-1">Preventive schedules, repair work orders, workshop expenses, downtime tracking, and allocation blocks.</p>
        </div>
        {me.permissions.includes('maintenance.write') && (
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-primary" onClick={() => { setForm({ branchId: branchId || branches[0]?.id || '', vehicleId: vehicles[0]?.id || '', maintenanceType: 'CORRECTIVE', priority: 'MEDIUM', blocksAllocation: true }); setModal('wo'); }}>
              <Plus size={18} /> New Work Order
            </button>
            <button className="btn btn-secondary" onClick={() => { setForm({ vehicleId: vehicles[0]?.id || '', maintenanceType: 'PREVENTIVE', warningDays: 7, warningKm: 500 }); setModal('schedule'); }}>
              <Calendar size={16} /> Add Schedule
            </button>
            <button className="btn btn-secondary" onClick={() => { setForm({ category: 'LOCAL_WORKSHOP' }); setModal('workshop'); }}>
              <Wrench size={16} /> Add Workshop
            </button>
          </div>
        )}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="flex gap-2 mb-4 border-b pb-2 overflow-x-auto">
        {[['work_orders', `Work Orders (${workOrders.length})`], ['schedules', `Schedules (${schedules.length})`], ['workshops', `Workshops (${workshops.length})`], ['costs', 'Downtime & Vehicle Costs']].map(([k, lbl]) => (
          <button key={k} className={`px-3 py-1.5 rounded text-sm font-medium ${tab === k ? 'bg-navy-900 text-white' : 'bg-slate-100 text-slate-700'}`} onClick={() => setTab(k as any)}>{lbl}</button>
        ))}
      </div>

      {tab === 'work_orders' && (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">WO #</th><th className="text-left p-4">Vehicle</th><th className="text-left p-4">Type / Problem</th><th className="text-left p-4">Est / Actual</th><th className="text-left p-4">Status</th><th className="text-right p-4">Actions</th></tr></thead>
            <tbody>
              {workOrders.length === 0 ? <tr><td colSpan={6} className="p-10 text-center text-slate-400">No maintenance work orders yet.</td></tr> : workOrders.map(wo => (
                <tr key={wo.id} className="border-t">
                  <td className="p-4 font-semibold">{wo.workOrderNumber}<div className="text-xs text-slate-400">{fmtDate(wo.reportedAt)}</div></td>
                  <td className="p-4">{wo.vehicle?.registrationNumber}{wo.blocksAllocation && !['RELEASED', 'CANCELLED'].includes(wo.status) && <div className="text-xs text-red-600 font-medium">Allocation Blocked</div>}</td>
                  <td className="p-4"><span className="font-medium">{wo.maintenanceType}</span><div className="text-xs text-slate-500 max-w-xs truncate">{wo.problemDescription}</div></td>
                  <td className="p-4">{fmtMoney(wo.estimatedCost)} / <strong>{fmtMoney(wo.actualTotalCost)}</strong></td>
                  <td className="p-4"><StatusBadge status={wo.status} /></td>
                  <td className="p-4 text-right space-x-2 whitespace-nowrap">
                    {['REQUESTED', 'INSPECTED'].includes(wo.status) && me.permissions.includes('maintenance.approve') && <button className="text-emerald-700 font-semibold text-xs" onClick={() => woAction(wo.id, 'approve')}>Approve</button>}
                    {wo.status === 'APPROVED' && me.permissions.includes('maintenance.write') && <button className="text-blue-700 font-semibold text-xs" onClick={() => woAction(wo.id, 'start')}>Start</button>}
                    {['APPROVED', 'IN_PROGRESS'].includes(wo.status) && me.permissions.includes('maintenance.write') && <button className="text-navy-700 font-semibold text-xs" onClick={() => { setActiveWo(wo); setForm({ actualLabourCost: wo.estimatedCost || '0', taxAmount: '0' }); setModal('complete'); }}>Complete</button>}
                    {wo.status === 'COMPLETED' && me.permissions.includes('maintenance.release') && <button className="text-emerald-700 font-semibold text-xs" onClick={() => woAction(wo.id, 'release', { releaseRemarks: 'Verified roadworthy' })}>Release Vehicle</button>}
                    {['COMPLETED', 'RELEASED'].includes(wo.status) && !wo.expensePosted && Number(wo.actualTotalCost) > 0 && me.permissions.includes('expenses.approve') && <button className="text-indigo-700 font-semibold text-xs" onClick={() => woAction(wo.id, 'post-expense')}>Post Expense</button>}
                    {wo.expensePosted && <span className="text-xs text-emerald-700 inline-flex items-center gap-1"><CheckCircle2 size={13} /> Posted</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'schedules' && (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Vehicle</th><th className="text-left p-4">Schedule</th><th className="text-left p-4">Next Due Date / Odometer</th><th className="text-left p-4">Status</th></tr></thead>
            <tbody>
              {schedules.length === 0 ? <tr><td colSpan={4} className="p-10 text-center text-slate-400">No preventive schedules defined.</td></tr> : schedules.map(s => (
                <tr key={s.id} className="border-t">
                  <td className="p-4 font-semibold">{s.vehicle?.registrationNumber}<div className="text-xs text-slate-500">Odo: {s.vehicle?.odometer ?? '—'} km</div></td>
                  <td className="p-4">{s.title}<div className="text-xs text-slate-500">{s.maintenanceType}</div></td>
                  <td className="p-4">{fmtDate(s.nextDueDate)} · {s.nextDueOdometer ? `${s.nextDueOdometer} km` : '—'}<div className="text-xs text-slate-500">{(s.dueReasons || []).join('; ')}</div></td>
                  <td className="p-4"><StatusBadge status={s.dueStatus} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'workshops' && (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Code</th><th className="text-left p-4">Workshop</th><th className="text-left p-4">Category</th><th className="text-left p-4">Phone</th></tr></thead>
            <tbody>
              {workshops.length === 0 ? <tr><td colSpan={4} className="p-10 text-center text-slate-400">No workshops added yet.</td></tr> : workshops.map(w => (
                <tr key={w.id} className="border-t"><td className="p-4 font-semibold">{w.code}</td><td className="p-4">{w.name}</td><td className="p-4">{w.category.replaceAll('_', ' ')}</td><td className="p-4">{w.phone || '—'}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'costs' && costSummary && (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Vehicle</th><th className="text-left p-4">Work Orders</th><th className="text-left p-4">Downtime (hrs)</th><th className="text-left p-4">Maintenance</th><th className="text-left p-4">Fuel</th><th className="text-left p-4">Total Operating</th></tr></thead>
            <tbody>
              {(costSummary.vehicleOperatingSummary || []).map((v: Row) => (
                <tr key={v.vehicleId} className="border-t"><td className="p-4 font-semibold">{v.registrationNumber}</td><td className="p-4">{v.workOrderCount}</td><td className="p-4">{v.downtimeHours}</td><td className="p-4">{fmtMoney(v.maintenanceCost)}</td><td className="p-4">{fmtMoney(v.fuelCost)}</td><td className="p-4 font-bold">{fmtMoney(v.totalOperatingCost)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modal === 'wo' && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setModal(''); }}>
          <form onSubmit={createWorkOrder} className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">New Maintenance Work Order</h2><button type="button" onClick={() => setModal('')}><X size={20} /></button></div>
            <label className="block text-sm font-medium">Branch *<select required className="field mt-1" value={form.branchId || ''} onChange={e => setForm({ ...form, branchId: e.target.value })}><option value="">Select…</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
            <label className="block text-sm font-medium">Vehicle *<select required className="field mt-1" value={form.vehicleId || ''} onChange={e => setForm({ ...form, vehicleId: e.target.value })}><option value="">Select…</option>{vehicles.map(v => <option key={v.id} value={v.id}>{v.registrationNumber} ({v.ownershipType})</option>)}</select></label>
            <label className="block text-sm font-medium">Maintenance Type *<select className="field mt-1" value={form.maintenanceType} onChange={e => setForm({ ...form, maintenanceType: e.target.value })}><option value="PREVENTIVE">Preventive</option><option value="CORRECTIVE">Corrective</option><option value="BREAKDOWN">Breakdown</option><option value="TYRE">Tyre</option><option value="BATTERY">Battery</option></select></label>
            <label className="block text-sm font-medium">Workshop<select className="field mt-1" value={form.workshopId || ''} onChange={e => setForm({ ...form, workshopId: e.target.value })}><option value="">Internal / Select later</option>{workshops.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
            <label className="block text-sm font-medium">Problem / Service Scope *<textarea required rows={3} className="field mt-1" value={form.problemDescription || ''} onChange={e => setForm({ ...form, problemDescription: e.target.value })} /></label>
            <label className="block text-sm font-medium">Estimated Cost (INR)<input type="number" step="0.01" className="field mt-1" value={form.estimatedCost || ''} onChange={e => setForm({ ...form, estimatedCost: e.target.value })} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.blocksAllocation !== false} onChange={e => setForm({ ...form, blocksAllocation: e.target.checked })} /> Block vehicle from trip allocation until released</label>
            <div className="flex gap-3 pt-4"><button className="btn btn-primary">Create Work Order</button><button type="button" className="btn btn-secondary" onClick={() => setModal('')}>Cancel</button></div>
          </form>
        </div>
      )}

      {modal === 'schedule' && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setModal(''); }}>
          <form onSubmit={createSchedule} className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">Add Maintenance Schedule</h2><button type="button" onClick={() => setModal('')}><X size={20} /></button></div>
            <label className="block text-sm font-medium">Vehicle *<select required className="field mt-1" value={form.vehicleId || ''} onChange={e => setForm({ ...form, vehicleId: e.target.value })}><option value="">Select…</option>{vehicles.map(v => <option key={v.id} value={v.id}>{v.registrationNumber}</option>)}</select></label>
            <label className="block text-sm font-medium">Service Title *<input required className="field mt-1" placeholder="e.g. 10,000 km Engine Oil & Filter" value={form.title || ''} onChange={e => setForm({ ...form, title: e.target.value })} /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">Interval Days<input type="number" className="field mt-1" value={form.intervalDays || ''} onChange={e => setForm({ ...form, intervalDays: e.target.value })} /></label>
              <label className="text-sm font-medium">Interval Km<input type="number" className="field mt-1" value={form.intervalKm || ''} onChange={e => setForm({ ...form, intervalKm: e.target.value })} /></label>
              <label className="text-sm font-medium">Next Due Date<input type="date" className="field mt-1" value={form.nextDueDate || ''} onChange={e => setForm({ ...form, nextDueDate: e.target.value })} /></label>
              <label className="text-sm font-medium">Next Due Odometer<input type="number" className="field mt-1" value={form.nextDueOdometer || ''} onChange={e => setForm({ ...form, nextDueOdometer: e.target.value })} /></label>
            </div>
            <div className="flex gap-3 pt-4"><button className="btn btn-primary">Save Schedule</button><button type="button" className="btn btn-secondary" onClick={() => setModal('')}>Cancel</button></div>
          </form>
        </div>
      )}

      {modal === 'workshop' && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setModal(''); }}>
          <form onSubmit={createWorkshop} className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">Add Workshop</h2><button type="button" onClick={() => setModal('')}><X size={20} /></button></div>
            <label className="block text-sm font-medium">Code *<input required className="field mt-1" value={form.code || ''} onChange={e => setForm({ ...form, code: e.target.value })} /></label>
            <label className="block text-sm font-medium">Workshop Name *<input required className="field mt-1" value={form.name || ''} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
            <label className="block text-sm font-medium">Category<select className="field mt-1" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}><option value="LOCAL_WORKSHOP">Local Workshop</option><option value="AUTHORIZED_SERVICE">Authorized Service Center</option><option value="TYRE_SHOP">Tyre Shop</option><option value="BATTERY_DEALER">Battery Dealer</option><option value="INTERNAL">Internal Garage</option></select></label>
            <label className="block text-sm font-medium">Phone<input className="field mt-1" value={form.phone || ''} onChange={e => setForm({ ...form, phone: e.target.value })} /></label>
            <div className="flex gap-3 pt-4"><button className="btn btn-primary">Save Workshop</button><button type="button" className="btn btn-secondary" onClick={() => setModal('')}>Cancel</button></div>
          </form>
        </div>
      )}

      {modal === 'complete' && activeWo && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setModal(''); }}>
          <form onSubmit={completeWoSubmit} className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">Complete {activeWo.workOrderNumber}</h2><button type="button" onClick={() => setModal('')}><X size={20} /></button></div>
            <label className="block text-sm font-medium">Actual Labour Cost (INR)<input type="number" step="0.01" className="field mt-1" value={form.actualLabourCost || '0'} onChange={e => setForm({ ...form, actualLabourCost: e.target.value })} /></label>
            <label className="block text-sm font-medium">Tax Amount (INR)<input type="number" step="0.01" className="field mt-1" value={form.taxAmount || '0'} onChange={e => setForm({ ...form, taxAmount: e.target.value })} /></label>
            <label className="block text-sm font-medium">Odometer at Completion<input type="number" className="field mt-1" value={form.odometerAtService || ''} onChange={e => setForm({ ...form, odometerAtService: e.target.value })} /></label>
            <div className="border-t pt-3 space-y-2">
              <div className="text-xs font-semibold uppercase text-slate-500">Spare Part / Tyre / Battery Consumed (optional)</div>
              <input className="field" placeholder="Part name (e.g. MRF Radial Tyre)" value={form.partName || ''} onChange={e => setForm({ ...form, partName: e.target.value })} />
              <div className="grid grid-cols-2 gap-2">
                <input type="number" className="field" placeholder="Qty" value={form.partQty || '1'} onChange={e => setForm({ ...form, partQty: e.target.value })} />
                <input type="number" step="0.01" className="field" placeholder="Unit cost" value={form.partCost || ''} onChange={e => setForm({ ...form, partCost: e.target.value })} />
              </div>
            </div>
            <div className="flex gap-3 pt-4"><button className="btn btn-primary">Complete Maintenance</button><button type="button" className="btn btn-secondary" onClick={() => setModal('')}>Cancel</button></div>
          </form>
        </div>
      )}
    </>
  );
}
