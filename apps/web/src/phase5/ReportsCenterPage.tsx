import React, { useEffect, useState } from 'react';
import { BarChart3, Download, ExternalLink, FileSpreadsheet, FileText } from 'lucide-react';
import { api } from '../api';
import { Me, Row } from '../phase2/shared';

export function ReportsCenterPage({ me, branchId, onNavigate }: { me: Me; branchId: string; onNavigate: (section: string) => void }) {
  const [catalog, setCatalog] = useState<Row[]>([]);
  const [category, setCategory] = useState('ALL');
  const [selectedKey, setSelectedKey] = useState('booking_register');
  const [fromDate, setFromDate] = useState(() => new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10));
  const [toDate, setToDate] = useState(() => new Date(Date.now() + 86400000).toISOString().slice(0, 10));
  const [report, setReport] = useState<Row | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/reports/catalog').then((items: Row[]) => {
      setCatalog(items);
      if (items.length && !items.some(i => i.key === selectedKey)) setSelectedKey(items[0].key);
    }).catch(e => setError(e.message));
  }, []);

  const buildQuery = () => {
    const p = new URLSearchParams();
    if (fromDate) p.set('fromDate', new Date(`${fromDate}T00:00:00.000Z`).toISOString());
    if (toDate) p.set('toDate', new Date(`${toDate}T23:59:59.999Z`).toISOString());
    if (branchId) p.set('branchId', branchId);
    return p.toString();
  };

  useEffect(() => {
    if (!selectedKey) return;
    setLoading(true);
    api(`/reports/${selectedKey}?${buildQuery()}`)
      .then(d => { setReport(d); setError(''); })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  }, [selectedKey, fromDate, toDate, branchId]);

  const categories = ['ALL', ...new Set(catalog.map(c => c.category))];
  const visibleCatalog = category === 'ALL' ? catalog : catalog.filter(c => c.category === category);
  const canExport = me.permissions.includes('reports.export');
  const qs = buildQuery();

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Management & Analytics / Reports Center</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Reports Center</h1>
          <p className="text-slate-500 mt-1">32 operational, fleet, compliance, financial, and PTL-allocated contribution reports reconciled with live database records.</p>
        </div>
        {canExport && report && (
          <div className="flex flex-wrap gap-2">
            <a className="btn btn-secondary text-sm inline-flex items-center gap-1" href={`/api/reports/${selectedKey}/export?format=csv&${qs}`} target="_blank" rel="noreferrer"><Download size={15} /> CSV</a>
            <a className="btn btn-secondary text-sm inline-flex items-center gap-1" href={`/api/reports/${selectedKey}/export?format=xlsx&${qs}`} target="_blank" rel="noreferrer"><FileSpreadsheet size={15} /> XLSX</a>
            <a className="btn btn-primary text-sm inline-flex items-center gap-1" href={`/api/reports/${selectedKey}/export?format=pdf&${qs}`} target="_blank" rel="noreferrer"><FileText size={15} /> Print PDF</a>
          </div>
        )}
      </div>

      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4 text-sm">{error}</div>}

      <div className="grid lg:grid-cols-4 gap-5">
        {/* Left Catalog Panel */}
        <div className="card p-4 space-y-3 h-fit min-w-0">
          <div className="text-xs font-semibold uppercase text-slate-500">Report Categories</div>
          <div className="flex flex-wrap gap-1.5">
            {categories.map(cat => (
              <button key={cat} className={`px-2.5 py-1 rounded text-xs font-medium ${category === cat ? 'bg-navy-900 text-white' : 'bg-slate-100 text-slate-700'}`} onClick={() => setCategory(cat)}>{cat}</button>
            ))}
          </div>
          <div className="divide-y max-h-[560px] overflow-y-auto pt-1">
            {visibleCatalog.map(item => (
              <button
                key={item.key}
                onClick={() => setSelectedKey(item.key)}
                className={`w-full text-left py-2.5 px-2 rounded text-sm ${selectedKey === item.key ? 'bg-blue-50 text-navy-950 font-semibold' : 'hover:bg-slate-50 text-slate-700'}`}
              >
                <div>{item.title}</div>
                <div className="text-[11px] text-slate-400 font-normal">{item.category}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Right Active Report Workspace */}
        <div className="lg:col-span-3 space-y-4 min-w-0">
          <div className="card p-4 flex flex-wrap gap-3 items-end justify-between">
            <div className="flex flex-wrap gap-3">
              <label className="text-xs font-medium">From Date<input type="date" className="field mt-1 text-sm" value={fromDate} onChange={e => setFromDate(e.target.value)} /></label>
              <label className="text-xs font-medium">To Date<input type="date" className="field mt-1 text-sm" value={toDate} onChange={e => setToDate(e.target.value)} /></label>
            </div>
            {report?.meta?.drilldownSection && (
              <button className="btn btn-secondary text-xs" onClick={() => onNavigate(report.meta.drilldownSection)}>
                <ExternalLink size={14} /> Open Source Module
              </button>
            )}
          </div>

          {loading ? (
            <div className="card p-12 text-center text-slate-500">Generating reconciled report…</div>
          ) : report && (
            <>
              <div className="card p-5">
                <div className="flex items-center gap-2 mb-1"><BarChart3 size={18} className="text-navy-700" /><h2 className="text-xl font-bold text-navy-950">{report.meta.title}</h2></div>
                <p className="text-xs text-slate-500 mb-4">{report.meta.description}</p>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {Object.entries(report.summary || {}).map(([k, v]) => (
                    <div key={k} className="bg-slate-50 rounded p-3 border">
                      <div className="text-[11px] uppercase text-slate-500">{k.replace(/([A-Z])/g, ' $1')}</div>
                      <div className="text-base font-bold text-navy-950 mt-0.5">{String(v)}</div>
                    </div>
                  ))}
                </div>
                {(report.disclosures || []).length > 0 && (
                  <div className="mt-4 bg-blue-50/70 text-blue-900 rounded p-3 text-xs space-y-1">
                    {report.disclosures.map((d: string, i: number) => <div key={i}>• {d}</div>)}
                  </div>
                )}
              </div>

              <div className="card overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>{(report.columns || []).map((c: Row) => <th key={c.key} className="text-left p-3.5 whitespace-nowrap">{c.label}</th>)}</tr>
                    </thead>
                    <tbody>
                      {(report.rows || []).length === 0 ? (
                        <tr><td colSpan={(report.columns || []).length || 1} className="p-10 text-center text-slate-400">No records found for selected date range and filters.</td></tr>
                      ) : report.rows.map((r: Row, idx: number) => (
                        <tr key={r.id || idx} className="border-t hover:bg-slate-50">
                          {(report.columns || []).map((c: Row) => <td key={c.key} className="p-3.5 whitespace-nowrap">{r[c.key] ?? '—'}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="border-t p-3 text-xs text-slate-500">{report.total} record(s) · Page {report.page}</div>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
