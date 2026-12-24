import React, { useEffect, useState } from 'react';
import { Bell, CheckCheck, Download, Plug, RefreshCw, Upload, X } from 'lucide-react';
import { api } from '../api';
import { Me, Row, StatusBadge } from '../phase2/shared';

export function NotificationsIntegrationsPage({
  me,
  branchId,
  mode,
  onNavigate
}: {
  me: Me;
  branchId: string;
  mode: 'notifications' | 'integrations' | 'imports';
  onNavigate: (section: string) => void;
}) {
  const [inbox, setInbox] = useState<{ unreadCount: number; items: Row[] }>({ unreadCount: 0, items: [] });
  const [prefs, setPrefs] = useState<Row>({});
  const [outbox, setOutbox] = useState<Row[]>([]);
  const [integrations, setIntegrations] = useState<Row[]>([]);
  const [intLogs, setIntLogs] = useState<Row[]>([]);
  const [imports, setImports] = useState<Row[]>([]);
  const [previewJob, setPreviewJob] = useState<Row | null>(null);
  const [csvText, setCsvText] = useState('');
  const [importEntity, setImportEntity] = useState('CUSTOMERS');
  const [addingInt, setAddingInt] = useState(false);
  const [intForm, setIntForm] = useState<Row>({ category: 'GPS', provider: '', displayName: '', enabled: true });
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const refresh = () => {
    if (mode === 'notifications') {
      Promise.all([api('/notifications/inbox'), api('/notifications/preferences'), api('/notifications/outbox')])
        .then(([inb, pr, ob]) => { setInbox(inb); setPrefs(pr); setOutbox(ob); setError(''); })
        .catch(e => setError(e.message));
    } else if (mode === 'integrations') {
      Promise.all([api('/integrations'), api('/integrations/logs')])
        .then(([ints, lgs]) => { setIntegrations(ints); setIntLogs(lgs); setError(''); })
        .catch(e => setError(e.message));
    } else {
      api('/imports').then(d => { setImports(d); setError(''); }).catch(e => setError(e.message));
    }
  };

  useEffect(refresh, [mode]);

  async function savePrefs(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/notifications/preferences', { method: 'POST', body: JSON.stringify(prefs) });
      setNotice('Notification preferences updated');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function runReminders() {
    try {
      const r = await api('/notifications/run-reminders', { method: 'POST' });
      setNotice(`Reminder sweep completed: ${r.notificationsGenerated} new notification(s) generated`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function processOutbox() {
    try {
      const r = await api('/notifications/outbox/process?force=true', { method: 'POST' });
      setNotice(`Outbox processed: ${r.delivered} delivered, ${r.failed} failed, ${r.deadLettered} dead-lettered`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function saveIntegration(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const payload: Row = {
        category: intForm.category,
        provider: intForm.provider,
        displayName: intForm.displayName,
        endpointUrl: intForm.endpointUrl || '',
        enabled: intForm.enabled !== false,
        generateWebhookSecret: Boolean(intForm.generateWebhookSecret)
      };
      if (intForm.apiKey) payload.credentials = { apiKey: intForm.apiKey };
      const created = await api('/integrations', { method: 'POST', body: JSON.stringify(payload) });
      setAddingInt(false);
      setNotice(created.oneTimeWebhookSecret ? `Integration saved. One-time webhook secret (copy now): ${created.oneTimeWebhookSecret}` : `Integration ${created.displayName} saved`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function testIntegration(id: string) {
    setError('');
    try {
      const res = await api(`/integrations/${id}/test`, { method: 'POST' });
      setNotice(`Connectivity test result (${res.healthStatus}): ${res.lastTestMessage}`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function runImportPreview(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const job = await api('/imports/preview', {
        method: 'POST',
        body: JSON.stringify({ entityType: importEntity, branchId: branchId || null, fileName: `${importEntity.toLowerCase()}_upload.csv`, csvText })
      });
      setPreviewJob(job);
      setNotice(`Dry-run preview ready: ${job.validRows} valid, ${job.invalidRows} invalid, ${job.duplicateRows} duplicates`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function applyImportJob(id: string) {
    setError('');
    try {
      const res = await api(`/imports/${id}/apply`, { method: 'POST' });
      setPreviewJob(res);
      setNotice(`Import applied transactionally: ${res.appliedRows} row(s) created`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  if (mode === 'notifications') {
    return (
      <>
        <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
          <div>
            <div className="text-sm text-slate-500">Platform & Tools / Notifications</div>
            <h1 className="text-3xl font-bold text-navy-950 mt-1">Notifications</h1>
            <p className="text-slate-500 mt-1">In-app alerts, channel preferences, automated reminder sweeps, and transactional outbox delivery logs.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-secondary text-sm" onClick={() => api('/notifications/inbox/read-all', { method: 'POST' }).then(refresh)}><CheckCheck size={16} /> Mark All Read</button>
            {me.permissions.includes('notifications.manage') && (
              <>
                <button className="btn btn-primary text-sm" onClick={runReminders}><Bell size={16} /> Run Reminder Sweep</button>
                <button className="btn btn-secondary text-sm" onClick={processOutbox}><RefreshCw size={16} /> Process Outbox</button>
              </>
            )}
          </div>
        </div>

        {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4 text-sm">{notice}</div>}
        {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4 text-sm">{error}</div>}

        <div className="grid lg:grid-cols-3 gap-5 mb-6">
          <div className="lg:col-span-2 card p-5">
            <h2 className="font-bold text-lg mb-3">Inbox ({inbox.unreadCount} unread)</h2>
            {inbox.items.length === 0 ? <p className="text-sm text-slate-500">No notifications yet. Run a reminder sweep to scan compliance, maintenance, PODs, and overdue invoices.</p> : (
              <div className="divide-y">
                {inbox.items.map(n => (
                  <div key={n.id} className={`py-3 flex justify-between gap-3 ${!n.readAt ? 'bg-blue-50/40 -mx-3 px-3 rounded' : ''}`}>
                    <div>
                      <div className="font-semibold text-sm">{n.title}</div>
                      <div className="text-xs text-slate-600 mt-0.5">{n.message}</div>
                      <div className="text-[11px] text-slate-400 mt-1">{new Date(n.createdAt).toLocaleString('en-IN')} · {n.eventType}</div>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0 text-xs">
                      {n.targetSection && <button className="text-navy-700 font-semibold" onClick={() => onNavigate(n.targetSection)}>Open Record</button>}
                      {!n.readAt && <button className="text-slate-500" onClick={() => api(`/notifications/inbox/${n.id}/read`, { method: 'PATCH' }).then(refresh)}>Mark Read</button>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <form onSubmit={savePrefs} className="card p-5 space-y-3">
            <h2 className="font-bold text-lg">Channel Preferences & Consent</h2>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={prefs.inAppEnabled !== false} onChange={e => setPrefs({ ...prefs, inAppEnabled: e.target.checked })} /> In-App Notifications</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(prefs.emailEnabled)} onChange={e => setPrefs({ ...prefs, emailEnabled: e.target.checked })} /> Email Alerts</label>
            <label className="flex items-center gap-2 text-xs text-slate-600 pl-5"><input type="checkbox" checked={Boolean(prefs.consentEmail)} onChange={e => setPrefs({ ...prefs, consentEmail: e.target.checked })} /> Email communication consent</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(prefs.whatsappEnabled)} onChange={e => setPrefs({ ...prefs, whatsappEnabled: e.target.checked })} /> WhatsApp Alerts</label>
            <label className="flex items-center gap-2 text-xs text-slate-600 pl-5"><input type="checkbox" checked={Boolean(prefs.consentWhatsapp)} onChange={e => setPrefs({ ...prefs, consentWhatsapp: e.target.checked })} /> WhatsApp consent</label>
            <label className="block text-sm font-medium pt-2">Timezone<input className="field mt-1" value={prefs.timezone || 'Asia/Kolkata'} onChange={e => setPrefs({ ...prefs, timezone: e.target.value })} /></label>
            <button className="btn btn-primary w-full text-sm">Save Preferences</button>
          </form>
        </div>

        <div className="card overflow-hidden">
          <div className="p-4 border-b font-bold">Transactional Outbox & Delivery Log</div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Channel / Event</th><th className="text-left p-4">Recipient</th><th className="text-left p-4">Status / Attempts</th><th className="text-left p-4">Provider / Error</th></tr></thead>
              <tbody>
                {outbox.length === 0 ? <tr><td colSpan={4} className="p-8 text-center text-slate-400">No external delivery records yet.</td></tr> : outbox.map(o => (
                  <tr key={o.id} className="border-t">
                    <td className="p-4 font-semibold">{o.channel}<div className="text-xs font-normal text-slate-500">{o.eventType}</div></td>
                    <td className="p-4 text-xs">{o.recipientAddress}</td>
                    <td className="p-4"><StatusBadge status={o.status} /><div className="text-xs text-slate-400 mt-1">Attempts: {o.attempts}/{o.maxAttempts}</div></td>
                    <td className="p-4 text-xs text-slate-600">{o.lastError || o.providerName || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </>
    );
  }

  if (mode === 'integrations') {
    return (
      <>
        <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
          <div>
            <div className="text-sm text-slate-500">Platform & Tools / Integrations</div>
            <h1 className="text-3xl font-bold text-navy-950 mt-1">Integrations</h1>
            <p className="text-slate-500 mt-1">Configure encrypted credentials, webhook authentication, replay protection, and run genuine connectivity tests.</p>
          </div>
          {me.permissions.includes('integrations.manage') && (
            <button className="btn btn-primary" onClick={() => { setIntForm({ category: 'GPS', provider: '', displayName: '', enabled: true, generateWebhookSecret: true }); setAddingInt(true); }}>
              <Plug size={17} /> Configure Provider
            </button>
          )}
        </div>

        {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4 text-sm break-all">{notice}</div>}
        {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4 text-sm">{error}</div>}

        <div className="card overflow-x-auto mb-6">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Category / Provider</th><th className="text-left p-4">Display Name</th><th className="text-left p-4">Credentials</th><th className="text-left p-4">Health</th><th className="text-right p-4">Action</th></tr></thead>
            <tbody>
              {integrations.length === 0 ? <tr><td colSpan={5} className="p-10 text-center text-slate-400">No external integrations configured yet.</td></tr> : integrations.map(i => (
                <tr key={i.id} className="border-t">
                  <td className="p-4 font-semibold">{i.category}<div className="text-xs font-normal text-slate-500">{i.provider}</div></td>
                  <td className="p-4">{i.displayName}<div className="text-xs text-slate-400">{i.endpointUrl || 'Inbound webhook / env configured'}</div></td>
                  <td className="p-4 text-xs">{i.hasCredentials ? 'Encrypted (Hidden)' : 'None'} {i.hasWebhookSecret ? '· Webhook Auth On' : ''}</td>
                  <td className="p-4"><StatusBadge status={i.healthStatus} /><div className="text-xs text-slate-500 mt-1 max-w-xs truncate">{i.lastTestMessage || 'Not tested'}</div></td>
                  <td className="p-4 text-right">{me.permissions.includes('integrations.manage') && <button className="text-navy-700 font-semibold text-xs" onClick={() => testIntegration(i.id)}>Test Connection</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card overflow-x-auto">
          <div className="p-4 border-b font-bold">Integration & Webhook Event Logs (Secrets Redacted)</div>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Provider</th><th className="text-left p-4">Direction / Event</th><th className="text-left p-4">External ID</th><th className="text-left p-4">Status</th><th className="text-left p-4">Message</th></tr></thead>
            <tbody>
              {intLogs.length === 0 ? <tr><td colSpan={5} className="p-8 text-center text-slate-400">No integration events recorded yet.</td></tr> : intLogs.map(l => (
                <tr key={l.id} className="border-t"><td className="p-4 font-semibold">{l.provider}</td><td className="p-4 text-xs">{l.direction} · {l.eventType}</td><td className="p-4 text-xs">{l.externalEventId || '—'}</td><td className="p-4"><StatusBadge status={l.status} /></td><td className="p-4 text-xs text-slate-600">{l.errorMessage || 'OK'}</td></tr>
              ))}
            </tbody>
          </table>
        </div>

        {addingInt && (
          <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setAddingInt(false); }}>
            <form onSubmit={saveIntegration} className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 space-y-4">
              <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">Configure Integration</h2><button type="button" onClick={() => setAddingInt(false)}><X size={20} /></button></div>
              <label className="block text-sm font-medium">Category *<select className="field mt-1" value={intForm.category} onChange={e => setIntForm({ ...intForm, category: e.target.value })}>{['GPS', 'MAPPING', 'EMAIL', 'SMS', 'WHATSAPP', 'ACCOUNTING', 'OBJECT_STORAGE', 'BANK_PAYMENT', 'E_INVOICE', 'E_WAY_BILL', 'MALWARE_SCANNER'].map(c => <option key={c}>{c}</option>)}</select></label>
              <label className="block text-sm font-medium">Provider Slug *<input required className="field mt-1" placeholder="e.g. fleetx, smtp-primary, tally-export" value={intForm.provider} onChange={e => setIntForm({ ...intForm, provider: e.target.value })} /></label>
              <label className="block text-sm font-medium">Display Name *<input required className="field mt-1" value={intForm.displayName} onChange={e => setIntForm({ ...intForm, displayName: e.target.value })} /></label>
              <label className="block text-sm font-medium">Endpoint URL (optional)<input type="url" className="field mt-1" value={intForm.endpointUrl || ''} onChange={e => setIntForm({ ...intForm, endpointUrl: e.target.value })} /></label>
              <label className="block text-sm font-medium">API Key / Secret (encrypted at rest, never shown again)<input type="password" className="field mt-1" value={intForm.apiKey || ''} onChange={e => setIntForm({ ...intForm, apiKey: e.target.value })} /></label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(intForm.generateWebhookSecret)} onChange={e => setIntForm({ ...intForm, generateWebhookSecret: e.target.checked })} /> Generate / rotate inbound webhook secret</label>
              <div className="flex gap-3 pt-4"><button className="btn btn-primary">Save Integration</button><button type="button" className="btn btn-secondary" onClick={() => setAddingInt(false)}>Cancel</button></div>
            </form>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <div className="mb-6">
        <div className="text-sm text-slate-500">Platform & Tools / Data Import</div>
        <h1 className="text-3xl font-bold text-navy-950 mt-1">Data Import</h1>
        <p className="text-slate-500 mt-1">Template downloads, dry-run CSV validation, duplicate detection, approval-gated Opening Balances, and transactional apply.</p>
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4 text-sm">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4 text-sm">{error}</div>}

      <form onSubmit={runImportPreview} className="card p-6 mb-6 space-y-4">
        <div className="flex flex-wrap gap-3 items-end justify-between">
          <label className="text-sm font-medium">Target Entity
            <select aria-label="Target entity" className="field mt-1 min-w-52" value={importEntity} onChange={e => setImportEntity(e.target.value)}>
              {['CUSTOMERS', 'TRANSPORTERS', 'VEHICLES', 'DRIVERS', 'MASTERS', 'RATE_CARDS', 'OPENING_BALANCES'].map(ent => <option key={ent}>{ent}</option>)}
            </select>
          </label>
          <a className="btn btn-secondary text-sm inline-flex items-center gap-1" href={`/api/imports/template/${importEntity}`} target="_blank" rel="noreferrer"><Download size={16} /> Download CSV Template</a>
        </div>
        <label className="block text-sm font-medium">Paste CSV Content (header row + data rows)
          <textarea required rows={6} className="field mt-1 font-mono text-xs" placeholder="code,legalName,displayName,category&#10;IMP-001,Imported Logistics Pvt Ltd,Imported Logistics,Corporate" value={csvText} onChange={e => setCsvText(e.target.value)} />
        </label>
        <div className="flex gap-3">
          <button className="btn btn-primary"><Upload size={16} /> Run Dry-Run Preview</button>
          {previewJob && previewJob.status === 'PREVIEWED' && !previewJob.requiresApproval && previewJob.validRows > 0 && (
            <button type="button" className="btn btn-secondary" onClick={() => applyImportJob(previewJob.id)}>Apply Valid Rows ({previewJob.validRows})</button>
          )}
        </div>
      </form>

      {previewJob && (
        <div className="card p-5 mb-6">
          <div className="flex justify-between items-center mb-3">
            <h2 className="font-bold">Preview Summary: {previewJob.entityType}</h2>
            <StatusBadge status={previewJob.status} />
          </div>
          <div className="text-sm text-slate-600 mb-3">Total: {previewJob.totalRows} · Valid: <strong>{previewJob.validRows}</strong> · Invalid: <strong className="text-red-700">{previewJob.invalidRows}</strong> · Duplicates: <strong className="text-amber-700">{previewJob.duplicateRows}</strong></div>
          {(previewJob.errorReport || []).length > 0 && (
            <div className="bg-red-50 rounded p-3 text-xs text-red-800 space-y-1">
              {previewJob.errorReport.map((er: Row, idx: number) => <div key={idx}>Row {er.rowNumber} ({er.status}): {(er.errors || []).join('; ')}</div>)}
            </div>
          )}
        </div>
      )}

      <div className="card overflow-x-auto">
        <div className="p-4 border-b font-bold">Recent Import Jobs</div>
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Entity</th><th className="text-left p-4">File</th><th className="text-left p-4">Valid / Invalid / Dup</th><th className="text-left p-4">Status</th><th className="text-right p-4">Actions</th></tr></thead>
          <tbody>
            {imports.length === 0 ? <tr><td colSpan={5} className="p-8 text-center text-slate-400">No import jobs yet.</td></tr> : imports.map(j => (
              <tr key={j.id} className="border-t">
                <td className="p-4 font-semibold">{j.entityType}</td>
                <td className="p-4 text-xs">{j.fileName}</td>
                <td className="p-4 text-xs">{j.validRows} / {j.invalidRows} / {j.duplicateRows} (Applied: {j.appliedRows})</td>
                <td className="p-4"><StatusBadge status={j.status} /></td>
                <td className="p-4 text-right space-x-2 text-xs">
                  {j.status === 'PREVIEWED' && j.requiresApproval && me.permissions.includes('imports.approve') && <button className="text-emerald-700 font-semibold" onClick={() => api(`/imports/${j.id}/approve`, { method: 'PATCH' }).then(refresh)}>Approve</button>}
                  {((j.status === 'PREVIEWED' && !j.requiresApproval) || j.status === 'APPROVED') && j.validRows > 0 && <button className="text-navy-700 font-semibold" onClick={() => applyImportJob(j.id)}>Apply</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
