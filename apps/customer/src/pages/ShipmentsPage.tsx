import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, MapPin, Search, Trash2 } from 'lucide-react';
import { customerApi } from '../api';

export function ShipmentsPage() {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState('');
  const [error, setError] = useState('');

  const listQuery = useQuery({
    queryKey: ['cp-shipments', q],
    queryFn: () => customerApi(`/customer-portal/shipments${q ? `?q=${encodeURIComponent(q)}` : ''}`)
  });

  const detailQuery = useQuery({
    queryKey: ['cp-shipment', selectedId],
    queryFn: () => customerApi(`/customer-portal/shipments/${selectedId}`),
    enabled: Boolean(selectedId)
  });

  async function createShare() {
    if (!selectedId) return;
    setError('');
    try {
      const res = await customerApi(`/customer-portal/shipments/${selectedId}/share-link`, {
        method: 'POST',
        body: JSON.stringify({ label: 'Consignee tracking link', expiresInHours: 72 })
      });
      setShareUrl(`${window.location.origin}/track/${res.token}`);
      qc.invalidateQueries({ queryKey: ['cp-shipment', selectedId] });
    } catch (e) { setError((e as Error).message); }
  }

  async function revokeShare(linkId: string) {
    try {
      await customerApi(`/customer-portal/share-links/${linkId}`, { method: 'DELETE' });
      setShareUrl('');
      qc.invalidateQueries({ queryKey: ['cp-shipment', selectedId] });
    } catch (e) { setError((e as Error).message); }
  }

  const d = detailQuery.data;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Shipment Tracking &amp; Delivery Status</h1>
        <p className="text-sm text-slate-500">Search by consignment, booking, LR, or invoice reference to view live tracking milestones.</p>
      </div>
      {error && <div role="alert" className="bg-red-50 text-red-700 p-3 rounded-lg text-sm">{error}</div>}

      <div className="grid lg:grid-cols-5 gap-6">
        <div className="card lg:col-span-2 overflow-hidden">
          <div className="p-3 border-b relative">
            <Search size={16} className="absolute left-6 top-6 text-slate-400" />
            <input aria-label="Search shipments" className="field pl-9" placeholder="Search CN, Booking, LR, Invoice…" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <div className="divide-y max-h-[34rem] overflow-y-auto">
            {(listQuery.data?.items || []).map((c: any) => (
              <button key={c.id} onClick={() => { setSelectedId(c.id); setShareUrl(''); }} className={`w-full text-left p-4 hover:bg-slate-50 ${selectedId === c.id ? 'bg-brand-50/70' : ''}`}>
                <div className="flex justify-between items-center">
                  <span className="font-semibold text-sm text-slate-900">{c.consignmentNumber}</span>
                  <span className="badge bg-slate-100 text-slate-700">{c.status}</span>
                </div>
                <div className="text-xs text-slate-500 mt-1">{c.originCity} → {c.destinationCity} · {c.packageCount} pkg(s)</div>
              </button>
            ))}
            {!(listQuery.data?.items || []).length && <div className="p-8 text-center text-sm text-slate-500">No shipments found.</div>}
          </div>
        </div>

        <div className="card p-6 lg:col-span-3">
          {!selectedId ? (
            <div className="py-16 text-center text-slate-500 text-sm">Select a consignment to view its chronological tracking timeline, GPS source, and delivery status.</div>
          ) : detailQuery.isLoading ? (
            <div className="py-12 text-center text-slate-500 text-sm">Loading tracking details…</div>
          ) : d && (
            <div className="space-y-5">
              <div className="flex flex-wrap justify-between items-start gap-3 border-b pb-4">
                <div>
                  <h2 className="text-xl font-bold text-slate-900">{d.consignmentNumber}</h2>
                  <div className="text-sm text-slate-600">{d.originCity} → {d.destinationCity} · {d.goodsDescription}</div>
                </div>
                <button className="btn btn-secondary text-xs" onClick={createShare}><Link2 size={14} /> Create Public Share Link</button>
              </div>

              {shareUrl && (
                <div role="status" className="bg-brand-50 border border-brand-200 rounded-lg p-3 text-xs break-all">
                  <strong>Shareable read-only tracking URL (72h):</strong> <a className="underline text-brand-800" href={shareUrl} target="_blank" rel="noreferrer">{shareUrl}</a>
                </div>
              )}

              <div className="grid sm:grid-cols-2 gap-3 text-sm">
                <div className="bg-slate-50 rounded-lg p-3">
                  <div className="text-xs text-slate-500 flex items-center gap-1"><MapPin size={14} /> Latest Reported Position</div>
                  <div className="font-semibold mt-1">{d.currentLocation || 'Awaiting movement'}</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Source: {d.currentLocationSource || 'N/A'} {d.isGpsStale && <span className="text-amber-700 font-semibold">(Stale &gt;30m)</span>}
                  </div>
                </div>
                <div className="bg-slate-50 rounded-lg p-3">
                  <div className="text-xs text-slate-500">Vehicle &amp; Dispatch</div>
                  <div className="font-semibold mt-1">{d.tripSummary?.vehicleRegistration || 'Pending allocation'}</div>
                  <div className="text-xs text-slate-500 mt-0.5">{d.tripSummary ? `Trip ${d.tripSummary.tripNumber} (${d.tripSummary.status})` : 'No trip assigned yet'}</div>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-bold text-slate-800 mb-2">Chronological Timeline</h3>
                {(d.timeline || []).length === 0 ? (
                  <p className="text-sm text-slate-500">No tracking events recorded yet.</p>
                ) : (
                  <ol className="space-y-3 border-l-2 border-brand-200 pl-4">
                    {d.timeline.map((ev: any) => (
                      <li key={ev.id} className="text-sm">
                        <div className="font-semibold text-slate-900">{ev.status} — {ev.location}</div>
                        <div className="text-xs text-slate-500">
                          {new Date(ev.eventTime).toLocaleString('en-IN')} · <span className="font-medium">{ev.isLiveGps ? `GPS (${ev.source})` : 'Manual Update'}</span>
                          {ev.latitude != null && ev.longitude != null && ` · ${ev.latitude.toFixed(4)}, ${ev.longitude.toFixed(4)}`}
                        </div>
                        {ev.remarks && <div className="text-xs text-slate-600 mt-0.5">{ev.remarks}</div>}
                      </li>
                    ))}
                  </ol>
                )}
              </div>

              {(d.activeShareLinks || []).length > 0 && (
                <div className="border-t pt-4">
                  <h3 className="text-xs font-bold uppercase text-slate-500 mb-2">Active Public Share Links</h3>
                  <div className="space-y-2">
                    {d.activeShareLinks.map((l: any) => (
                      <div key={l.id} className="flex justify-between items-center text-xs bg-slate-50 rounded px-3 py-2">
                        <span>{l.label || 'Shared link'} · Expires {new Date(l.expiresAt).toLocaleDateString('en-IN')} · Views: {l.viewCount}</span>
                        <button className="text-red-700 font-semibold inline-flex items-center gap-1" onClick={() => revokeShare(l.id)}><Trash2 size={12} /> Revoke</button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
