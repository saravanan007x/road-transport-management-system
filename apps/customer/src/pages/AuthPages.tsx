import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { MapPin, Package, ShieldCheck, Truck } from 'lucide-react';
import { customerApi } from '../api';
import { PortalLang, t } from '../i18n/translations';

export function CustomerAuthScreen({ onReady, initialNotice, lang }: { onReady: () => void; initialNotice?: string; lang: PortalLang }) {
  const [mode, setMode] = useState<'login' | 'activate' | 'forgot' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(initialNotice || '');

  useEffect(() => { if (initialNotice) setNotice(initialNotice); }, [initialNotice]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (mode === 'login') {
        await customerApi('/customer-portal/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
        onReady();
      } else if (mode === 'activate') {
        const res = await customerApi('/customer-portal/auth/activate', { method: 'POST', body: JSON.stringify({ token, password }) });
        setMode('login');
        setPassword('');
        setNotice(res.message || 'Account activated. Sign in to continue.');
      } else if (mode === 'forgot') {
        const res = await customerApi('/customer-portal/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) });
        setMode('reset');
        setNotice(res.developmentResetToken ? `Dev reset token: ${res.developmentResetToken}` : res.message);
      } else {
        await customerApi('/customer-portal/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, password }) });
        setMode('login');
        setPassword('');
        setNotice('Password updated. Sign in with your new password.');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen grid lg:grid-cols-2 bg-slate-50">
      <div className="hidden lg:flex bg-gradient-to-br from-brand-900 via-brand-800 to-slate-900 text-white p-14 flex-col justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center"><Truck size={22} /></div>
          <span className="text-xl font-bold tracking-tight">Web D3 <span className="text-brand-100">Customer Portal</span></span>
        </div>
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-brand-100 bg-white/10 px-3 py-1 rounded-full mb-5">
            <ShieldCheck size={14} /> Enterprise Self-Service Logistics
          </div>
          <h1 className="text-4xl font-bold leading-tight max-w-lg">Track shipments, approve quotations, and manage freight billing in one place.</h1>
          <p className="text-slate-200 mt-5 max-w-md text-base">Direct, tenant-isolated access to your company’s transport enquiries, bookings, Lorry Receipts, verified PODs, and account statements.</p>
        </div>
        <div className="text-xs text-slate-300">Powered by Web D3 Solutions Transportation Management System</div>
      </div>

      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-md card p-8">
          <div className="lg:hidden flex items-center gap-2 text-brand-800 font-bold text-lg mb-6"><Truck size={20} /> {t(lang, 'brand')}</div>
          <h2 className="text-2xl font-bold text-slate-900">
            {mode === 'login' ? t(lang, 'signIn') : mode === 'activate' ? t(lang, 'activateAccount') : mode === 'forgot' ? t(lang, 'forgotPassword') : t(lang, 'resetPassword')}
          </h2>
          <p className="text-sm text-slate-500 mt-1 mb-6">
            {mode === 'login' ? 'Sign in with your invited customer organization account.' : 'Complete the fields below to manage your portal credentials.'}
          </p>

          {notice && <div role="status" className="bg-brand-50 border border-brand-100 text-brand-900 rounded-lg p-3 text-sm mb-4 break-all">{notice}</div>}
          {error && <div role="alert" className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-3 text-sm mb-4">{error}</div>}

          <form onSubmit={submit} className="space-y-4">
            {(mode === 'login' || mode === 'forgot') && (
              <label className="block text-sm font-medium text-slate-700">
                Work Email
                <input required type="email" className="field mt-1" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@company.com" />
              </label>
            )}
            {(mode === 'activate' || mode === 'reset') && (
              <label className="block text-sm font-medium text-slate-700">
                {mode === 'activate' ? 'Invitation Activation Token' : 'Password Reset Token'}
                <input required className="field mt-1 font-mono text-xs" value={token} onChange={e => setToken(e.target.value)} />
              </label>
            )}
            {mode !== 'forgot' && (
              <label className="block text-sm font-medium text-slate-700">
                {mode === 'login' ? 'Password' : 'New Password (12+ characters)'}
                <input required type="password" className="field mt-1" value={password} onChange={e => setPassword(e.target.value)} />
              </label>
            )}
            <button type="submit" disabled={busy} className="btn btn-primary w-full py-2.5">
              {busy ? 'Please wait…' : mode === 'login' ? t(lang, 'signIn') : mode === 'activate' ? t(lang, 'activateAccount') : mode === 'forgot' ? 'Send reset instructions' : t(lang, 'resetPassword')}
            </button>
          </form>

          <div className="flex flex-wrap gap-4 mt-6 pt-5 border-t text-xs font-medium text-brand-700">
            <button type="button" onClick={() => { setMode('login'); setError(''); }}>{t(lang, 'signIn')}</button>
            <button type="button" onClick={() => { setMode('activate'); setError(''); }}>{t(lang, 'activateAccount')}</button>
            <button type="button" onClick={() => { setMode('forgot'); setError(''); }}>{t(lang, 'forgotPassword')}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function PublicTrackingPage() {
  const { token } = useParams();
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!token) return;
    customerApi(`/public/track/${encodeURIComponent(token)}`)
      .then(d => { setData(d); setError(''); })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  }, [token]);

  return (
    <div className="min-h-screen bg-slate-50 py-10 px-4">
      <div className="max-w-2xl mx-auto">
        <div className="flex items-center gap-2 text-brand-800 font-bold text-lg mb-6"><Truck size={22} /> Web D3 Shared Shipment Tracking</div>
        {loading ? (
          <div className="card p-10 text-center text-slate-500">Checking shipment status…</div>
        ) : error ? (
          <div className="card p-8 text-center">
            <div className="text-red-700 font-semibold mb-2">Tracking Link Unavailable</div>
            <p className="text-sm text-slate-500">{error}</p>
          </div>
        ) : data && (
          <div className="card p-6 space-y-6">
            <div className="flex flex-wrap justify-between items-start gap-4 border-b pb-4">
              <div>
                <div className="text-xs text-slate-500">{data.transporterName}</div>
                <h1 className="text-2xl font-bold text-slate-900 mt-0.5">{data.consignmentNumber}</h1>
                <div className="text-sm text-slate-600 mt-1">{data.originCity} → {data.destinationCity} · {data.packageCount} pkg(s)</div>
              </div>
              <span className="badge bg-brand-100 text-brand-900 text-sm px-3 py-1">{data.status}</span>
            </div>

            <div className="grid sm:grid-cols-2 gap-4 text-sm">
              <div className="bg-slate-50 rounded-lg p-3">
                <div className="text-xs text-slate-500 flex items-center gap-1"><MapPin size={14} /> Current Reported Location</div>
                <div className="font-semibold text-slate-900 mt-1">{data.currentLocation || 'Awaiting movement update'}</div>
                {data.currentLocationSource && <div className="text-xs text-slate-500 mt-0.5">Source: {data.currentLocationSource}</div>}
              </div>
              <div className="bg-slate-50 rounded-lg p-3">
                <div className="text-xs text-slate-500 flex items-center gap-1"><Package size={14} /> Delivery Schedule</div>
                <div className="font-semibold text-slate-900 mt-1">
                  {data.deliveredAt ? `Delivered ${new Date(data.deliveredAt).toLocaleString('en-IN')}` : data.expectedDeliveryDate ? `Expected ${new Date(data.expectedDeliveryDate).toLocaleDateString('en-IN')}` : 'Schedule pending'}
                </div>
              </div>
            </div>

            <div>
              <h2 className="text-sm font-semibold text-slate-700 mb-3">Shipment Milestones</h2>
              {(data.milestones || []).length === 0 ? (
                <p className="text-sm text-slate-500">No tracking milestones recorded yet.</p>
              ) : (
                <ol className="space-y-3 border-l-2 border-brand-100 pl-4">
                  {data.milestones.map((m: any, idx: number) => (
                    <li key={idx} className="text-sm">
                      <div className="font-semibold text-slate-900">{m.status} — {m.location}</div>
                      <div className="text-xs text-slate-500">{new Date(m.eventTime).toLocaleString('en-IN')} · {m.source}</div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
            <div className="text-xs text-slate-400 border-t pt-3">This read-only link displays minimal non-sensitive shipment milestones only.</div>
          </div>
        )}
      </div>
    </div>
  );
}
