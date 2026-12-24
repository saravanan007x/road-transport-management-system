import React, { useEffect, useState } from 'react';
import { Calendar, Download, Plus, Search, Truck, X } from 'lucide-react';
import { api } from '../api';
import { ActivityTimeline, fmtDate, fmtMoney, Me, Row, StatusBadge } from '../phase2/shared';

export function TripPlanningPage({
  me,
  branchId,
  mode,
  onNavigate
}: {
  me: Me;
  branchId: string;
  mode: 'planning' | 'allocation';
  onNavigate: (s: string) => void;
}) {
  const [tab, setTab] = useState<'trips' | 'queue' | 'fleet' | 'calendar'>(mode === 'allocation' ? 'trips' : 'trips');
  const [trips, setTrips] = useState<Row[]>([]);
  const [queue, setQueue] = useState<{ bookings: Row[]; unallocatedConsignments: Row[]; availableVehicles: Row[]; availableDrivers: Row[] }>({
    bookings: [], unallocatedConsignments: [], availableVehicles: [], availableDrivers: []
  });
  const [branches, setBranches] = useState<Row[]>([]);
  const [transporters, setTransporters] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState(mode === 'allocation' ? 'PLANNED' : '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [creating, setCreating] = useState(false);
  const [chosen, setChosen] = useState<Row | null>(null);
  const [allocating, setAllocating] = useState(false);
  const [form, setForm] = useState<Row>({ tripType: 'FTL', serviceMode: 'OWNED', consignmentIds: [] });
  const [allocForm, setAllocForm] = useState<Row>({});

  const canWrite = me.permissions.includes('trips.write');
  const canAllocate = me.permissions.includes('trips.allocate');
  const canCancel = me.permissions.includes('trips.cancel');

  const refresh = () => {
    setLoading(true);
    const p = new URLSearchParams({ limit: '50' });
    if (q) p.set('q', q);
    if (statusFilter) p.set('status', statusFilter);
    if (branchId) p.set('branchId', branchId);
    const qp = branchId ? `?branchId=${branchId}` : '';
    Promise.all([
      api('/trips?' + p),
      api('/trips/planning-queue' + qp)
    ])
      .then(([t, pq]) => {
        setTrips(t.items || []);
        setQueue(pq);
        setError('');
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(refresh, [q, statusFilter, branchId, mode]);
  useEffect(() => {
    Promise.all([
      api('/branches?limit=100&active=true').catch(() => ({ items: [] })),
      api('/transporters?limit=100&active=true').catch(() => ({ items: [] }))
    ]).then(([b, tr]) => { setBranches(b.items || []); setTransporters(tr.items || []); });
  }, []);

  async function openDetail(id: string) {
    try {
      setChosen(await api('/trips/' + id));
      setCreating(false);
      setAllocating(false);
    } catch (e) { setError((e as Error).message); }
  }

  function openNewTrip(preselectedCn?: Row) {
    const dep = new Date(Date.now() + 3600000).toISOString().slice(0, 16);
    const arr = new Date(Date.now() + 24 * 3600000).toISOString().slice(0, 16);
    setForm({
      branchId: preselectedCn?.branchId || branchId || branches[0]?.id || '',
      tripType: preselectedCn?.booking?.loadType === 'PTL' ? 'PTL' : 'FTL',
      serviceMode: 'OWNED',
      originCity: preselectedCn?.originCity || '',
      originAddress: preselectedCn?.originAddress || '',
      destinationCity: preselectedCn?.destinationCity || '',
      destinationAddress: preselectedCn?.destinationAddress || '',
      plannedDepartureAt: dep,
      plannedArrivalAt: arr,
      consignmentIds: preselectedCn ? [preselectedCn.id] : [],
      vehicleId: '',
      driverId: '',
      transporterId: '',
      agreedHireFreight: '',
      estimatedDistanceKm: '',
      operationalInstructions: ''
    });
    setCreating(true);
    setChosen(null);
  }

  function toggleCnSelection(cn: Row) {
    const ids: string[] = form.consignmentIds || [];
    const next = ids.includes(cn.id) ? ids.filter(x => x !== cn.id) : [...ids, cn.id];
    setForm({
      ...form,
      consignmentIds: next,
      originCity: form.originCity || cn.originCity,
      originAddress: form.originAddress || cn.originAddress,
      destinationCity: form.destinationCity || cn.destinationCity,
      destinationAddress: form.destinationAddress || cn.destinationAddress,
      branchId: form.branchId || cn.branchId
    });
  }

  async function createTrip(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!form.consignmentIds?.length) { setError('Select at least one consignment to plan a trip'); return; }
    try {
      const payload: Row = {
        branchId: form.branchId,
        tripType: form.tripType,
        serviceMode: form.serviceMode,
        originCity: form.originCity,
        originAddress: form.originAddress,
        destinationCity: form.destinationCity,
        destinationAddress: form.destinationAddress,
        plannedDepartureAt: new Date(form.plannedDepartureAt).toISOString(),
        plannedArrivalAt: new Date(form.plannedArrivalAt).toISOString(),
        estimatedDistanceKm: form.estimatedDistanceKm ? String(form.estimatedDistanceKm) : null,
        transporterId: form.transporterId || null,
        agreedHireFreight: form.agreedHireFreight ? String(form.agreedHireFreight) : null,
        vehicleId: form.vehicleId || null,
        driverId: form.driverId || null,
        operationalInstructions: form.operationalInstructions || null,
        consignments: form.consignmentIds.map((id: string) => ({ consignmentId: id }))
      };
      const row = await api('/trips', { method: 'POST', body: JSON.stringify(payload) });
      setCreating(false);
      setNotice(`Trip ${row.tripNumber} planned`);
      refresh();
      openDetail(row.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function submitAllocation(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen) return;
    setError('');
    try {
      const isReplacement = ['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(chosen.status);
      if (isReplacement) {
        await api(`/trips/${chosen.id}/replace-vehicle`, {
          method: 'POST',
          body: JSON.stringify({ vehicleId: allocForm.vehicleId, transporterId: allocForm.transporterId || null, reason: allocForm.reason || 'Operational replacement' })
        });
        setNotice('Vehicle replaced and assignment history preserved');
      } else {
        await api(`/trips/${chosen.id}/allocate`, {
          method: 'POST',
          body: JSON.stringify({
            vehicleId: allocForm.vehicleId,
            driverId: allocForm.driverId,
            transporterId: allocForm.transporterId || null,
            agreedHireFreight: allocForm.agreedHireFreight ? String(allocForm.agreedHireFreight) : undefined,
            reason: allocForm.reason || 'Vehicle & driver allocated'
          })
        });
        setNotice('Vehicle and driver allocated to trip');
      }
      setAllocating(false);
      refresh();
      openDetail(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function cancelTrip() {
    if (!chosen) return;
    const reason = prompt('Enter mandatory cancellation reason:');
    if (!reason?.trim()) return;
    try {
      await api(`/trips/${chosen.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
      setNotice('Trip cancelled');
      refresh();
      openDetail(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  const calendarGroups = trips.reduce<Record<string, Row[]>>((acc, t) => {
    const day = new Date(t.plannedDepartureAt).toISOString().slice(0, 10);
    acc[day] = acc[day] || [];
    acc[day].push(t);
    return acc;
  }, {});

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Transportation Operations / {mode === 'allocation' ? 'Vehicle Allocation' : 'Trip Planning'}</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">{mode === 'allocation' ? 'Vehicle & Driver Allocation' : 'Trip Planning Board'}</h1>
          <p className="text-slate-500 mt-1">Combine FTL/PTL consignments, validate capacity and compliance documents, and allocate owned or hired vehicles.</p>
        </div>
        {canWrite && <button className="btn btn-primary" onClick={() => openNewTrip()}><Plus size={18} /> Plan Trip</button>}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="flex flex-wrap gap-2 mb-4">
        <button className={`btn text-sm ${tab === 'trips' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab('trips')}>Trips ({trips.length})</button>
        <button className={`btn text-sm ${tab === 'queue' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab('queue')}>Unallocated Queue ({queue.unallocatedConsignments.length})</button>
        <button className={`btn text-sm ${tab === 'fleet' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab('fleet')}>Available Vehicles ({queue.availableVehicles.length}) & Drivers ({queue.availableDrivers.length})</button>
        <button className={`btn text-sm ${tab === 'calendar' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab('calendar')}><Calendar size={15} /> Trip Calendar</button>
      </div>

      {tab === 'trips' && (
        <div className="card overflow-hidden">
          <div className="p-4 flex flex-wrap gap-3 border-b">
            <div className="relative flex-1 min-w-52">
              <Search className="absolute top-3 left-3 text-slate-400" size={17} />
              <input aria-label="Search trips" placeholder="Search trip #, city, location…" className="field pl-10" value={q} onChange={e => setQ(e.target.value)} />
            </div>
            <select aria-label="Filter by trip status" className="field max-w-52" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>
              {['DRAFT', 'PLANNED', 'VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH', 'DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'COMPLETED', 'ON_HOLD', 'CANCELLED'].map(s => (
                <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>
              ))}
            </select>
          </div>
          {loading ? <div className="p-12 text-center text-slate-500">Loading trips…</div> : trips.length === 0 ? (
            <div className="p-12 text-center">
              <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><Truck size={22} /></div>
              <div className="font-semibold">No trips match this filter</div>
              <p className="text-slate-500 text-sm mt-1">Plan a trip from the Unallocated Consignment Queue.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="text-left p-4">Trip #</th>
                    <th className="text-left p-4">Route</th>
                    <th className="text-left p-4">Vehicle / Driver</th>
                    <th className="text-left p-4">Load</th>
                    <th className="text-left p-4">Planned Departure</th>
                    <th className="text-left p-4">Status</th>
                    <th className="text-right p-4">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {trips.map(t => (
                    <tr key={t.id} className="border-t hover:bg-slate-50">
                      <td className="p-4 font-semibold whitespace-nowrap">{t.tripNumber}<div className="text-xs text-slate-500">{t.tripType} · {t.serviceMode}</div></td>
                      <td className="p-4 whitespace-nowrap">{t.originCity} → {t.destinationCity}</td>
                      <td className="p-4">{t.vehicle?.registrationNumber || 'Unallocated'}<div className="text-xs text-slate-500">{t.driver?.name || 'No driver'}</div></td>
                      <td className="p-4 whitespace-nowrap">{t._count?.consignments || 0} CN · {t.plannedWeightKg} kg</td>
                      <td className="p-4 whitespace-nowrap">{fmtDate(t.plannedDepartureAt)}</td>
                      <td className="p-4 whitespace-nowrap"><StatusBadge status={t.status} /></td>
                      <td className="p-4 text-right"><button className="text-navy-700 font-semibold hover:underline" onClick={() => openDetail(t.id)}>View</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'queue' && (
        <div className="card overflow-hidden">
          <div className="p-4 border-b font-semibold">Unallocated Consignments Awaiting Trip Allocation</div>
          {queue.unallocatedConsignments.length === 0 ? (
            <div className="p-10 text-center text-slate-500 text-sm">All active consignments are currently allocated to trips.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500">
                  <tr><th className="text-left p-4">Consignment #</th><th className="text-left p-4">Booking / Customer</th><th className="text-left p-4">Route</th><th className="text-left p-4">Packages / Weight</th><th className="text-right p-4">Action</th></tr>
                </thead>
                <tbody>
                  {queue.unallocatedConsignments.map(c => (
                    <tr key={c.id} className="border-t">
                      <td className="p-4 font-semibold">{c.consignmentNumber}</td>
                      <td className="p-4">{c.booking?.bookingNumber}<div className="text-xs text-slate-500">{c.customer?.displayName}</div></td>
                      <td className="p-4">{c.originCity} → {c.destinationCity}</td>
                      <td className="p-4">{c.packageCount} pkgs · {c.chargeableWeight} kg</td>
                      <td className="p-4 text-right">{canWrite && <button className="btn btn-primary text-xs py-1.5" onClick={() => openNewTrip(c)}>Plan Trip</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'fleet' && (
        <div className="grid lg:grid-cols-2 gap-5">
          <div className="card p-5">
            <h2 className="font-bold text-lg mb-3">Available Vehicles ({queue.availableVehicles.length})</h2>
            <div className="divide-y text-sm">
              {queue.availableVehicles.map(v => (
                <div key={v.id} className="py-2.5 flex justify-between">
                  <div><strong>{v.registrationNumber}</strong> · {v.vehicleType} ({v.ownershipType})<div className="text-xs text-slate-500">Capacity: {v.loadCapacity ? `${v.loadCapacity} kg` : 'Not set'} {v.transporter ? `· ${v.transporter.legalName}` : ''}</div></div>
                  <StatusBadge status={v.status} />
                </div>
              ))}
              {queue.availableVehicles.length === 0 && <p className="text-slate-500 py-4">No available vehicles found.</p>}
            </div>
          </div>
          <div className="card p-5">
            <h2 className="font-bold text-lg mb-3">Available Drivers ({queue.availableDrivers.length})</h2>
            <div className="divide-y text-sm">
              {queue.availableDrivers.map(d => (
                <div key={d.id} className="py-2.5 flex justify-between">
                  <div><strong>{d.name}</strong> ({d.code})<div className="text-xs text-slate-500">{d.phone} · Licence exp: {fmtDate(d.licenceExpiry)}</div></div>
                  <StatusBadge status={d.status} />
                </div>
              ))}
              {queue.availableDrivers.length === 0 && <p className="text-slate-500 py-4">No available drivers found.</p>}
            </div>
          </div>
        </div>
      )}

      {tab === 'calendar' && (
        <div className="space-y-4">
          {Object.keys(calendarGroups).sort().map(day => (
            <div key={day} className="card p-5">
              <h3 className="font-bold text-navy-950 mb-3">{day}</h3>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {calendarGroups[day].map(t => (
                  <button key={t.id} onClick={() => openDetail(t.id)} className="border rounded-lg p-3 text-left hover:border-blue-400">
                    <div className="flex justify-between items-center"><strong className="text-sm">{t.tripNumber}</strong><StatusBadge status={t.status} /></div>
                    <div className="text-xs text-slate-600 mt-1">{t.originCity} → {t.destinationCity}</div>
                    <div className="text-xs text-slate-500 mt-1">{t.vehicle?.registrationNumber || 'Unallocated'} · {t.plannedWeightKg} kg</div>
                  </button>
                ))}
              </div>
            </div>
          ))}
          {Object.keys(calendarGroups).length === 0 && <div className="card p-10 text-center text-slate-500">No trips scheduled.</div>}
        </div>
      )}

      {(creating || chosen) && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) { setCreating(false); setChosen(null); } }}>
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto shadow-xl">
            <div className="sticky top-0 bg-white border-b px-6 py-5 flex items-center justify-between z-10">
              <div>
                <h2 className="text-xl font-bold">{creating ? 'Plan New Trip' : chosen?.tripNumber}</h2>
                {chosen && <StatusBadge status={chosen.status} />}
              </div>
              <button aria-label="Close" onClick={() => { setCreating(false); setChosen(null); }}><X size={20} /></button>
            </div>

            {creating ? (
              <form onSubmit={createTrip} className="p-6 space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="text-sm font-medium">Branch *
                    <select required className="field mt-1" value={form.branchId || ''} onChange={e => setForm({ ...form, branchId: e.target.value })}>
                      <option value="">Select branch…</option>
                      {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Trip Type *
                    <select className="field mt-1" value={form.tripType} onChange={e => setForm({ ...form, tripType: e.target.value })}>
                      <option value="FTL">FTL (Full Truck Load)</option>
                      <option value="PTL">PTL (Consolidated / Part Load)</option>
                    </select>
                  </label>
                  <label className="text-sm font-medium">Service Mode *
                    <select className="field mt-1" value={form.serviceMode} onChange={e => setForm({ ...form, serviceMode: e.target.value })}>
                      {['OWNED', 'ATTACHED', 'HIRED', 'TRANSPORTER'].map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Transporter (if hired/attached)
                    <select className="field mt-1" value={form.transporterId || ''} onChange={e => setForm({ ...form, transporterId: e.target.value })}>
                      <option value="">Owned / None</option>
                      {transporters.map(t => <option key={t.id} value={t.id}>{t.legalName}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Origin City *<input required className="field mt-1" value={form.originCity || ''} onChange={e => setForm({ ...form, originCity: e.target.value })} /></label>
                  <label className="text-sm font-medium">Destination City *<input required className="field mt-1" value={form.destinationCity || ''} onChange={e => setForm({ ...form, destinationCity: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Origin Address *<input required className="field mt-1" value={form.originAddress || ''} onChange={e => setForm({ ...form, originAddress: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Destination Address *<input required className="field mt-1" value={form.destinationAddress || ''} onChange={e => setForm({ ...form, destinationAddress: e.target.value })} /></label>
                  <label className="text-sm font-medium">Planned Departure *<input type="datetime-local" required className="field mt-1" value={form.plannedDepartureAt || ''} onChange={e => setForm({ ...form, plannedDepartureAt: e.target.value })} /></label>
                  <label className="text-sm font-medium">Planned Arrival *<input type="datetime-local" required className="field mt-1" value={form.plannedArrivalAt || ''} onChange={e => setForm({ ...form, plannedArrivalAt: e.target.value })} /></label>
                  {canAllocate && (
                    <>
                      <label className="text-sm font-medium">Allocate Vehicle (optional)
                        <select className="field mt-1" value={form.vehicleId || ''} onChange={e => setForm({ ...form, vehicleId: e.target.value })}>
                          <option value="">Allocate later…</option>
                          {queue.availableVehicles.map(v => <option key={v.id} value={v.id}>{v.registrationNumber} ({v.vehicleType})</option>)}
                        </select>
                      </label>
                      <label className="text-sm font-medium">Assign Driver (optional)
                        <select className="field mt-1" value={form.driverId || ''} onChange={e => setForm({ ...form, driverId: e.target.value })}>
                          <option value="">Assign later…</option>
                          {queue.availableDrivers.map(d => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
                        </select>
                      </label>
                    </>
                  )}
                  <label className="text-sm font-medium">Estimated Distance (km)<input type="number" step="0.1" className="field mt-1" value={form.estimatedDistanceKm || ''} onChange={e => setForm({ ...form, estimatedDistanceKm: e.target.value })} /></label>
                  <label className="text-sm font-medium">Agreed Hire Rate Ref (INR, optional)<input type="number" step="0.01" className="field mt-1" value={form.agreedHireFreight || ''} onChange={e => setForm({ ...form, agreedHireFreight: e.target.value })} /></label>
                </div>

                <div className="border-t pt-4">
                  <div className="font-bold text-sm mb-2">Select Consignments ({form.consignmentIds?.length || 0} selected) *</div>
                  <div className="max-h-48 overflow-y-auto border rounded divide-y">
                    {queue.unallocatedConsignments.map(c => (
                      <label key={c.id} className="flex items-center gap-3 p-2.5 text-sm hover:bg-slate-50 cursor-pointer">
                        <input type="checkbox" checked={form.consignmentIds?.includes(c.id) || false} onChange={() => toggleCnSelection(c)} />
                        <span><strong>{c.consignmentNumber}</strong> · {c.originCity} → {c.destinationCity} ({c.packageCount} pkgs, {c.chargeableWeight} kg)</span>
                      </label>
                    ))}
                    {queue.unallocatedConsignments.length === 0 && <div className="p-3 text-xs text-slate-500">No unallocated consignments available.</div>}
                  </div>
                </div>

                <div className="flex gap-3 pt-2">
                  <button className="btn btn-primary">Create Trip</button>
                  <button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button>
                </div>
              </form>
            ) : chosen && (
              <div className="p-6 space-y-5 text-sm">
                <div className="flex flex-wrap gap-2">
                  {canAllocate && !['COMPLETED', 'CANCELLED'].includes(chosen.status) && (
                    <button className="btn btn-primary text-sm" onClick={() => { setAllocating(!allocating); setAllocForm({ vehicleId: chosen.vehicleId || '', driverId: chosen.driverId || '', transporterId: chosen.transporterId || '', reason: '' }); }}>
                      {chosen.vehicleId ? (['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(chosen.status) ? 'Replace Vehicle' : 'Reallocate Vehicle/Driver') : 'Allocate Vehicle & Driver'}
                    </button>
                  )}
                  {['VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH'].includes(chosen.status) && (
                    <button className="btn btn-secondary text-sm" onClick={() => { setChosen(null); onNavigate('loading_dispatch'); }}>Go to Loading & Dispatch →</button>
                  )}
                  {['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(chosen.status) && (
                    <button className="btn btn-secondary text-sm" onClick={() => { setChosen(null); onNavigate('shipment_tracking'); }}>Open Tracking →</button>
                  )}
                  {canCancel && !['COMPLETED', 'CANCELLED'].includes(chosen.status) && (
                    <button className="btn btn-secondary text-sm text-red-700" onClick={cancelTrip}>Cancel Trip</button>
                  )}
                </div>

                {allocating && (
                  <form onSubmit={submitAllocation} className="card p-4 bg-blue-50/40 space-y-3">
                    <h3 className="font-bold">{['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(chosen.status) ? 'Replace Vehicle (Preserves History)' : 'Allocate Vehicle & Driver'}</h3>
                    <div className="grid sm:grid-cols-2 gap-3">
                      <label className="text-sm font-medium">Vehicle *
                        <select required className="field mt-1" value={allocForm.vehicleId || ''} onChange={e => setAllocForm({ ...allocForm, vehicleId: e.target.value })}>
                          <option value="">Select vehicle…</option>
                          {queue.availableVehicles.map(v => <option key={v.id} value={v.id}>{v.registrationNumber} · {v.vehicleType} ({v.loadCapacity || '?'} kg)</option>)}
                        </select>
                      </label>
                      {!['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(chosen.status) && (
                        <label className="text-sm font-medium">Driver *
                          <select required className="field mt-1" value={allocForm.driverId || ''} onChange={e => setAllocForm({ ...allocForm, driverId: e.target.value })}>
                            <option value="">Select driver…</option>
                            {queue.availableDrivers.map(d => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
                          </select>
                        </label>
                      )}
                      <label className="text-sm font-medium sm:col-span-2">Reason / Notes
                        <input className="field mt-1" value={allocForm.reason || ''} onChange={e => setAllocForm({ ...allocForm, reason: e.target.value })} />
                      </label>
                    </div>
                    <div className="flex gap-2">
                      <button className="btn btn-primary text-sm">Confirm Allocation</button>
                      <button type="button" className="btn btn-secondary text-sm" onClick={() => setAllocating(false)}>Cancel</button>
                    </div>
                  </form>
                )}

                <dl className="divide-y">
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Route</dt><dd className="col-span-2 font-medium">{chosen.originCity} → {chosen.destinationCity} ({chosen.tripType} / {chosen.serviceMode})</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Vehicle / Driver</dt><dd className="col-span-2">{chosen.vehicle?.registrationNumber || 'Unallocated'} · {chosen.driver?.name || 'Unassigned'}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Weight / Capacity</dt><dd className="col-span-2">Planned {chosen.plannedWeightKg} kg · Loaded {chosen.loadedWeightKg} kg · Cap {chosen.vehicleCapacityKg || '—'} kg</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Agreed Hire Ref</dt><dd className="col-span-2">{fmtMoney(chosen.agreedHireFreight)} (Settlement: {chosen.financialSettlementStatus})</dd></div>
                </dl>

                <div className="border-t pt-4">
                  <h3 className="font-bold mb-2">Consignment Legs ({chosen.consignments?.length || 0})</h3>
                  {(chosen.consignments || []).map((l: Row) => (
                    <div key={l.id} className="py-2 border-b flex justify-between items-center">
                      <div><strong>{l.consignment?.consignmentNumber}</strong> (Leg #{l.legNumber})<div className="text-xs text-slate-500">{l.consignment?.consignorName} → {l.consignment?.consigneeName} · {l.plannedPackages} pkgs</div></div>
                      <StatusBadge status={l.status} />
                    </div>
                  ))}
                </div>

                {chosen.challans?.length > 0 && (
                  <div className="border-t pt-4">
                    <h3 className="font-bold mb-2">Issued Documents</h3>
                    {chosen.challans.map((d: Row) => (
                      <div key={d.id} className="py-2 border-b flex justify-between items-center">
                        <span>{d.documentType.replaceAll('_', ' ')} · <strong>{d.documentNumber}</strong></span>
                        <a className="text-navy-700 font-semibold flex items-center gap-1" href={`/api/trips/${chosen.id}/documents/${d.id}/pdf`} target="_blank" rel="noreferrer"><Download size={14} /> PDF</a>
                      </div>
                    ))}
                  </div>
                )}

                <div className="border-t pt-4"><h3 className="font-bold mb-2">Activity History</h3><ActivityTimeline activities={chosen.activities} /></div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
