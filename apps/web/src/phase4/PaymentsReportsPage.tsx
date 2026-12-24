import React, { useEffect, useState } from 'react';
import { CreditCard, Download, Landmark, Lock, Plus, Unlock, X } from 'lucide-react';
import { api } from '../api';
import { fmtDate, fmtMoney, Me, Row, StatusBadge } from '../phase2/shared';

export function PaymentsReportsPage({ me, branchId, mode }: { me: Me; branchId: string; mode: 'receipts' | 'payments' | 'receivables' | 'payables' | 'cash_bank' }) {
  const [payments, setPayments] = useState<Row[]>([]);
  const [aging, setAging] = useState<Row | null>(null);
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [periods, setPeriods] = useState<Row[]>([]);
  const [tb, setTb] = useState<Row | null>(null);
  const [branches, setBranches] = useState<Row[]>([]);
  const [customers, setCustomers] = useState<Row[]>([]);
  const [transporters, setTransporters] = useState<Row[]>([]);
  const [openInvoices, setOpenInvoices] = useState<Row[]>([]);
  const [openBills, setOpenBills] = useState<Row[]>([]);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Row>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const refresh = () => {
    setError('');
    if (mode === 'receipts' || mode === 'payments') {
      const dir = mode === 'receipts' ? 'RECEIPT' : 'PAYMENT';
      api(`/payments?direction=${dir}${branchId ? '&branchId=' + branchId : ''}`).then(d => setPayments(d.items || [])).catch(e => setError(e.message));
    } else if (mode === 'receivables') {
      api('/finance/receivables/aging').then(setAging).catch(e => setError(e.message));
    } else if (mode === 'payables') {
      api('/vendor-bills/aging').then(setAging).catch(e => setError(e.message));
    } else if (mode === 'cash_bank') {
      Promise.all([
        api('/ledger/cash-bank').catch(() => []),
        api('/ledger/periods').catch(() => []),
        api('/ledger/trial-balance').catch(() => null)
      ]).then(([a, p, t]) => { setAccounts(a); setPeriods(p); setTb(t); });
    }
  };

  useEffect(refresh, [mode, branchId]);
  useEffect(() => {
    Promise.all([
      api('/branches?limit=100&active=true').catch(() => ({ items: [] })),
      api('/customers?limit=100&active=true').catch(() => ({ items: [] })),
      api('/transporters?limit=100&active=true').catch(() => ({ items: [] })),
      api('/ledger/cash-bank').catch(() => []),
      api('/invoices?limit=100').catch(() => ({ items: [] })),
      api('/vendor-bills').catch(() => ({ items: [] }))
    ]).then(([b, c, t, acc, inv, bl]) => {
      setBranches(b.items || []); setCustomers(c.items || []); setTransporters(t.items || []); setAccounts(Array.isArray(acc) ? acc : []);
      setOpenInvoices((inv.items || []).filter((x: Row) => ['FINALIZED', 'PARTIALLY_PAID'].includes(x.status)));
      setOpenBills((bl.items || []).filter((x: Row) => ['APPROVED', 'PARTIALLY_PAID'].includes(x.status)));
    });
  }, []);

  async function savePayment(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const isReceipt = mode === 'receipts';
      const allocations = isReceipt && form.invoiceId
        ? [{ invoiceId: form.invoiceId, amount: String(form.allocAmount || form.amount) }]
        : !isReceipt && form.vendorBillId
          ? [{ vendorBillId: form.vendorBillId, amount: String(form.allocAmount || form.amount) }]
          : [];
      const row = await api('/payments', {
        method: 'POST',
        headers: { 'Idempotency-Key': `ui-pay-${Date.now()}` },
        body: JSON.stringify({
          branchId: form.branchId,
          direction: isReceipt ? 'RECEIPT' : 'PAYMENT',
          partyType: isReceipt ? 'CUSTOMER' : 'TRANSPORTER',
          customerId: isReceipt ? form.customerId : null,
          transporterId: !isReceipt ? form.transporterId : null,
          cashBankAccountId: form.cashBankAccountId,
          paymentMethod: form.paymentMethod || 'BANK_TRANSFER',
          referenceNumber: form.referenceNumber || null,
          amount: String(form.amount),
          notes: form.notes || null,
          allocations
        })
      });
      setCreating(false);
      setNotice(`Voucher ${row.voucherNumber} recorded and posted to ledger`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function saveAccount(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/ledger/cash-bank', {
        method: 'POST',
        body: JSON.stringify({
          code: form.code, name: form.name, accountType: form.accountType || 'BANK',
          bankName: form.bankName || null, accountNumber: form.accountNumber || null, ifscCode: form.ifscCode || null, openingBalance: String(form.openingBalance || '0')
        })
      });
      setCreating(false);
      setNotice(`Account ${row.code} created`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function togglePeriod(p: Row) {
    try {
      await api(`/ledger/periods/${p.id}/lock`, { method: 'PATCH', body: JSON.stringify({ locked: p.status !== 'LOCKED' }) });
      setNotice(`Period ${p.name} ${p.status === 'LOCKED' ? 'reopened' : 'locked'}`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  const titles: Record<string, string> = {
    receipts: 'Customer Receipts',
    payments: 'Vendor Payments',
    receivables: 'Receivables Aging',
    payables: 'Payables Aging',
    cash_bank: 'Cash, Bank & General Ledger'
  };

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Finance & Accounts / {titles[mode]}</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">{titles[mode]}</h1>
        </div>
        {((mode === 'receipts' || mode === 'payments') && me.permissions.includes('payments.write')) && (
          <button className="btn btn-primary" onClick={() => { setCreating(true); setForm({ branchId: branchId || branches[0]?.id || '', cashBankAccountId: accounts[0]?.id || '', paymentMethod: 'BANK_TRANSFER' }); }}>
            <Plus size={18} /> {mode === 'receipts' ? 'Record Receipt' : 'Record Vendor Payment'}
          </button>
        )}
        {mode === 'cash_bank' && me.permissions.includes('accounts.write') && (
          <button className="btn btn-primary" onClick={() => { setCreating(true); setForm({ accountType: 'BANK', openingBalance: '0' }); }}>
            <Plus size={18} /> Add Cash / Bank Account
          </button>
        )}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      {(mode === 'receivables' || mode === 'payables') && aging?.summary && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 mb-5">
            {[['Current', aging.summary.current], ['1–30 Days', aging.summary.days1To30], ['31–60 Days', aging.summary.days31To60], ['61–90 Days', aging.summary.days61To90], ['90+ Days', aging.summary.days90Plus], ['Total Outstanding', aging.summary.totalOutstanding]].map(([lbl, val]) => (
              <div key={lbl} className="card p-4"><div className="text-xs text-slate-500">{lbl}</div><div className="text-lg font-bold text-navy-950 mt-1">{fmtMoney(val)}</div></div>
            ))}
          </div>
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Doc #</th><th className="text-left p-4">Party</th><th className="text-left p-4">Due Date</th><th className="text-left p-4">Balance</th><th className="text-left p-4">Status</th></tr></thead>
              <tbody>
                {(mode === 'receivables' ? aging.invoices : aging.bills || []).map((r: Row) => (
                  <tr key={r.id} className="border-t"><td className="p-4 font-semibold">{r.invoiceNumber || r.billNumber}</td><td className="p-4">{r.customer?.displayName || r.transporter?.legalName}</td><td className="p-4">{fmtDate(r.dueDate)}</td><td className="p-4 font-bold">{fmtMoney(r.balanceAmount)}</td><td className="p-4"><StatusBadge status={r.status} /></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {(mode === 'receipts' || mode === 'payments') && (
        <div className="card overflow-hidden">
          {payments.length === 0 ? (
            <div className="p-12 text-center"><div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><CreditCard size={22} /></div><div className="font-semibold">No {mode} recorded yet</div></div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Voucher #</th><th className="text-left p-4">Party</th><th className="text-left p-4">Account / Method</th><th className="text-left p-4">Amount / Unapplied</th><th className="text-left p-4">Clearance</th><th className="text-right p-4">PDF</th></tr></thead>
                <tbody>
                  {payments.map(p => (
                    <tr key={p.id} className="border-t hover:bg-slate-50">
                      <td className="p-4 font-semibold">{p.voucherNumber}<div className="text-xs text-slate-400">{fmtDate(p.paymentDate)}</div></td>
                      <td className="p-4">{p.customer?.displayName || p.transporter?.legalName || p.driver?.name}</td>
                      <td className="p-4">{p.cashBankAccount?.name}<div className="text-xs text-slate-500">{p.paymentMethod} {p.referenceNumber ? `· ${p.referenceNumber}` : ''}</div></td>
                      <td className="p-4 font-semibold">{fmtMoney(p.amount)}<div className="text-xs text-slate-500 font-normal">Unapplied: {fmtMoney(p.unappliedAmount)}</div></td>
                      <td className="p-4"><StatusBadge status={p.clearanceStatus} /></td>
                      <td className="p-4 text-right"><a className="text-navy-700 font-semibold text-xs inline-flex items-center gap-1" href={`/api/payments/${p.id}/pdf`} target="_blank" rel="noreferrer"><Download size={13} /> Voucher</a></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {mode === 'cash_bank' && (
        <div className="space-y-6">
          <div className="card p-5">
            <h2 className="font-bold text-lg mb-3 flex items-center gap-2"><Landmark size={18} className="text-navy-700" /> Cash & Bank Accounts</h2>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {accounts.map(a => (
                <div key={a.id} className="border rounded-lg p-4">
                  <div className="text-xs text-slate-500">{a.code} · {a.accountType}</div>
                  <div className="font-bold mt-0.5">{a.name}</div>
                  <div className="text-xl font-bold text-navy-950 mt-2">{fmtMoney(a.currentBalance)}</div>
                </div>
              ))}
              {accounts.length === 0 && <p className="text-sm text-slate-500">No cash or bank accounts configured yet.</p>}
            </div>
          </div>

          {tb && (
            <div className="card p-5">
              <div className="flex justify-between items-center mb-3">
                <h2 className="font-bold text-lg">Double-Entry Trial Balance</h2>
                <span className={`badge ${tb.isBalanced ? 'badge-on' : 'bg-red-100 text-red-800'}`}>{tb.isBalanced ? 'BALANCED' : 'UNBALANCED'} · Dr {fmtMoney(tb.totalDebit)} / Cr {fmtMoney(tb.totalCredit)}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-3">Code</th><th className="text-left p-3">Account</th><th className="text-left p-3">Type</th><th className="text-right p-3">Total Debit</th><th className="text-right p-3">Total Credit</th><th className="text-right p-3">Net Balance</th></tr></thead>
                  <tbody>
                    {(tb.rows || []).map((r: Row) => (
                      <tr key={r.code} className="border-t"><td className="p-3 font-mono">{r.code}</td><td className="p-3">{r.name}</td><td className="p-3 text-xs">{r.accountType}</td><td className="p-3 text-right">{fmtMoney(r.totalDebit)}</td><td className="p-3 text-right">{fmtMoney(r.totalCredit)}</td><td className="p-3 text-right font-semibold">{fmtMoney(r.netBalance)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {periods.length > 0 && (
            <div className="card p-5">
              <h2 className="font-bold text-lg mb-3">Financial Periods</h2>
              <div className="divide-y text-sm">
                {periods.map(p => (
                  <div key={p.id} className="py-2.5 flex justify-between items-center">
                    <span><strong>{p.name}</strong> ({fmtDate(p.startDate)} – {fmtDate(p.endDate)}) · <StatusBadge status={p.status} /></span>
                    {me.permissions.includes('ledger.close_period') && <button className="btn btn-secondary text-xs" onClick={() => togglePeriod(p)}>{p.status === 'LOCKED' ? <><Unlock size={13} /> Unlock</> : <><Lock size={13} /> Lock</>}</button>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {creating && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setCreating(false); }}>
          <form onSubmit={mode === 'cash_bank' ? saveAccount : savePayment} className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">{mode === 'cash_bank' ? 'New Cash / Bank Account' : mode === 'receipts' ? 'Record Customer Receipt' : 'Record Vendor Payment'}</h2><button type="button" onClick={() => setCreating(false)}><X size={20} /></button></div>
            {mode === 'cash_bank' ? (
              <>
                <label className="block text-sm font-medium">Account Code *<input required className="field mt-1" value={form.code || ''} onChange={e => setForm({ ...form, code: e.target.value })} /></label>
                <label className="block text-sm font-medium">Account Name *<input required className="field mt-1" value={form.name || ''} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
                <label className="block text-sm font-medium">Type *<select className="field mt-1" value={form.accountType} onChange={e => setForm({ ...form, accountType: e.target.value })}>{['CASH', 'BANK', 'FUEL_CARD', 'UPI_WALLET'].map(t => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}</select></label>
                <label className="block text-sm font-medium">Opening Balance (INR)<input type="number" step="0.01" className="field mt-1" value={form.openingBalance ?? '0'} onChange={e => setForm({ ...form, openingBalance: e.target.value })} /></label>
              </>
            ) : (
              <>
                <label className="block text-sm font-medium">Branch *<select required className="field mt-1" value={form.branchId || ''} onChange={e => setForm({ ...form, branchId: e.target.value })}><option value="">Select…</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
                {mode === 'receipts' ? (
                  <label className="block text-sm font-medium">Customer *<select required className="field mt-1" value={form.customerId || ''} onChange={e => setForm({ ...form, customerId: e.target.value })}><option value="">Select…</option>{customers.map(c => <option key={c.id} value={c.id}>{c.displayName}</option>)}</select></label>
                ) : (
                  <label className="block text-sm font-medium">Transporter *<select required className="field mt-1" value={form.transporterId || ''} onChange={e => setForm({ ...form, transporterId: e.target.value })}><option value="">Select…</option>{transporters.map(t => <option key={t.id} value={t.id}>{t.legalName}</option>)}</select></label>
                )}
                <label className="block text-sm font-medium">Cash / Bank Account *<select required className="field mt-1" value={form.cashBankAccountId || ''} onChange={e => setForm({ ...form, cashBankAccountId: e.target.value })}><option value="">Select…</option>{accounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</select></label>
                <label className="block text-sm font-medium">Amount (INR) *<input type="number" step="0.01" required className="field mt-1" value={form.amount || ''} onChange={e => setForm({ ...form, amount: e.target.value })} /></label>
                {mode === 'receipts' ? (
                  <label className="block text-sm font-medium">Allocate to Invoice (optional — leave blank for customer advance)
                    <select className="field mt-1" value={form.invoiceId || ''} onChange={e => setForm({ ...form, invoiceId: e.target.value })}>
                      <option value="">Unapplied Advance</option>
                      {openInvoices.filter(i => !form.customerId || i.customerId === form.customerId).map(i => <option key={i.id} value={i.id}>{i.invoiceNumber} · Bal {fmtMoney(i.balanceAmount)}</option>)}
                    </select>
                  </label>
                ) : (
                  <label className="block text-sm font-medium">Allocate to Vendor Bill (optional)
                    <select className="field mt-1" value={form.vendorBillId || ''} onChange={e => setForm({ ...form, vendorBillId: e.target.value })}>
                      <option value="">Vendor Advance / On-account</option>
                      {openBills.filter(b => !form.transporterId || b.transporterId === form.transporterId).map(b => <option key={b.id} value={b.id}>{b.billNumber} · Bal {fmtMoney(b.balanceAmount)}</option>)}
                    </select>
                  </label>
                )}
                <label className="block text-sm font-medium">Reference / UTR #<input className="field mt-1" value={form.referenceNumber || ''} onChange={e => setForm({ ...form, referenceNumber: e.target.value })} /></label>
              </>
            )}
            <div className="flex gap-3 pt-2"><button className="btn btn-primary">Save</button><button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button></div>
          </form>
        </div>
      )}
    </>
  );
}
