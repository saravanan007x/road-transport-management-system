import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Globe, Plus, UserPlus } from 'lucide-react';
import { customerApi } from '../api';
import { PortalLang } from '../i18n/translations';

export function SettingsPage({ me, lang, onLanguageChange }: { me: any; lang: PortalLang; onLanguageChange: (l: PortalLang) => void }) {
  const qc = useQueryClient();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [corrForm, setCorrForm] = useState({ fieldName: 'phone', requestedValue: '', reason: '' });
  const [userForm, setUserForm] = useState({ name: '', email: '', roleName: 'Customer Shipment Viewer', initialPassword: '' });

  const profileQuery = useQuery({ queryKey: ['cp-profile'], queryFn: () => customerApi('/customer-portal/profile') });
  const notifQuery = useQuery({ queryKey: ['cp-notifications'], queryFn: () => customerApi('/customer-portal/notifications') });
  const canUsers = me.permissions.includes('customer_portal.users');
  const usersQuery = useQuery({ queryKey: ['cp-users'], queryFn: () => customerApi('/customer-portal/users'), enabled: canUsers });

  async function submitCorrection(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await customerApi('/customer-portal/profile/correction-requests', { method: 'POST', body: JSON.stringify(corrForm) });
      setNotice('Master-data correction request submitted for transporter review.');
      setCorrForm({ fieldName: 'phone', requestedValue: '', reason: '' });
      qc.invalidateQueries({ queryKey: ['cp-profile'] });
    } catch (err) { setError((err as Error).message); }
  }

  async function inviteUser(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const res = await customerApi('/customer-portal/users', {
        method: 'POST',
        body: JSON.stringify({ ...userForm, ...(userForm.initialPassword ? {} : { initialPassword: undefined }) })
      });
      setNotice(`Invited ${res.user.email} (${res.user.role?.name}).`);
      setUserForm({ name: '', email: '', roleName: 'Customer Shipment Viewer', initialPassword: '' });
      qc.invalidateQueries({ queryKey: ['cp-users'] });
    } catch (err) { setError((err as Error).message); }
  }

  async function setLanguage(next: PortalLang) {
    await customerApi('/customer-portal/profile/language', { method: 'PATCH', body: JSON.stringify({ preferredLanguage: next }) });
    onLanguageChange(next);
  }

  const org = profileQuery.data?.organization;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Organization Settings &amp; Notifications</h1>
        <p className="text-sm text-slate-500">Manage organization details, language preference, customer team roles, and portal alerts.</p>
      </div>
      {notice && <div role="status" className="bg-emerald-50 text-emerald-800 p-3 rounded-lg text-sm">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 p-3 rounded-lg text-sm">{error}</div>}

      <div className="grid lg:grid-cols-2 gap-6">
        {org && (
          <div className="card p-5 space-y-3">
            <h2 className="font-bold text-slate-900">Customer Organization Profile</h2>
            <dl className="text-sm divide-y">
              <div className="py-2 flex justify-between"><dt className="text-slate-500">Legal Name</dt><dd className="font-medium">{org.legalName}</dd></div>
              <div className="py-2 flex justify-between"><dt className="text-slate-500">Customer Code</dt><dd className="font-mono">{org.code}</dd></div>
              <div className="py-2 flex justify-between"><dt className="text-slate-500">GSTIN</dt><dd>{org.gstin || 'Not configured'}</dd></div>
              <div className="py-2 flex justify-between"><dt className="text-slate-500">Payment Terms</dt><dd>{org.paymentTerms || 'Standard'}</dd></div>
            </dl>
            <div className="pt-3 border-t flex items-center justify-between">
              <span className="text-sm font-medium flex items-center gap-1.5"><Globe size={15} /> Portal Language</span>
              <div className="flex gap-2">
                <button className={`px-3 py-1 rounded text-xs font-semibold ${lang === 'en' ? 'bg-brand-700 text-white' : 'bg-slate-100'}`} onClick={() => setLanguage('en')}>English</button>
                <button className={`px-3 py-1 rounded text-xs font-semibold ${lang === 'ta' ? 'bg-brand-700 text-white' : 'bg-slate-100'}`} onClick={() => setLanguage('ta')}>தமிழ்</button>
              </div>
            </div>
          </div>
        )}

        <form onSubmit={submitCorrection} className="card p-5 space-y-3">
          <h2 className="font-bold text-slate-900">Request Master-Data Correction</h2>
          <p className="text-xs text-slate-500">Changes to GSTIN, legal name, or billing terms require transporter office approval.</p>
          <label className="block text-sm font-medium">Field
            <select className="field mt-1" value={corrForm.fieldName} onChange={e => setCorrForm({ ...corrForm, fieldName: e.target.value })}>
              <option value="phone">Phone</option><option value="email">Email</option><option value="gstin">GSTIN</option><option value="legalName">Legal Name</option><option value="billingAddress">Billing Address</option>
            </select>
          </label>
          <label className="block text-sm font-medium">Requested New Value *<input required className="field mt-1" value={corrForm.requestedValue} onChange={e => setCorrForm({ ...corrForm, requestedValue: e.target.value })} /></label>
          <label className="block text-sm font-medium">Reason<input className="field mt-1" value={corrForm.reason} onChange={e => setCorrForm({ ...corrForm, reason: e.target.value })} /></label>
          <button type="submit" className="btn btn-secondary"><Plus size={15} /> Submit Correction Request</button>
        </form>
      </div>

      {canUsers && (
        <div className="card p-5 space-y-4">
          <h2 className="font-bold text-slate-900 flex items-center gap-2"><UserPlus size={18} /> Organization Users</h2>
          <form onSubmit={inviteUser} className="grid sm:grid-cols-4 gap-3 items-end">
            <label className="text-xs font-medium">Name *<input required className="field mt-1" value={userForm.name} onChange={e => setUserForm({ ...userForm, name: e.target.value })} /></label>
            <label className="text-xs font-medium">Email *<input required type="email" className="field mt-1" value={userForm.email} onChange={e => setUserForm({ ...userForm, email: e.target.value })} /></label>
            <label className="text-xs font-medium">Role
              <select className="field mt-1" value={userForm.roleName} onChange={e => setUserForm({ ...userForm, roleName: e.target.value })}>
                <option>Customer Administrator</option><option>Customer Booking Operator</option><option>Customer Shipment Viewer</option><option>Customer Finance User</option><option>Customer Auditor</option>
              </select>
            </label>
            <button type="submit" className="btn btn-primary">Invite Team Member</button>
          </form>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Name</th><th className="p-3">Email</th><th className="p-3">Role</th><th className="p-3">Status</th></tr></thead>
            <tbody>
              {(usersQuery.data?.items || []).map((u: any) => (
                <tr key={u.id} className="border-t"><td className="p-3 font-medium">{u.name}</td><td className="p-3">{u.email}</td><td className="p-3">{u.role?.name}</td><td className="p-3">{u.active ? 'Active' : 'Inactive'}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="card p-5">
        <div className="flex justify-between items-center mb-3">
          <h2 className="font-bold text-slate-900 flex items-center gap-2"><Bell size={17} /> Notifications ({notifQuery.data?.unreadCount || 0} unread)</h2>
          <button className="text-xs font-semibold text-brand-700 hover:underline" onClick={async () => { await customerApi('/customer-portal/notifications/read-all', { method: 'POST' }); qc.invalidateQueries({ queryKey: ['cp-notifications'] }); }}>Mark all read</button>
        </div>
        <div className="divide-y">
          {(notifQuery.data?.items || []).map((n: any) => (
            <div key={n.id} className={`py-3 text-sm ${n.readAt ? 'text-slate-500' : 'font-medium text-slate-900'}`}>
              <div>{n.title}</div>
              <div className="text-xs text-slate-500">{n.message}</div>
            </div>
          ))}
          {!(notifQuery.data?.items || []).length && <div className="py-6 text-center text-sm text-slate-500">No notifications yet.</div>}
        </div>
      </div>
    </div>
  );
}
