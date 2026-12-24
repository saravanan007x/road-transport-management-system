import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CreditCard, Download } from 'lucide-react';
import { customerApi, portalDownloadUrl } from '../api';

export function FinancePage() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [payForm, setPayForm] = useState({
    invoiceId: '',
    amount: '',
    paymentDate: new Date().toISOString().slice(0, 10),
    paymentMethod: 'NEFT_RTGS',
    paymentReference: '',
    bankOrUpiInfo: ''
  });

  const invQuery = useQuery({ queryKey: ['cp-invoices'], queryFn: () => customerApi('/customer-portal/finance/invoices') });
  const stmtQuery = useQuery({ queryKey: ['cp-statement'], queryFn: () => customerApi('/customer-portal/finance/statement') });

  async function reportPayment(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const res = await customerApi('/customer-portal/finance/payment-reports', {
        method: 'POST',
        body: JSON.stringify({
          invoiceId: payForm.invoiceId || null,
          amount: Number(payForm.amount),
          paymentDate: new Date(payForm.paymentDate + 'T00:00:00.000Z').toISOString(),
          paymentMethod: payForm.paymentMethod,
          paymentReference: payForm.paymentReference,
          bankOrUpiInfo: payForm.bankOrUpiInfo || undefined
        })
      });
      setNotice(`Payment reference ${res.paymentReference} submitted with status PENDING_VERIFICATION. Balance updates once verified by transporter finance.`);
      setPayForm({ ...payForm, amount: '', paymentReference: '', bankOrUpiInfo: '' });
      qc.invalidateQueries({ queryKey: ['cp-statement'] });
      qc.invalidateQueries({ queryKey: ['cp-invoices'] });
    } catch (err) { setError((err as Error).message); }
  }

  async function dispute(inv: any) {
    const message = prompt(`Describe billing clarification needed for ${inv.invoiceNumber}:`);
    if (!message) return;
    try {
      const tkt = await customerApi(`/customer-portal/finance/invoices/${inv.id}/dispute`, { method: 'POST', body: JSON.stringify({ message }) });
      setNotice(`Billing dispute ticket ${tkt.ticketNumber} created.`);
    } catch (err) { setError((err as Error).message); }
  }

  const s = stmtQuery.data?.summary;
  const a = stmtQuery.data?.aging;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Invoices, Payments &amp; Account Statement</h1>
        <p className="text-sm text-slate-500">Review finalized freight invoices, report external bank/UPI transfers, and reconcile verified receipts.</p>
      </div>

      {notice && <div role="status" className="bg-emerald-50 text-emerald-800 p-3 rounded-lg text-sm">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 p-3 rounded-lg text-sm">{error}</div>}

      {s && (
        <div className="grid sm:grid-cols-3 gap-4">
          <div className="card p-4"><div className="text-xs text-slate-500">Total Invoiced</div><div className="text-2xl font-bold mt-1">INR {s.totalInvoiced}</div></div>
          <div className="card p-4"><div className="text-xs text-slate-500">Verified Receipts</div><div className="text-2xl font-bold text-emerald-700 mt-1">INR {s.totalVerifiedReceipts}</div></div>
          <div className="card p-4"><div className="text-xs text-slate-500">Current Outstanding</div><div className="text-2xl font-bold text-brand-800 mt-1">INR {s.totalOutstanding}</div></div>
        </div>
      )}

      {a && (
        <div className="card p-4">
          <div className="text-xs font-bold uppercase text-slate-500 mb-2">Receivables Aging Summary (INR)</div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-sm">
            <div><span className="text-xs text-slate-500 block">Current</span><strong>{a.current}</strong></div>
            <div><span className="text-xs text-slate-500 block">1–30 Days</span><strong>{a.days1To30}</strong></div>
            <div><span className="text-xs text-slate-500 block">31–60 Days</span><strong>{a.days31To60}</strong></div>
            <div><span className="text-xs text-slate-500 block">61–90 Days</span><strong>{a.days61To90}</strong></div>
            <div><span className="text-xs text-slate-500 block">90+ Days</span><strong className="text-red-700">{a.days90Plus}</strong></div>
          </div>
        </div>
      )}

      <div className="card overflow-x-auto">
        <div className="p-4 border-b font-bold text-slate-900">Finalized Freight Invoices</div>
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500 text-left">
            <tr><th className="p-4">Invoice #</th><th className="p-4">Due Date</th><th className="p-4">Total</th><th className="p-4">Balance</th><th className="p-4">Status</th><th className="p-4 text-right">Actions</th></tr>
          </thead>
          <tbody>
            {(invQuery.data?.items || []).map((inv: any) => (
              <tr key={inv.id} className="border-t">
                <td className="p-4 font-semibold">{inv.invoiceNumber}</td>
                <td className="p-4">{new Date(inv.dueDate).toLocaleDateString('en-IN')}</td>
                <td className="p-4">INR {inv.totalAmount}</td>
                <td className="p-4 font-semibold">INR {inv.balanceAmount}</td>
                <td className="p-4"><span className="badge bg-slate-100 text-slate-700">{inv.status}</span></td>
                <td className="p-4 text-right space-x-2 whitespace-nowrap">
                  <a className="btn btn-secondary text-xs py-1 px-2" href={portalDownloadUrl(`/customer-portal/finance/invoices/${inv.id}/pdf`)} target="_blank" rel="noreferrer"><Download size={13} /> PDF</a>
                  <button className="btn btn-secondary text-xs py-1 px-2" onClick={() => dispute(inv)}><AlertTriangle size={13} /> Clarify</button>
                </td>
              </tr>
            ))}
            {!(invQuery.data?.items || []).length && <tr><td colSpan={6} className="p-8 text-center text-slate-500">No finalized invoices yet.</td></tr>}
          </tbody>
        </table>
      </div>

      <form onSubmit={reportPayment} className="card p-5 space-y-4">
        <div className="flex items-center gap-2 font-bold text-slate-900"><CreditCard size={18} /> Report External Payment (Bank / NEFT / RTGS / UPI)</div>
        <p className="text-xs text-slate-500">Reported payments remain <strong>Pending Finance Verification</strong> until confirmed against the transport provider’s bank statement. Online payment gateway integration is not active in this environment.</p>
        <div className="grid sm:grid-cols-3 gap-3">
          <label className="text-sm font-medium">Invoice (optional)
            <select className="field mt-1" value={payForm.invoiceId} onChange={e => setPayForm({ ...payForm, invoiceId: e.target.value })}>
              <option value="">On-account payment</option>
              {(invQuery.data?.items || []).filter((i: any) => Number(i.balanceAmount) > 0).map((i: any) => (
                <option key={i.id} value={i.id}>{i.invoiceNumber} (Bal: INR {i.balanceAmount})</option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium">Amount (INR) *<input required type="number" step="0.01" min="0.01" className="field mt-1" value={payForm.amount} onChange={e => setPayForm({ ...payForm, amount: e.target.value })} /></label>
          <label className="text-sm font-medium">Payment Date *<input required type="date" className="field mt-1" value={payForm.paymentDate} onChange={e => setPayForm({ ...payForm, paymentDate: e.target.value })} /></label>
          <label className="text-sm font-medium">Method
            <select className="field mt-1" value={payForm.paymentMethod} onChange={e => setPayForm({ ...payForm, paymentMethod: e.target.value })}>
              <option value="NEFT_RTGS">NEFT / RTGS</option><option value="UPI">UPI</option><option value="BANK_TRANSFER">Bank Transfer</option><option value="CHEQUE">Cheque</option>
            </select>
          </label>
          <label className="text-sm font-medium">UTR / Reference Number *<input required className="field mt-1" value={payForm.paymentReference} onChange={e => setPayForm({ ...payForm, paymentReference: e.target.value })} /></label>
          <label className="text-sm font-medium">Bank / UPI Note<input className="field mt-1" value={payForm.bankOrUpiInfo} onChange={e => setPayForm({ ...payForm, bankOrUpiInfo: e.target.value })} /></label>
        </div>
        <button type="submit" className="btn btn-primary">Submit Payment Report</button>
      </form>
    </div>
  );
}
