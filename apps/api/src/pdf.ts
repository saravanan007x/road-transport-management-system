// Lightweight, deterministic, dependency-free PDF 1.4 document generator for Quotations and Lorry Receipts

function escPdf(text: string): string {
  return String(text || '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLine(text: string, maxChars = 88): string[] {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars) {
      if (cur) lines.push(cur);
      cur = w;
    } else {
      cur = cur ? `${cur} ${w}` : w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

export function buildPdfDocument(pages: string[][]): Buffer {
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };

  // 1: Catalog, 2: Pages, 3: Helvetica font, 4: Helvetica-Bold font
  addObj('<< /Type /Catalog /Pages 2 0 R >>');
  addObj(''); // placeholder for Pages
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds: number[] = [];
  for (const lines of pages) {
    const ops: string[] = ['BT', '/F1 10 Tf', '40 800 Td', '14 TL'];
    for (const raw of lines) {
      if (raw.startsWith('##')) {
        ops.push('/F2 13 Tf', `(${escPdf(raw.slice(2).trim())}) Tj`, 'T*', '/F1 10 Tf');
      } else if (raw.startsWith('#')) {
        ops.push('/F2 11 Tf', `(${escPdf(raw.slice(1).trim())}) Tj`, 'T*', '/F1 10 Tf');
      } else if (raw === '---') {
        ops.push(`(${escPdf('-'.repeat(92))}) Tj`, 'T*');
      } else {
        for (const sub of wrapLine(raw, 90)) {
          ops.push(`(${escPdf(sub)}) Tj`, 'T*');
        }
      }
    }
    ops.push('ET');
    const stream = ops.join('\n');
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }

  objects[1] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  const chunks: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let bytePos = Buffer.byteLength(chunks[0], 'utf8');

  for (let i = 0; i < objects.length; i++) {
    offsets.push(bytePos);
    const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    chunks.push(entry);
    bytePos += Buffer.byteLength(entry, 'utf8');
  }

  const xrefStart = bytePos;
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let i = 1; i <= objects.length; i++) {
    chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);
  return Buffer.from(chunks.join(''), 'utf8');
}

export function generateQuotationPdf(data: {
  company: { name: string; address: string; phone: string; email: string; gstin?: string | null };
  quotation: Record<string, any>;
}): Buffer {
  const q = data.quotation;
  const cust = (q.customerSnapshot || {}) as Record<string, any>;
  const charges = Array.isArray(q.chargeBreakdown) ? q.chargeBreakdown : [];
  const items = Array.isArray(q.items) ? q.items : [];
  const lines: string[] = [
    `## ${data.company.name}`,
    `${data.company.address} | Phone: ${data.company.phone} | Email: ${data.company.email}`,
    data.company.gstin ? `GSTIN: ${data.company.gstin}` : '',
    '---',
    `## FREIGHT QUOTATION: ${q.quotationNumber} (Rev ${q.versionNumber})`,
    `Status: ${q.status} | Issue Date: ${new Date(q.issueDate).toISOString().slice(0, 10)} | Valid Until: ${new Date(q.validUntil).toISOString().slice(0, 10)}`,
    '---',
    `# Customer: ${cust.legalName || cust.displayName || 'Customer'}`,
    `Code: ${cust.code || '-'} | GSTIN: ${cust.gstin || '-'} | Contact: ${cust.phone || cust.email || '-'}`,
    `Route: ${q.originCity} -> ${q.destinationCity} | Service: ${q.serviceType} (${q.loadType})`,
    `Pickup: ${q.originAddress}`,
    `Delivery: ${q.destinationAddress}`,
    q.requiredVehicleType ? `Vehicle Type: ${q.requiredVehicleType}` : '',
    '---',
    '# Cargo Items',
    ...items.map((it: any, idx: number) => `${idx + 1}. ${it.description} | Pkgs: ${it.packageCount} | Actual: ${it.actualWeight} kg | Chargeable: ${it.chargeableWeight} kg`),
    '---',
    '# Pricing Breakdown (' + (q.currency || 'INR') + ')',
    `Base Freight: ${q.baseFreight}`,
    ...charges.map((c: any) => `${c.description || c.code}: ${c.amount}`),
    `Discount: -${q.discountAmount}`,
    `Taxable Amount: ${q.taxableAmount}`,
    `Tax (${q.taxRatePct}% ${q.taxProfileCode || ''}): ${q.taxAmount}`,
    `# TOTAL PAYABLE: ${q.currency || 'INR'} ${q.totalAmount}`,
    '---',
    q.paymentTerms ? `Payment Terms: ${q.paymentTerms}` : '',
    q.operationalConditions ? `Operational Conditions: ${q.operationalConditions}` : '',
    '',
    `Authorized Signatory: ${q.signatoryName || 'Authorized Representative'}${q.signatoryDesignation ? ` (${q.signatoryDesignation})` : ''}`
  ].filter(Boolean);

  return buildPdfDocument([lines]);
}

export function generateLorryReceiptPdf(data: {
  company: { name: string; address: string; phone: string; email: string; gstin?: string | null };
  lr: Record<string, any>;
  copies?: string[];
}): Buffer {
  const lr = data.lr;
  const snap = (lr.documentSnapshot || {}) as Record<string, any>;
  const items = Array.isArray(snap.items) ? snap.items : [];
  const copyList = data.copies?.length ? data.copies : (Array.isArray(lr.copyTypes) && lr.copyTypes.length ? lr.copyTypes : ['CONSIGNOR']);
  const isDraft = lr.status !== 'ISSUED' && lr.status !== 'AMENDED';

  const pages = copyList.map(copy => {
    const lines: string[] = [
      `## ${data.company.name} — ${lr.terminology || 'LR'} (${copy} COPY)`,
      `${data.company.address} | Phone: ${data.company.phone} | GSTIN: ${data.company.gstin || '-'}`,
      isDraft ? '## *** DRAFT / AWAITING VEHICLE ALLOCATION — NOT A FINAL DISPATCH DOCUMENT ***' : '',
      lr.status === 'CANCELLED' ? '## *** CANCELLED DOCUMENT ***' : '',
      '---',
      `# ${lr.terminology || 'LR'} Number: ${lr.lrNumber} (Ver ${lr.versionNumber}) | Date: ${new Date(lr.lrDate).toISOString().slice(0, 10)}`,
      `Status: ${lr.status} | Booking: ${snap.bookingNumber || '-'} | Consignment: ${snap.consignmentNumber || '-'}`,
      `Freight Mode: ${lr.freightPaymentMode} | Branch: ${snap.branchName || '-'}`,
      `Vehicle: ${lr.vehicleNumber || 'Awaiting Vehicle Allocation'} | Driver: ${lr.driverName || 'Awaiting Allocation'}`,
      '---',
      `# Consignor: ${snap.consignorName || '-'}`,
      `Address: ${snap.consignorAddress || '-'} | GSTIN: ${snap.consignorGstin || '-'}`,
      `# Consignee: ${snap.consigneeName || '-'}`,
      `Address: ${snap.consigneeAddress || '-'} | GSTIN: ${snap.consigneeGstin || '-'}`,
      `Origin: ${snap.originCity || '-'} -> Destination: ${snap.destinationCity || '-'}`,
      '---',
      '# Goods Particulars',
      `Description: ${snap.goodsDescription || '-'} | Packaging: ${snap.packagingType || '-'}`,
      `Packages: ${snap.packageCount || 0} | Actual Wt: ${snap.actualWeight || 0} kg | Chargeable Wt: ${snap.chargeableWeight || 0} kg`,
      `Declared Value: ${snap.declaredValue || '-'} | Customer Invoice: ${snap.customerInvoiceNumber || '-'} | E-Way Bill: ${snap.ewayBillNumber || '-'}`,
      ...items.map((it: any, idx: number) => `  ${idx + 1}. ${it.description} (${it.packageCount} pkgs, ${it.chargeableWeight} kg)`),
      '---',
      `# Freight Amount: INR ${snap.freightAmount || '0.00'} (${lr.freightPaymentMode})`,
      snap.handlingInstructions ? `Handling Instructions: ${snap.handlingInstructions}` : '',
      lr.amendmentReason ? `Amendment Reason: ${lr.amendmentReason}` : '',
      lr.cancellationReason ? `Cancellation Reason: ${lr.cancellationReason}` : '',
      '---',
      'Consignor Signature: ___________________   Transporter / Booking Clerk: ___________________',
      'Driver Signature:    ___________________   Consignee Acknowledgement:   ___________________'
    ].filter(Boolean);
    return lines;
  });

  return buildPdfDocument(pages);
}

export function generateTripDocumentPdf(data: {
  company: { name: string; address: string; phone: string; email: string; gstin?: string | null };
  documentType: 'CHALLAN' | 'TRIP_SHEET' | 'LOADING_MANIFEST' | 'DELIVERY_MANIFEST';
  documentNumber: string;
  trip: Record<string, any>;
}): Buffer {
  const t = data.trip;
  const titleMap: Record<string, string> = {
    CHALLAN: 'TRANSPORT CHALLAN',
    TRIP_SHEET: 'TRIP SHEET',
    LOADING_MANIFEST: 'LOADING MANIFEST',
    DELIVERY_MANIFEST: 'DELIVERY MANIFEST'
  };
  const stops = Array.isArray(t.stops) ? t.stops : [];
  const legs = Array.isArray(t.consignments) ? t.consignments : [];
  const lines: string[] = [
    `## ${data.company.name}`,
    `${data.company.address} | Phone: ${data.company.phone} | GSTIN: ${data.company.gstin || '-'}`,
    '---',
    `## ${titleMap[data.documentType] || data.documentType}: ${data.documentNumber}`,
    `Trip #: ${t.tripNumber} | Type: ${t.tripType} (${t.serviceMode}) | Status: ${t.status}`,
    `Route: ${t.originCity} -> ${t.destinationCity} | Planned Dep: ${t.plannedDepartureAt ? new Date(t.plannedDepartureAt).toISOString().slice(0, 16).replace('T', ' ') : '-'}`,
    `Vehicle: ${t.vehicle?.registrationNumber || 'Not Allocated'} (${t.vehicle?.vehicleType || '-'}) | Driver: ${t.driver?.name || 'Not Assigned'} (${t.driver?.phone || '-'})`,
    t.transporter ? `Transporter: ${t.transporter.legalName} (${t.transporter.code})` : '',
    t.sealNumber ? `Seal #: ${t.sealNumber} | Odometer: ${t.dispatchOdometer ?? '-'} km` : '',
    '---',
    '# Planned Stops',
    ...(stops.length
      ? stops.map((s: any) => `${s.sequenceOrder}. [${s.stopType}] ${s.locationName}, ${s.city} (${s.status})`)
      : ['Direct origin to destination']),
    '---',
    '# Consignments & Cargo Manifest',
    ...(legs.length
      ? legs.map((l: any, idx: number) => {
          const cn = l.consignment || {};
          return `${idx + 1}. CN ${cn.consignmentNumber || l.consignmentId} | ${cn.consignorName || '-'} -> ${cn.consigneeName || '-'} | Planned: ${l.plannedPackages} pkgs (${l.plannedWeightKg} kg) | Loaded: ${l.loadedPackages ?? '-'} pkgs (${l.loadedWeightKg ?? '-'} kg) | Inv: ${cn.customerInvoiceNumber || '-'} | EWB: ${cn.ewayBillNumber || '-'} | [${l.status}]`;
        })
      : ['No consignments attached']),
    '---',
    `Total Planned Weight: ${t.plannedWeightKg || 0} kg | Total Loaded Weight: ${t.loadedWeightKg || 0} kg`,
    t.operationalInstructions ? `Instructions: ${t.operationalInstructions}` : '',
    t.dispatchRemarks ? `Dispatch Remarks: ${t.dispatchRemarks}` : '',
    '---',
    'Loading Supervisor: ___________________   Dispatch Officer: ___________________',
    'Driver Signature:   ___________________   Branch Stamp:     ___________________'
  ].filter(Boolean);

  return buildPdfDocument([lines]);
}

export function generateDeliveryAcknowledgementPdf(data: {
  company: { name: string; address: string; phone: string; email: string; gstin?: string | null };
  delivery: Record<string, any>;
}): Buffer {
  const d = data.delivery;
  const cn = d.consignment || {};
  const trip = d.trip || {};
  const lines: string[] = [
    `## ${data.company.name}`,
    `${data.company.address} | Phone: ${data.company.phone} | GSTIN: ${data.company.gstin || '-'}`,
    '---',
    `## DELIVERY ACKNOWLEDGEMENT: ${d.deliveryNumber}`,
    `Outcome: ${d.outcome} | POD Status: ${d.podStatus} | Attempt #${d.attemptNumber}`,
    `Trip #: ${trip.tripNumber || '-'} | Consignment #: ${cn.consignmentNumber || '-'}`,
    `Consignor: ${cn.consignorName || '-'} -> Consignee: ${cn.consigneeName || '-'}`,
    `Route: ${cn.originCity || '-'} -> ${cn.destinationCity || '-'}`,
    '---',
    '# Delivery Particulars',
    `Arrival: ${d.arrivalAt ? new Date(d.arrivalAt).toISOString().slice(0, 16).replace('T', ' ') : '-'} | Delivered: ${d.deliveredAt ? new Date(d.deliveredAt).toISOString().slice(0, 16).replace('T', ' ') : '-'}`,
    `Attempted: ${d.attemptedPackages} pkgs | Accepted: ${d.acceptedPackages} pkgs | Damaged: ${d.damagedPackages} pkgs | Shortage: ${d.shortagePackages} pkgs | Remaining: ${d.remainingPackages} pkgs`,
    `Delivered Weight: ${d.deliveredWeightKg} kg`,
    `Recipient: ${d.recipientName} (${d.recipientPhone || '-'})`,
    d.recipientAcknowledgement ? `Acknowledgement: ${d.recipientAcknowledgement}` : '',
    d.remarks ? `Remarks: ${d.remarks}` : '',
    '---',
    'Recipient Signature: ___________________   Driver Signature: ___________________'
  ].filter(Boolean);

  return buildPdfDocument([lines]);
}

export function generateInvoicePdf(data: {
  company: { name: string; address: string; phone: string; email: string; gstin?: string | null; currency?: string };
  invoice: Record<string, any>;
}): Buffer {
  const inv = data.invoice;
  const cust = (inv.customerSnapshot || {}) as Record<string, any>;
  const bank = (inv.bankDetailsSnapshot || {}) as Record<string, any>;
  const linesArr = Array.isArray(inv.lines) ? inv.lines : [];
  const titleMap: Record<string, string> = {
    TAX_INVOICE: 'FREIGHT TAX INVOICE',
    PRO_FORMA: 'PRO FORMA INVOICE (NON-FISCAL)',
    CREDIT_NOTE: 'CREDIT NOTE',
    DEBIT_NOTE: 'DEBIT NOTE'
  };
  const cur = data.company.currency || 'INR';
  const lines: string[] = [
    `## ${data.company.name}`,
    `${data.company.address} | Phone: ${data.company.phone} | Email: ${data.company.email}`,
    `Supplier GSTIN: ${inv.supplierGstin || data.company.gstin || 'Not Configured'} | SAC: ${inv.sacCode || '-'}`,
    inv.status === 'DRAFT' ? '## *** DRAFT — NOT FINALIZED ***' : '',
    inv.status === 'CANCELLED' ? '## *** CANCELLED INVOICE ***' : '',
    '---',
    `## ${titleMap[inv.invoiceType] || inv.invoiceType}: ${inv.invoiceNumber}`,
    `Date: ${new Date(inv.invoiceDate).toISOString().slice(0, 10)} | Due Date: ${new Date(inv.dueDate).toISOString().slice(0, 10)} | Status: ${inv.status}`,
    `Tax Treatment: ${inv.taxTreatment} | Place of Supply: ${inv.placeOfSupply || '-'} | E-Invoice: ${inv.eInvoiceStatus}`,
    '---',
    `# Bill To: ${cust.legalName || cust.displayName || 'Customer'}`,
    `Code: ${cust.code || '-'} | Customer GSTIN: ${inv.customerGstin || cust.gstin || '-'} | Freight Mode: ${inv.freightPaymentMode || '-'}`,
    '---',
    '# Freight & Charge Particulars',
    ...linesArr.map((l: any, idx: number) => `${idx + 1}. ${l.description}${l.lrNumber ? ` (LR: ${l.lrNumber})` : ''} | Base: ${l.baseFreight} | Addl: ${l.additionalCharges} | Disc: ${l.discountAmount} | Total: ${l.lineTotal}`),
    '---',
    `Subtotal: ${cur} ${inv.subtotalAmount}`,
    `Discount: -${cur} ${inv.discountAmount}`,
    `Taxable Value: ${cur} ${inv.taxableAmount}`,
    `Tax (${inv.taxRatePct}% · ${inv.taxTreatment}): ${cur} ${inv.taxAmount}`,
    Number(inv.advanceApplied || 0) > 0 ? `Customer Advance Applied: -${cur} ${inv.advanceApplied}` : '',
    `# INVOICE TOTAL: ${cur} ${inv.totalAmount}`,
    `Paid: ${cur} ${inv.paidAmount} | Balance Due: ${cur} ${inv.balanceAmount}`,
    '---',
    bank.bankName ? `Bank: ${bank.bankName} | A/C: ${bank.accountNumber || '-'} | IFSC: ${bank.ifscCode || '-'}` : '',
    inv.notes ? `Notes: ${inv.notes}` : '',
    'Note: E-Invoice IRN / QR requires configured NIC IRP integration; not auto-generated offline.',
    '',
    'Authorized Signatory: _______________________'
  ].filter(Boolean);

  return buildPdfDocument([lines]);
}

export function generateVoucherPdf(data: {
  company: { name: string; address: string; phone: string; gstin?: string | null };
  title: string;
  voucherNumber: string;
  date: Date | string;
  partyLabel: string;
  partyName: string;
  rows: Array<[string, string]>;
  footerNote?: string;
}): Buffer {
  const lines: string[] = [
    `## ${data.company.name}`,
    `${data.company.address} | Phone: ${data.company.phone} | GSTIN: ${data.company.gstin || '-'}`,
    '---',
    `## ${data.title}: ${data.voucherNumber}`,
    `Date: ${new Date(data.date).toISOString().slice(0, 10)} | ${data.partyLabel}: ${data.partyName}`,
    '---',
    ...data.rows.map(([k, v]) => `${k}: ${v}`),
    '---',
    data.footerNote || '',
    '',
    'Prepared By: ___________________   Approved By: ___________________   Receiver Signature: ___________________'
  ].filter(Boolean);

  return buildPdfDocument([lines]);
}

export function generateReportPdf(data: {
  company: { name: string; address: string; phone: string; gstin?: string | null };
  title: string;
  subtitle?: string;
  summaryPairs: Array<[string, string]>;
  headers: string[];
  rows: Array<Array<unknown>>;
  disclosures?: string[];
}): Buffer {
  const pages: string[][] = [];
  const headerLines = [
    `## ${data.company.name}`,
    `${data.company.address} | Phone: ${data.company.phone} | GSTIN: ${data.company.gstin || '-'}`,
    '---',
    `## ${data.title}`,
    data.subtitle || `Generated: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    '---',
    ...(data.summaryPairs.length ? ['# Summary', ...data.summaryPairs.map(([k, v]) => `${k}: ${v}`), '---'] : []),
    `# Columns: ${data.headers.join(' | ')}`
  ];

  const rowStrings = data.rows.slice(0, 200).map((r, i) => `${i + 1}. ${r.map(v => (v == null ? '-' : String(v))).join(' | ')}`);
  if (rowStrings.length === 0) {
    pages.push([...headerLines, 'No records found for selected filters.', ...(data.disclosures?.length ? ['---', ...data.disclosures] : [])]);
  } else {
    const chunkSize = 26;
    for (let i = 0; i < rowStrings.length; i += chunkSize) {
      const slice = rowStrings.slice(i, i + chunkSize);
      const isFirst = i === 0;
      const isLast = i + chunkSize >= rowStrings.length;
      pages.push([
        ...(isFirst ? headerLines : [`## ${data.title} (cont.)`, `# Columns: ${data.headers.join(' | ')}`]),
        ...slice,
        ...(isLast && data.disclosures?.length ? ['---', ...data.disclosures] : [])
      ]);
    }
  }
  return buildPdfDocument(pages);
}
