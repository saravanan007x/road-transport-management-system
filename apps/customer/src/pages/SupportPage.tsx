import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare, Plus } from 'lucide-react';
import { customerApi } from '../api';

export function SupportPage() {
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ category: 'SHIPMENT_DELAY', priority: 'MEDIUM', subject: '', message: '' });
  const [reply, setReply] = useState('');
  const [error, setError] = useState('');

  const listQuery = useQuery({ queryKey: ['cp-tickets'], queryFn: () => customerApi('/customer-portal/support/tickets') });
  const detailQuery = useQuery({
    queryKey: ['cp-ticket', selectedId],
    queryFn: () => customerApi(`/customer-portal/support/tickets/${selectedId}`),
    enabled: Boolean(selectedId)
  });

  async function createTicket(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const created = await customerApi('/customer-portal/support/tickets', { method: 'POST', body: JSON.stringify(form) });
      setCreating(false);
      setForm({ category: 'SHIPMENT_DELAY', priority: 'MEDIUM', subject: '', message: '' });
      setSelectedId(created.id);
      qc.invalidateQueries({ queryKey: ['cp-tickets'] });
    } catch (err) { setError((err as Error).message); }
  }

  async function sendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedId || !reply.trim()) return;
    try {
      await customerApi(`/customer-portal/support/tickets/${selectedId}/messages`, { method: 'POST', body: JSON.stringify({ body: reply.trim() }) });
      setReply('');
      qc.invalidateQueries({ queryKey: ['cp-ticket', selectedId] });
    } catch (err) { setError((err as Error).message); }
  }

  async function reopen() {
    if (!selectedId) return;
    await customerApi(`/customer-portal/support/tickets/${selectedId}/reopen`, { method: 'PATCH' });
    qc.invalidateQueries({ queryKey: ['cp-ticket', selectedId] });
    qc.invalidateQueries({ queryKey: ['cp-tickets'] });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Support &amp; Disputes</h1>
          <p className="text-sm text-slate-500">Raise shipment, POD, or billing requests and track office responses.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating(!creating)}><Plus size={16} /> New Support Ticket</button>
      </div>
      {error && <div role="alert" className="bg-red-50 text-red-700 p-3 rounded-lg text-sm">{error}</div>}

      {creating && (
        <form onSubmit={createTicket} className="card p-5 space-y-3 max-w-2xl">
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="text-sm font-medium">Category
              <select className="field mt-1" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
                {['SHIPMENT_DELAY', 'DAMAGE_OR_SHORTAGE', 'POD_REQUEST', 'BILLING_DISPUTE', 'BOOKING_HELP', 'ACCOUNT_ACCESS', 'OTHER'].map(c => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="text-sm font-medium">Priority
              <select className="field mt-1" value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })}>
                {['LOW', 'MEDIUM', 'HIGH', 'URGENT'].map(p => <option key={p}>{p}</option>)}
              </select>
            </label>
          </div>
          <label className="block text-sm font-medium">Subject *<input required className="field mt-1" value={form.subject} onChange={e => setForm({ ...form, subject: e.target.value })} /></label>
          <label className="block text-sm font-medium">Message *<textarea required className="field mt-1" rows={3} value={form.message} onChange={e => setForm({ ...form, message: e.target.value })} /></label>
          <button type="submit" className="btn btn-primary">Submit Ticket</button>
        </form>
      )}

      <div className="grid lg:grid-cols-2 gap-6">
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-left">
              <tr><th className="p-3">Ticket #</th><th className="p-3">Subject</th><th className="p-3">Status</th></tr>
            </thead>
            <tbody>
              {(listQuery.data?.items || []).map((t: any) => (
                <tr key={t.id} onClick={() => setSelectedId(t.id)} className={`border-t cursor-pointer hover:bg-slate-50 ${selectedId === t.id ? 'bg-brand-50/60' : ''}`}>
                  <td className="p-3 font-mono text-xs">{t.ticketNumber}</td>
                  <td className="p-3 font-medium">{t.subject}</td>
                  <td className="p-3"><span className="badge bg-slate-100 text-slate-700">{t.status}</span></td>
                </tr>
              ))}
              {!(listQuery.data?.items || []).length && <tr><td colSpan={3} className="p-8 text-center text-slate-500">No support tickets yet.</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="card p-5">
          {detailQuery.data ? (
            <div className="space-y-4">
              <div className="flex justify-between items-start border-b pb-3">
                <div>
                  <div className="text-xs font-mono text-slate-500">{detailQuery.data.ticketNumber} · {detailQuery.data.category}</div>
                  <h2 className="font-bold text-slate-900">{detailQuery.data.subject}</h2>
                </div>
                {detailQuery.data.status === 'CLOSED' && <button className="btn btn-secondary text-xs" onClick={reopen}>Reopen</button>}
              </div>
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {(detailQuery.data.messages || []).map((m: any) => (
                  <div key={m.id} className={`p-3 rounded-lg text-sm ${m.senderType === 'CUSTOMER' ? 'bg-brand-50' : 'bg-slate-100'}`}>
                    <div className="text-xs font-semibold text-slate-600 mb-1">{m.senderType === 'CUSTOMER' ? 'You' : 'Transport Office'}</div>
                    <div>{m.body}</div>
                  </div>
                ))}
              </div>
              {detailQuery.data.status !== 'CLOSED' && (
                <form onSubmit={sendReply} className="flex gap-2">
                  <input className="field" placeholder="Write a reply…" value={reply} onChange={e => setReply(e.target.value)} />
                  <button className="btn btn-primary"><MessageSquare size={15} /> Send</button>
                </form>
              )}
            </div>
          ) : (
            <div className="py-12 text-center text-sm text-slate-500">Select a ticket to view updates and reply.</div>
          )}
        </div>
      </div>
    </div>
  );
}
