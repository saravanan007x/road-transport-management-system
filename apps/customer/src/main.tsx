import React, { Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BarChart3, FileSpreadsheet, FileText, IndianRupee, LayoutDashboard, LifeBuoy, LogOut, PackageCheck, Settings, Truck } from 'lucide-react';
import './index.css';
import { clearPortalClientCaches, customerApi } from './api';
import { PortalLang, t } from './i18n/translations';
import { CustomerAuthScreen, PublicTrackingPage } from './pages/AuthPages';

const DashboardPage = lazy(() => import('./pages/DashboardPage').then(m => ({ default: m.DashboardPage })));
const QuotationsPage = lazy(() => import('./pages/QuotationsPage').then(m => ({ default: m.QuotationsPage })));
const BookingsPage = lazy(() => import('./pages/BookingsPage').then(m => ({ default: m.BookingsPage })));
const ShipmentsPage = lazy(() => import('./pages/ShipmentsPage').then(m => ({ default: m.ShipmentsPage })));
const DocumentsPage = lazy(() => import('./pages/DocumentsPage').then(m => ({ default: m.DocumentsPage })));
const FinancePage = lazy(() => import('./pages/FinancePage').then(m => ({ default: m.FinancePage })));
const SupportPage = lazy(() => import('./pages/SupportPage').then(m => ({ default: m.SupportPage })));
const ReportsPage = lazy(() => import('./pages/ReportsPage').then(m => ({ default: m.ReportsPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then(m => ({ default: m.SettingsPage })));

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15_000 } } });

function PortalShell() {
  const [me, setMe] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [authNotice, setAuthNotice] = useState('');
  const [lang, setLang] = useState<PortalLang>('en');

  async function loadMe() {
    setAuthNotice('');
    try {
      const m = await customerApi('/customer-portal/auth/me');
      setMe(m);
      if (m.preferredLanguage === 'ta' || m.preferredLanguage === 'en') setLang(m.preferredLanguage);
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadMe(); }, []);

  useEffect(() => {
    const onExpired = () => {
      queryClient.clear();
      clearPortalClientCaches();
      setMe(null);
      setAuthNotice('Your customer portal session expired or was revoked. Please sign in again.');
    };
    window.addEventListener('webd3:customer-session-expired', onExpired);
    return () => window.removeEventListener('webd3:customer-session-expired', onExpired);
  }, []);

  async function logout() {
    await customerApi('/customer-portal/auth/logout', { method: 'POST' }).catch(() => {});
    queryClient.clear();
    await clearPortalClientCaches();
    setMe(null);
  }

  if (loading) return <div className="min-h-screen flex items-center justify-center text-slate-500">Loading customer portal…</div>;
  if (!me) return <CustomerAuthScreen onReady={loadMe} initialNotice={authNotice} lang={lang} />;

  const perms: string[] = me.permissions || [];
  const nav = [
    { to: '/', key: 'dashboard', icon: LayoutDashboard, show: true },
    { to: '/quotations', key: 'quotations', icon: FileSpreadsheet, show: perms.includes('customer_portal.enquiries') },
    { to: '/bookings', key: 'bookings', icon: PackageCheck, show: perms.includes('customer_portal.bookings') },
    { to: '/shipments', key: 'shipments', icon: Truck, show: perms.includes('customer_portal.tracking') },
    { to: '/documents', key: 'documents', icon: FileText, show: perms.includes('customer_portal.documents') },
    { to: '/finance', key: 'finance', icon: IndianRupee, show: perms.includes('customer_portal.finance') },
    { to: '/support', key: 'support', icon: LifeBuoy, show: perms.includes('customer_portal.support') },
    { to: '/reports', key: 'reports', icon: BarChart3, show: perms.includes('customer_portal.reports') },
    { to: '/settings', key: 'settings', icon: Settings, show: true }
  ].filter(n => n.show);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header className="bg-white border-b sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-brand-700 text-white flex items-center justify-center shrink-0"><Truck size={18} /></div>
            <div className="truncate">
              <div className="font-bold text-slate-900 text-sm truncate">{me.customer?.displayName}</div>
              <div className="text-xs text-slate-500 truncate">{me.company?.name} · {me.roleName}</div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden sm:inline text-xs text-slate-600">{me.name}</span>
            <button className="btn btn-secondary text-xs py-1.5 px-3" onClick={logout}><LogOut size={14} /> {t(lang, 'signOut')}</button>
          </div>
        </div>
        <nav aria-label="Customer portal navigation" className="max-w-7xl mx-auto px-4 sm:px-6 flex gap-1 overflow-x-auto border-t bg-slate-50/70">
          {nav.map(item => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) => `flex items-center gap-1.5 px-3 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition ${isActive ? 'border-brand-700 text-brand-800 bg-white' : 'border-transparent text-slate-600 hover:text-slate-900'}`}
            >
              <item.icon size={15} /> {t(lang, item.key)}
            </NavLink>
          ))}
        </nav>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8">
        <Suspense fallback={<div className="card p-10 text-center text-slate-500">Loading view…</div>}>
          <Routes>
            <Route path="/" element={<DashboardPage me={me} />} />
            {perms.includes('customer_portal.enquiries') && <Route path="/quotations" element={<QuotationsPage />} />}
            {perms.includes('customer_portal.bookings') && <Route path="/bookings" element={<BookingsPage me={me} />} />}
            {perms.includes('customer_portal.tracking') && <Route path="/shipments" element={<ShipmentsPage />} />}
            {perms.includes('customer_portal.documents') && <Route path="/documents" element={<DocumentsPage />} />}
            {perms.includes('customer_portal.finance') && <Route path="/finance" element={<FinancePage />} />}
            {perms.includes('customer_portal.support') && <Route path="/support" element={<SupportPage />} />}
            {perms.includes('customer_portal.reports') && <Route path="/reports" element={<ReportsPage me={me} />} />}
            <Route path="/settings" element={<SettingsPage me={me} lang={lang} onLanguageChange={setLang} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}

if ('serviceWorker' in navigator && (import.meta as any).env?.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/track/:token" element={<PublicTrackingPage />} />
          <Route path="/*" element={<PortalShell />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>
);
