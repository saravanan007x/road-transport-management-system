import React, { useEffect, useState } from 'react';
import { Check, Globe, MessageSquare, RefreshCw, Shield, UserPlus, X } from 'lucide-react';
import { api } from '../api';

type Row = Record<string, any>;

const CUSTOMER_ROLES = [
  'Customer Administrator',
  'Customer Booking Operator',
  'Customer Shipment Viewer',
  'Customer Finance User',
  'Customer Auditor'
];

export function CustomerPortalManagementPage() {
  const [data, setData] = useState<Row | null>(null);
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<'customers' | 'users' | 'bookings' | 'payments' | 'tickets' | 'corrections'>('customers');
  const [inviting, setInviting] = useState<Row | null>(null);
  const [invForm, setInvForm] = useState({ name: '', email: '', phone: '', roleName: 'Customer Administrator', initialPassword: '' });
  const [activeTicket, setActiveTicket] = useState<Row | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [replyInternal, setReplyInternal] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState('');

  const refresh = () => {
    setLoading(true);
    Promise.all([
      api('/admin/customer-portal/overview'),
      api('/ledger/cash-bank').catch(() => ({ items: [] }))
    ])
      .then(([ov, acc]) => {
        setData(ov);
        const list = Array.isArray(acc) ? acc : acc?.items || [];
        setAccounts(list);
        if (!selectedAccountId && list[0]?.id) setSelectedAccountId(list[0].id);
        setError('');
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(refresh, []);

  async function togglePortal(c: Row) {
    try {
      await api(`/admin/customer-portal/customers/${c.id}/enable`, {
        method: 'POST',
        body: JSON.stringify({ portalEnabled: !c.portalEnabled })
      });
      setNotice(`Customer Portal ${!c.portalEnabled ? 'enabled' : 'disabled'} for ${c.displayName}.`);
      refresh();
    } catch (e) { setError((e as Error).message); }
  }

  async function togglePolicy(c: Row, key: 'showDriverContact' | 'showExactGps' | 'allowPublicTrackingShare') {
    const cur = c.portalVisibilityPolicy || {};
    const nextVal = key === 'showDriverContact' ? !cur.showDriverContact : cur[key] === false;
    try {
      await api(`/admin/customer-portal/customers/${c.id}/enable`, {
        method: 'POST',
        body: JSON.stringify({ portalEnabled: c.portalEnabled, portalVisibilityPolicy: { [key]: nextVal } })
      });
      setNotice(`Updated visibility policy for ${c.displayName}.`);
      refresh();
    } catch (e) { setError((e as Error).message); }
  }

  async function inviteUser(e: React.FormEvent) {
    e.preventDefault();
    if (!inviting) return;
    setError('');
    try {
      const payload: Record<string, any> = {
        name: invForm.name.trim(),
        email: invForm.email.trim(),
        roleName: invForm.roleName
      };
      if (invForm.phone.trim()) payload.phone = invForm.phone.trim();
      if (invForm.initialPassword.trim()) payload.initialPassword = invForm.initialPassword.trim();
      const res = await api(`/admin/customer-portal/customers/${inviting.id}/invite-user`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setInviting(null);
      setInvForm({ name: '', email: '', phone: '', roleName: 'Customer Administrator', initialPassword: '' });
      setNotice(
        res.developmentActivationToken
          ? `Invited ${res.user.email} (${res.user.role?.name}). Dev activation token: ${res.developmentActivationToken}`
          : `Invited ${res.user.email} (${res.user.role?.name}).`
      );
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function toggleUser(u: Row) {
    if (!confirm(`${u.active ? 'Deactivate' : 'Activate'} ${u.name}?`)) return;
    try {
      await api(`/admin/customer-portal/users/${u.id}/status`, { method: 'PATCH', body: JSON.stringify({ active: !u.active }) });
      setNotice(`Updated portal user ${u.name}.`);
      refresh();
    } catch (e) { setError((e as Error).message); }
  }

  async function reviewBooking(bookingId: string, decision: 'CONFIRM' | 'HOLD' | 'REJECT') {
    const reason = decision === 'CONFIRM' ? '' : prompt(`Reason for ${decision}:`) || '';
    try {
      await api(`/admin/customer-portal/bookings/${bookingId}/review`, { method: 'PATCH', body: JSON.stringify({ decision, reason }) });
      setNotice(`Booking ${decision.toLowerCase()}ed.`);
      refresh();
    } catch (e) { setError((e as Error).message); }
  }

  async function reviewChange(id: string, status: 'APPROVED' | 'REJECTED') {
    try {
      await api(`/admin/customer-portal/change-requests/${id}/review`, { method: 'PATCH', body: JSON.stringify({ status }) });
      setNotice(`Change request ${status.toLowerCase()}.`);
      refresh();
    } catch (e) { setError((e as Error).message); }
  }

  async function verifyPayment(id: string, status: 'VERIFIED' | 'REJECTED') {
    try {
      await api(`/admin/customer-portal/payment-reports/${id}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          ...(status === 'VERIFIED' ? { cashBankAccountId: selectedAccountId } : { verificationNotes: prompt('Rejection reason:') || 'Not verified' })
        })
      });
      setNotice(`Payment report ${status.toLowerCase()}.`);
      refresh();
    } catch (e) { setError((e as Error).message); }
  }

  async function openTicket(id: string) {
    try {
      setActiveTicket(await api(`/admin/customer-portal/tickets/${id}`));
    } catch (e) { setError((e as Error).message); }
  }

  async function sendTicketReply(e: React.FormEvent) {
    e.preventDefault();
    if (!activeTicket || !replyBody.trim()) return;
    try {
      await api(`/admin/customer-portal/tickets/${activeTicket.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body: replyBody.trim(), isInternalNote: replyInternal })
      });
      setReplyBody('');
      setReplyInternal(false);
      await openTicket(activeTicket.id);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function updateTicketStatus(id: string, status: string) {
    try {
      await api(`/admin/customer-portal/tickets/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
      if (activeTicket?.id === id) await openTicket(id);
      refresh();
    } catch (e) { setError((e as Error).message); }
  }

  async function reviewCorrection(id: string, status: 'APPROVED' | 'REJECTED') {
    try {
      await api(`/admin/customer-portal/correction-requests/${id}/review`, { method: 'PATCH', body: JSON.stringify({ status }) });
      setNotice(`Profile correction ${status.toLowerCase()}.`);
      refresh();
    } catch (e) { setError((e as Error).message); }
  }

  return (
    <div>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Sales &amp; Bookings / Customer Portal</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1 flex items-center gap-2"><Globe size={26} /> Customer Portal Management</h1>
          <p className="text-slate-500 mt-1">Manage customer self-service access, visibility policies, booking approvals, reported payments, and support tickets.</p>
        </div>
        <button className="btn btn-secondary" onClick={refresh}><RefreshCw size={16} /> Refresh</button>
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4 text-sm break-all">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4 text-sm">{error}</div>}

      <div className="flex flex-wrap gap-2 mb-5">
        {([
          ['customers', `Customers (${data?.customers?.length || 0})`],
          ['users', `Portal Users (${data?.portalUsers?.length || 0})`],
          ['bookings', `Booking & Change Requests (${(data?.pendingBookings?.length || 0) + (data?.pendingChanges?.length || 0)})`],
          ['payments', `Payment Reports (${data?.pendingPayments?.length || 0})`],
          ['tickets', `Support Tickets (${data?.tickets?.length || 0})`],
          ['corrections', `Profile Corrections (${data?.corrections?.length || 0})`]
        ] as const).map(([k, lbl]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-3.5 py-2 rounded-lg text-sm font-medium ${tab === k ? 'bg-navy-900 text-white' : 'bg-white border text-slate-700 hover:bg-slate-50'}`}>
            {lbl}
          </button>
        ))}
      </div>

      {loading && !data ? (
        <div className="card p-10 text-center text-slate-500">Loading customer portal operations…</div>
      ) : (
        <>
          {tab === 'customers' && (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-left">
                  <tr>
                    <th className="p-4">Customer</th>
                    <th className="p-4">Portal Status</th>
                    <th className="p-4">Users</th>
                    <th className="p-4">Visibility Policies</th>
                    <th className="p-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.customers || []).map((c: Row) => {
                    const pol = c.portalVisibilityPolicy || {};
                    return (
                      <tr key={c.id} className="border-t">
                        <td className="p-4">
                          <div className="font-semibold text-navy-950">{c.displayName}</div>
                          <div className="text-xs text-slate-500">{c.code} · {c.email || 'No email'}</div>
                        </td>
                        <td className="p-4">
                          <span className={`badge ${c.portalEnabled ? 'badge-on' : 'badge-off'}`}>{c.portalEnabled ? 'Enabled' : 'Disabled'}</span>
                        </td>
                        <td className="p-4">{c._count?.portalUsers || 0}</td>
                        <td className="p-4">
                          <div className="flex flex-wrap gap-1.5 text-xs">
                            <button onClick={() => togglePolicy(c, 'allowPublicTrackingShare')} className={`px-2 py-1 rounded border ${pol.allowPublicTrackingShare !== false ? 'bg-blue-50 border-blue-200 text-blue-800' : 'bg-slate-50 text-slate-500'}`}>
                              Public Links: {pol.allowPublicTrackingShare !== false ? 'On' : 'Off'}
                            </button>
                            <button onClick={() => togglePolicy(c, 'showDriverContact')} className={`px-2 py-1 rounded border ${pol.showDriverContact ? 'bg-blue-50 border-blue-200 text-blue-800' : 'bg-slate-50 text-slate-500'}`}>
                              Driver Contact: {pol.showDriverContact ? 'Shown' : 'Hidden'}
                            </button>
                            <button onClick={() => togglePolicy(c, 'showExactGps')} className={`px-2 py-1 rounded border ${pol.showExactGps !== false ? 'bg-blue-50 border-blue-200 text-blue-800' : 'bg-slate-50 text-slate-500'}`}>
                              GPS Coords: {pol.showExactGps !== false ? 'Exact' : 'City Only'}
                            </button>
                          </div>
                        </td>
                        <td className="p-4 text-right space-x-2 whitespace-nowrap">
                          <button className="btn btn-secondary text-xs py-1.5 px-2.5" onClick={() => togglePortal(c)}>
                            <Shield size={14} /> {c.portalEnabled ? 'Disable' : 'Enable'}
                          </button>
                          <button className="btn btn-primary text-xs py-1.5 px-2.5" onClick={() => setInviting(c)}>
                            <UserPlus size={14} /> Invite User
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'users' && (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-left">
                  <tr><th className="p-4">Name</th><th className="p-4">Customer Org</th><th className="p-4">Role</th><th className="p-4">Status</th><th className="p-4 text-right">Action</th></tr>
                </thead>
                <tbody>
                  {(data?.portalUsers || []).map((u: Row) => (
                    <tr key={u.id} className="border-t">
                      <td className="p-4"><div className="font-medium">{u.name}</div><div className="text-xs text-slate-500">{u.email}</div></td>
                      <td className="p-4">{u.customer?.displayName || '—'}</td>
                      <td className="p-4">{u.role?.name || '—'}</td>
                      <td className="p-4"><span className={`badge ${u.active ? 'badge-on' : 'badge-off'}`}>{u.active ? 'Active' : 'Inactive'}</span></td>
                      <td className="p-4 text-right">
                        <button className="text-navy-700 font-semibold hover:underline" onClick={() => toggleUser(u)}>{u.active ? 'Deactivate & Revoke' : 'Activate'}</button>
                      </td>
                    </tr>
                  ))}
                  {!(data?.portalUsers || []).length && <tr><td colSpan={5} className="p-8 text-center text-slate-500">No customer portal users invited yet.</td></tr>}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'bookings' && (
            <div className="space-y-6">
              <div className="card overflow-x-auto">
                <div className="p-4 border-b font-semibold text-navy-950">Pending Customer Booking Requests</div>
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-slate-500 text-left">
                    <tr><th className="p-4">Booking #</th><th className="p-4">Customer</th><th className="p-4">Route</th><th className="p-4">Status</th><th className="p-4 text-right">Review</th></tr>
                  </thead>
                  <tbody>
                    {(data?.pendingBookings || []).map((b: Row) => (
                      <tr key={b.id} className="border-t">
                        <td className="p-4 font-semibold">{b.bookingNumber}</td>
                        <td className="p-4">{b.customer?.displayName}</td>
                        <td className="p-4">{b.pickupCity} → {b.deliveryCity}</td>
                        <td className="p-4"><span className="badge bg-amber-100 text-amber-800">{b.customerRequestStatus || b.status}</span></td>
                        <td className="p-4 text-right space-x-2">
                          <button className="btn btn-primary text-xs py-1 px-2.5" onClick={() => reviewBooking(b.id, 'CONFIRM')}><Check size={14} /> Confirm</button>
                          <button className="btn btn-secondary text-xs py-1 px-2.5" onClick={() => reviewBooking(b.id, 'HOLD')}>Hold</button>
                          <button className="btn btn-secondary text-xs py-1 px-2.5 text-red-700" onClick={() => reviewBooking(b.id, 'REJECT')}><X size={14} /> Reject</button>
                        </td>
                      </tr>
                    ))}
                    {!(data?.pendingBookings || []).length && <tr><td colSpan={5} className="p-6 text-center text-slate-500">No pending customer booking requests.</td></tr>}
                  </tbody>
                </table>
              </div>

              <div className="card overflow-x-auto">
                <div className="p-4 border-b font-semibold text-navy-950">Pending Amendment &amp; Cancellation Requests</div>
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-slate-500 text-left">
                    <tr><th className="p-4">Booking #</th><th className="p-4">Customer</th><th className="p-4">Type</th><th className="p-4">Reason</th><th className="p-4 text-right">Action</th></tr>
                  </thead>
                  <tbody>
                    {(data?.pendingChanges || []).map((ch: Row) => (
                      <tr key={ch.id} className="border-t">
                        <td className="p-4 font-semibold">{ch.booking?.bookingNumber}</td>
                        <td className="p-4">{ch.customer?.displayName}</td>
                        <td className="p-4">{ch.requestType}</td>
                        <td className="p-4">{ch.reason}</td>
                        <td className="p-4 text-right space-x-2">
                          <button className="btn btn-primary text-xs py-1 px-2.5" onClick={() => reviewChange(ch.id, 'APPROVED')}>Approve</button>
                          <button className="btn btn-secondary text-xs py-1 px-2.5 text-red-700" onClick={() => reviewChange(ch.id, 'REJECTED')}>Reject</button>
                        </td>
                      </tr>
                    ))}
                    {!(data?.pendingChanges || []).length && <tr><td colSpan={5} className="p-6 text-center text-slate-500">No pending change requests.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'payments' && (
            <div className="card overflow-x-auto">
              <div className="p-4 border-b flex flex-wrap items-center justify-between gap-3">
                <span className="font-semibold text-navy-950">Customer-Reported External Payments (Pending Finance Verification)</span>
                <label className="text-xs flex items-center gap-2">
                  Target Cash/Bank Account:
                  <select className="field py-1 text-xs" value={selectedAccountId} onChange={e => setSelectedAccountId(e.target.value)}>
                    <option value="">Select account…</option>
                    {accounts.map(a => <option key={a.id} value={a.id}>{a.name} ({a.code})</option>)}
                  </select>
                </label>
              </div>
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-left">
                  <tr><th className="p-4">Customer</th><th className="p-4">Invoice</th><th className="p-4">Reference</th><th className="p-4">Amount (INR)</th><th className="p-4 text-right">Verify</th></tr>
                </thead>
                <tbody>
                  {(data?.pendingPayments || []).map((p: Row) => (
                    <tr key={p.id} className="border-t">
                      <td className="p-4">{p.customer?.displayName}</td>
                      <td className="p-4">{p.invoice?.invoiceNumber || 'On-Account'}</td>
                      <td className="p-4"><div className="font-mono text-xs">{p.paymentReference}</div><div className="text-xs text-slate-500">{p.paymentMethod}</div></td>
                      <td className="p-4 font-semibold">{p.amount}</td>
                      <td className="p-4 text-right space-x-2">
                        <button className="btn btn-primary text-xs py-1 px-2.5" disabled={!selectedAccountId} onClick={() => verifyPayment(p.id, 'VERIFIED')}>Verify &amp; Post Receipt</button>
                        <button className="btn btn-secondary text-xs py-1 px-2.5 text-red-700" onClick={() => verifyPayment(p.id, 'REJECTED')}>Reject</button>
                      </td>
                    </tr>
                  ))}
                  {!(data?.pendingPayments || []).length && <tr><td colSpan={5} className="p-8 text-center text-slate-500">No pending customer payment reports.</td></tr>}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'tickets' && (
            <div className="grid lg:grid-cols-2 gap-6">
              <div className="card overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-slate-500 text-left">
                    <tr><th className="p-4">Ticket #</th><th className="p-4">Customer</th><th className="p-4">Subject</th><th className="p-4">Status</th></tr>
                  </thead>
                  <tbody>
                    {(data?.tickets || []).map((t: Row) => (
                      <tr key={t.id} onClick={() => openTicket(t.id)} className={`border-t cursor-pointer hover:bg-slate-50 ${activeTicket?.id === t.id ? 'bg-blue-50/60' : ''}`}>
                        <td className="p-4 font-mono text-xs">{t.ticketNumber}</td>
                        <td className="p-4">{t.customer?.displayName}</td>
                        <td className="p-4 font-medium">{t.subject}</td>
                        <td className="p-4"><span className="badge bg-slate-100 text-slate-700">{t.status}</span></td>
                      </tr>
                    ))}
                    {!(data?.tickets || []).length && <tr><td colSpan={4} className="p-8 text-center text-slate-500">No customer support tickets.</td></tr>}
                  </tbody>
                </table>
              </div>
              <div className="card p-5">
                {activeTicket ? (
                  <>
                    <div className="flex justify-between items-start gap-3 pb-3 border-b">
                      <div>
                        <div className="text-xs font-mono text-slate-500">{activeTicket.ticketNumber} · {activeTicket.category}</div>
                        <h3 className="font-bold text-navy-950">{activeTicket.subject}</h3>
                      </div>
                      <select className="field py-1 text-xs max-w-44" value={activeTicket.status} onChange={e => updateTicketStatus(activeTicket.id, e.target.value)}>
                        {['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'RESOLVED', 'CLOSED'].map(s => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </div>
                    <div className="space-y-3 my-4 max-h-72 overflow-y-auto">
                      {(activeTicket.messages || []).map((m: Row) => (
                        <div key={m.id} className={`p-3 rounded-lg text-sm ${m.isInternalNote ? 'bg-amber-50 border border-amber-200' : m.senderType === 'CUSTOMER' ? 'bg-slate-100' : 'bg-blue-50'}`}>
                          <div className="text-xs font-semibold text-slate-600 mb-1">
                            {m.isInternalNote ? 'Internal Office Note (Hidden from Customer)' : m.senderType === 'CUSTOMER' ? 'Customer' : 'Transporter Reply'}
                          </div>
                          <div>{m.body}</div>
                        </div>
                      ))}
                    </div>
                    <form onSubmit={sendTicketReply} className="space-y-2">
                      <textarea className="field" rows={3} placeholder="Write a reply or internal note…" value={replyBody} onChange={e => setReplyBody(e.target.value)} />
                      <div className="flex items-center justify-between">
                        <label className="text-xs flex items-center gap-2">
                          <input type="checkbox" checked={replyInternal} onChange={e => setReplyInternal(e.target.checked)} />
                          Mark as confidential internal note (not visible to customer)
                        </label>
                        <button className="btn btn-primary text-xs"><MessageSquare size={14} /> Send</button>
                      </div>
                    </form>
                  </>
                ) : (
                  <div className="text-center text-slate-500 py-12 text-sm">Select a support ticket to inspect conversation history and reply.</div>
                )}
              </div>
            </div>
          )}

          {tab === 'corrections' && (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-left">
                  <tr><th className="p-4">Customer</th><th className="p-4">Field</th><th className="p-4">Requested Value</th><th className="p-4">Reason</th><th className="p-4 text-right">Action</th></tr>
                </thead>
                <tbody>
                  {(data?.corrections || []).map((c: Row) => (
                    <tr key={c.id} className="border-t">
                      <td className="p-4">{c.customer?.displayName}</td>
                      <td className="p-4 font-mono text-xs">{c.fieldName}</td>
                      <td className="p-4 font-medium">{c.requestedValue}</td>
                      <td className="p-4">{c.reason || '—'}</td>
                      <td className="p-4 text-right space-x-2">
                        <button className="btn btn-primary text-xs py-1 px-2.5" onClick={() => reviewCorrection(c.id, 'APPROVED')}>Approve</button>
                        <button className="btn btn-secondary text-xs py-1 px-2.5 text-red-700" onClick={() => reviewCorrection(c.id, 'REJECTED')}>Reject</button>
                      </td>
                    </tr>
                  ))}
                  {!(data?.corrections || []).length && <tr><td colSpan={5} className="p-8 text-center text-slate-500">No pending profile correction requests.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {inviting && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex items-center justify-center p-4">
          <form onSubmit={inviteUser} className="card p-6 w-full max-w-md space-y-4">
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-bold">Invite Portal User — {inviting.displayName}</h2>
              <button type="button" onClick={() => setInviting(null)}><X size={18} /></button>
            </div>
            <label className="block text-sm font-medium">Full name *<input required className="field mt-1" value={invForm.name} onChange={e => setInvForm({ ...invForm, name: e.target.value })} /></label>
            <label className="block text-sm font-medium">Email *<input required type="email" className="field mt-1" value={invForm.email} onChange={e => setInvForm({ ...invForm, email: e.target.value })} /></label>
            <label className="block text-sm font-medium">Phone<input className="field mt-1" value={invForm.phone} onChange={e => setInvForm({ ...invForm, phone: e.target.value })} /></label>
            <label className="block text-sm font-medium">Customer Portal Role *
              <select className="field mt-1" value={invForm.roleName} onChange={e => setInvForm({ ...invForm, roleName: e.target.value })}>
                {CUSTOMER_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <label className="block text-sm font-medium">Initial password (optional, 12+ chars for immediate activation)
              <input type="password" className="field mt-1" value={invForm.initialPassword} onChange={e => setInvForm({ ...invForm, initialPassword: e.target.value })} />
            </label>
            <div className="flex gap-3 pt-2">
              <button className="btn btn-primary">Send Invite</button>
              <button type="button" className="btn btn-secondary" onClick={() => setInviting(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
