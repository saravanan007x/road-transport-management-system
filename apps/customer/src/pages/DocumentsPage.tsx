import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileText, Upload } from 'lucide-react';
import { customerApi, portalDownloadUrl } from '../api';

export function DocumentsPage() {
  const qc = useQueryClient();
  const [docType, setDocType] = useState('CUSTOMER_PO');
  const [refNo, setRefNo] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const docsQuery = useQuery({ queryKey: ['cp-documents'], queryFn: () => customerApi('/customer-portal/documents') });

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setError('');
    setNotice('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('type', docType);
      if (refNo) fd.append('referenceNumber', refNo);
      await customerApi('/customer-portal/documents', { method: 'POST', body: fd });
      setNotice(`Uploaded ${file.name} securely.`);
      setFile(null);
      setRefNo('');
      qc.invalidateQueries({ queryKey: ['cp-documents'] });
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Document Centre &amp; Proof of Delivery</h1>
        <p className="text-sm text-slate-500">Download issued Lorry Receipts, delivery acknowledgements, verified PODs, and upload supporting shipping documents.</p>
      </div>

      {notice && <div role="status" className="bg-emerald-50 text-emerald-800 p-3 rounded-lg text-sm">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 p-3 rounded-lg text-sm">{error}</div>}

      <form onSubmit={upload} className="card p-5 grid sm:grid-cols-4 gap-3 items-end">
        <label className="text-sm font-medium">Document Type
          <select className="field mt-1" value={docType} onChange={e => setDocType(e.target.value)}>
            <option value="CUSTOMER_PO">Customer PO</option>
            <option value="CUSTOMER_INVOICE">Commercial Invoice</option>
            <option value="PACKING_LIST">Packing List</option>
            <option value="EWAY_BILL">E-Way Bill Reference</option>
            <option value="PAYMENT_PROOF">Payment Receipt</option>
          </select>
        </label>
        <label className="text-sm font-medium">Reference Number<input className="field mt-1" value={refNo} onChange={e => setRefNo(e.target.value)} placeholder="PO / EWB #" /></label>
        <label className="text-sm font-medium">File (PDF, PNG, JPG)<input required type="file" accept=".pdf,.png,.jpg,.jpeg" className="field mt-1" onChange={e => setFile(e.target.files?.[0] || null)} /></label>
        <button type="submit" className="btn btn-primary"><Upload size={15} /> Upload Document</button>
      </form>

      <div className="grid lg:grid-cols-2 gap-6">
        <div className="card overflow-x-auto">
          <div className="p-4 border-b font-bold text-slate-900 flex items-center gap-2"><FileText size={17} /> Issued Lorry Receipts (LR)</div>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-left">
              <tr><th className="p-3">LR #</th><th className="p-3">Consignment</th><th className="p-3 text-right">PDF</th></tr>
            </thead>
            <tbody>
              {(docsQuery.data?.issuedLorryReceipts || []).map((lr: any) => (
                <tr key={lr.id} className="border-t">
                  <td className="p-3 font-semibold">{lr.lrNumber}</td>
                  <td className="p-3">{lr.consignment?.consignmentNumber}</td>
                  <td className="p-3 text-right"><a className="btn btn-secondary text-xs py-1 px-2" href={portalDownloadUrl(`/customer-portal/lorry-receipts/${lr.id}/pdf`)} target="_blank" rel="noreferrer"><Download size={13} /> Download</a></td>
                </tr>
              ))}
              {!(docsQuery.data?.issuedLorryReceipts || []).length && <tr><td colSpan={3} className="p-6 text-center text-slate-500">No issued LRs yet.</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="card overflow-x-auto">
          <div className="p-4 border-b font-bold text-slate-900 flex items-center gap-2"><FileText size={17} /> Delivery Acknowledgements &amp; POD</div>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-left">
              <tr><th className="p-3">Delivery #</th><th className="p-3">POD Status</th><th className="p-3 text-right">PDF</th></tr>
            </thead>
            <tbody>
              {(docsQuery.data?.deliveryAcknowledgements || []).map((del: any) => (
                <tr key={del.id} className="border-t">
                  <td className="p-3 font-semibold">{del.deliveryNumber}</td>
                  <td className="p-3"><span className="badge bg-slate-100 text-slate-700">{del.podStatus}</span></td>
                  <td className="p-3 text-right"><a className="btn btn-secondary text-xs py-1 px-2" href={portalDownloadUrl(`/customer-portal/deliveries/${del.id}/ack-pdf`)} target="_blank" rel="noreferrer"><Download size={13} /> Ack PDF</a></td>
                </tr>
              ))}
              {!(docsQuery.data?.deliveryAcknowledgements || []).length && <tr><td colSpan={3} className="p-6 text-center text-slate-500">No delivery records yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card overflow-x-auto">
        <div className="p-4 border-b font-bold text-slate-900">Uploaded Supporting Documents &amp; Verified POD Files</div>
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500 text-left">
            <tr><th className="p-3">File Name</th><th className="p-3">Type</th><th className="p-3">Scan Status</th><th className="p-3 text-right">Download</th></tr>
          </thead>
          <tbody>
            {(docsQuery.data?.uploadedDocuments || []).map((doc: any) => (
              <tr key={doc.id} className="border-t">
                <td className="p-3 font-medium">{doc.originalName}</td>
                <td className="p-3">{doc.type}</td>
                <td className="p-3"><span className="badge bg-slate-100 text-slate-700">{doc.scanStatus}</span></td>
                <td className="p-3 text-right"><a className="btn btn-secondary text-xs py-1 px-2" href={portalDownloadUrl(`/customer-portal/documents/${doc.id}/download`)} target="_blank" rel="noreferrer"><Download size={13} /> Download</a></td>
              </tr>
            ))}
            {!(docsQuery.data?.uploadedDocuments || []).length && <tr><td colSpan={4} className="p-6 text-center text-slate-500">No uploaded documents yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
