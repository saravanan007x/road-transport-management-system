import { BadRequestException, Body, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { IdempotentClaim, inTransaction, lockRows, moveCash, runIdempotent } from './idempotency';
import { calculateMargin, formatMoney, toMicros } from './pricing';
import { allocatePtlCosts, postJournal } from './ledger';
import { generateVoucherPdf } from './pdf';

const opt = (n = 500) => z.string().trim().max(n).nullish();
const money = z.union([z.string().regex(/^\d{1,14}(\.\d{1,2})?$/), z.number().positive()]);
const dt = z.string().datetime({ offset: true });

const createPaymentSchema = z.object({
  branchId: z.string().uuid(),
  direction: z.enum(['RECEIPT', 'PAYMENT', 'REFUND']),
  partyType: z.enum(['CUSTOMER', 'TRANSPORTER', 'DRIVER']),
  customerId: z.string().uuid().nullish(),
  transporterId: z.string().uuid().nullish(),
  driverId: z.string().uuid().nullish(),
  cashBankAccountId: z.string().uuid(),
  paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'UPI', 'CHEQUE', 'NEFT_RTGS', 'CARD']).default('BANK_TRANSFER'),
  paymentDate: dt.optional(),
  referenceNumber: opt(100),
  amount: money,
  externalExecutionStatus: z.enum(['MANUAL_RECORDED', 'VERIFIED_EXTERNALLY']).default('MANUAL_RECORDED'),
  notes: opt(1000),
  allocations: z.array(z.object({
    invoiceId: z.string().uuid().optional(),
    vendorBillId: z.string().uuid().optional(),
    amount: money
  })).default([])
});

const allocateSchema = z.object({
  allocations: z.array(z.object({
    invoiceId: z.string().uuid().optional(),
    vendorBillId: z.string().uuid().optional(),
    amount: money
  })).min(1)
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

@Injectable()
export class PaymentsService {
  constructor(@Inject(Db) private db: Db) {}

  async list(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'payments.read');
    const where: Prisma.PaymentTransactionWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.direction) where.direction = query.direction;
    if (query.partyType) where.partyType = query.partyType;
    if (query.customerId) { checkUuid(query.customerId); where.customerId = query.customerId; }
    if (query.transporterId) { checkUuid(query.transporterId); where.transporterId = query.transporterId; }
    if (query.clearanceStatus) where.clearanceStatus = query.clearanceStatus;
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [{ voucherNumber: { contains: q, mode: 'insensitive' } }, { referenceNumber: { contains: q, mode: 'insensitive' } }];
    }
    const items = await this.db.paymentTransaction.findMany({
      where,
      include: {
        customer: { select: { id: true, code: true, displayName: true } },
        transporter: { select: { id: true, code: true, legalName: true } },
        driver: { select: { id: true, code: true, name: true } },
        cashBankAccount: { select: { id: true, code: true, name: true, accountType: true } },
        allocations: { include: { invoice: { select: { id: true, invoiceNumber: true } }, vendorBill: { select: { id: true, billNumber: true } } } }
      },
      orderBy: { paymentDate: 'desc' },
      take: 100
    });
    return { items, total: items.length };
  }

  async create(body: unknown, actor: Actor, claim?: IdempotentClaim) {
    return inTransaction(this.db, claim, tx => this.createInTransaction(tx, body, actor));
  }

  /** Posts a payment inside a caller's transaction, so a source record can be settled atomically with it. */
  async createInTransaction(tx: Prisma.TransactionClient, body: unknown, actor: Actor) {
    requirePermission(actor, 'payments.write');
    const d = parse(createPaymentSchema, body);
    const branch = await tx.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId, active: true } });
    if (!branch) throw new BadRequestException('Invalid branch');
    requireBranch(actor, branch.id);
    if (d.partyType === 'CUSTOMER' && !d.customerId) throw new BadRequestException('customerId is required');
    if (d.partyType === 'TRANSPORTER' && !d.transporterId) throw new BadRequestException('transporterId is required');

    // Party ids come from the request, so each one must belong to the actor's company
    if (d.customerId && !(await tx.customer.count({ where: { id: d.customerId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid customer');
    if (d.transporterId && !(await tx.transporter.count({ where: { id: d.transporterId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid transporter');
    if (d.driverId && !(await tx.driver.count({ where: { id: d.driverId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid driver');

    const totalM = toMicros(d.amount);
    const allocSumM = d.allocations.reduce((s, a) => s + toMicros(a.amount), 0n);
    if (allocSumM > totalM) throw new BadRequestException('Total allocations cannot exceed payment amount');

    await lockRows(tx, 'CashBankAccount', actor.companyId, [d.cashBankAccountId]);
    const acc = await tx.cashBankAccount.findFirst({ where: { id: d.cashBankAccountId, companyId: actor.companyId, active: true } });
    if (!acc) throw new BadRequestException('Invalid cash/bank account');

    const payDate = d.paymentDate ? new Date(d.paymentDate) : new Date();
    const seq = await nextDocumentNumber(tx, actor.companyId, d.direction === 'RECEIPT' ? 'RECEIPT' : 'PAYMENT', { branchId: branch.id, branchCode: branch.code, date: payDate });

    // Validate & lock target invoices or vendor bills before allocating
    await lockRows(tx, 'FreightInvoice', actor.companyId, d.allocations.map(a => a.invoiceId));
    await lockRows(tx, 'VendorBill', actor.companyId, d.allocations.map(a => a.vendorBillId));
    for (const a of d.allocations) {
      const aM = toMicros(a.amount);
      if (d.direction === 'RECEIPT' && a.invoiceId) {
        const inv = await tx.freightInvoice.findFirst({ where: { id: a.invoiceId, companyId: actor.companyId, customerId: d.customerId! } });
        if (!inv || !['FINALIZED', 'PARTIALLY_PAID'].includes(inv.status)) throw new BadRequestException('Invoice is not open for payment allocation');
        const balM = toMicros(inv.balanceAmount.toString());
        if (aM > balM) throw new BadRequestException(`Allocation (${formatMoney(aM)}) exceeds invoice ${inv.invoiceNumber} outstanding balance (${formatMoney(balM)})`);
        const newPaid = toMicros(inv.paidAmount.toString()) + aM;
        const newBal = balM - aM;
        await tx.freightInvoice.update({ where: { id: inv.id }, data: { paidAmount: formatMoney(newPaid), balanceAmount: formatMoney(newBal), status: newBal === 0n ? 'PAID' : 'PARTIALLY_PAID' } });
      } else if (d.direction === 'PAYMENT' && a.vendorBillId) {
        const bill = await tx.vendorBill.findFirst({ where: { id: a.vendorBillId, companyId: actor.companyId, transporterId: d.transporterId! } });
        if (!bill || !['APPROVED', 'PARTIALLY_PAID'].includes(bill.status)) throw new BadRequestException('Vendor bill is not approved/open for payment');
        const balM = toMicros(bill.balanceAmount.toString());
        if (aM > balM) throw new BadRequestException(`Allocation (${formatMoney(aM)}) exceeds vendor bill ${bill.billNumber} balance (${formatMoney(balM)})`);
        const newPaid = toMicros(bill.paidAmount.toString()) + aM;
        const newBal = balM - aM;
        await tx.vendorBill.update({ where: { id: bill.id }, data: { paidAmount: formatMoney(newPaid), balanceAmount: formatMoney(newBal), status: newBal === 0n ? 'PAID' : 'PARTIALLY_PAID' } });
      } else {
        throw new BadRequestException('Invalid allocation target for payment direction');
      }
    }

    // For customer refund, verify sufficient unapplied customer credit exists
    if (d.direction === 'REFUND' && d.partyType === 'CUSTOMER') {
      const creditWhere = { companyId: actor.companyId, customerId: d.customerId!, direction: 'RECEIPT', unappliedAmount: { gt: 0 } };
      const candidates = await tx.paymentTransaction.findMany({ where: creditWhere, select: { id: true } });
      await lockRows(tx, 'PaymentTransaction', actor.companyId, candidates.map(r => r.id));
      const unappliedRows = await tx.paymentTransaction.findMany({ where: { ...creditWhere, id: { in: candidates.map(r => r.id) } }, orderBy: [{ paymentDate: 'asc' }, { id: 'asc' }] });
      const availM = unappliedRows.reduce((s, r) => s + toMicros(r.unappliedAmount.toString()), 0n);
      if (totalM > availM) throw new BadRequestException(`Refund (${formatMoney(totalM)}) exceeds customer unapplied advance/overpayment balance (${formatMoney(availM)})`);
      let rem = totalM;
      for (const r of unappliedRows) {
        if (rem <= 0n) break;
        const rUn = toMicros(r.unappliedAmount.toString());
        const take = rUn < rem ? rUn : rem;
        await tx.paymentTransaction.update({ where: { id: r.id }, data: { unappliedAmount: formatMoney(rUn - take), allocatedAmount: formatMoney(toMicros(r.allocatedAmount.toString()) + take) } });
        rem -= take;
      }
    }

    const unappliedM = d.direction === 'REFUND' ? 0n : totalM - allocSumM;
    const payment = await tx.paymentTransaction.create({
      data: {
        companyId: actor.companyId,
        branchId: branch.id,
        voucherNumber: seq.number,
        direction: d.direction,
        partyType: d.partyType,
        customerId: d.customerId || null,
        transporterId: d.transporterId || null,
        driverId: d.driverId || null,
        cashBankAccountId: acc.id,
        paymentMethod: d.paymentMethod,
        paymentDate: payDate,
        referenceNumber: d.referenceNumber || null,
        amount: formatMoney(totalM),
        allocatedAmount: formatMoney(d.direction === 'REFUND' ? totalM : allocSumM),
        unappliedAmount: formatMoney(unappliedM),
        clearanceStatus: d.paymentMethod === 'CHEQUE' ? 'RECORDED' : 'CLEARED',
        externalExecutionStatus: d.externalExecutionStatus,
        notes: d.notes || null,
        createdById: actor.id,
        approvedById: actor.id,
        allocations: d.allocations.length
          ? { create: d.allocations.map(a => ({ invoiceId: a.invoiceId || null, vendorBillId: a.vendorBillId || null, amount: formatMoney(toMicros(a.amount)) })) }
          : undefined
      },
      include: { allocations: true }
    });

    const balDelta = d.direction === 'RECEIPT' ? totalM : -totalM;
    await moveCash(tx, actor.companyId, acc.id, balDelta);

    // Double-entry ledger posting
    if (d.direction === 'RECEIPT') {
      await postJournal(tx, actor, {
        entryDate: payDate,
        sourceType: 'PAYMENT_TRANSACTION',
        sourceId: payment.id,
        postingKey: 'POST',
        narration: `Customer receipt ${payment.voucherNumber}`,
        lines: [
          { accountCode: acc.ledgerAccountCode, debit: formatMoney(totalM), branchId: branch.id, description: `Receipt via ${d.paymentMethod}` },
          ...(allocSumM > 0n ? [{ accountCode: '1200', credit: formatMoney(allocSumM), branchId: branch.id, partyType: 'CUSTOMER', partyId: d.customerId, description: `Invoice receipt allocation` }] : []),
          ...(unappliedM > 0n ? [{ accountCode: '2300', credit: formatMoney(unappliedM), branchId: branch.id, partyType: 'CUSTOMER', partyId: d.customerId, description: `Unapplied customer advance / overpayment` }] : [])
        ]
      });
    } else if (d.direction === 'PAYMENT') {
      await postJournal(tx, actor, {
        entryDate: payDate,
        sourceType: 'PAYMENT_TRANSACTION',
        sourceId: payment.id,
        postingKey: 'POST',
        narration: `Vendor payment ${payment.voucherNumber}`,
        lines: [
          { accountCode: '2100', debit: formatMoney(totalM), branchId: branch.id, partyType: 'TRANSPORTER', partyId: d.transporterId, description: `Payment to transporter` },
          { accountCode: acc.ledgerAccountCode, credit: formatMoney(totalM), branchId: branch.id, description: `Paid via ${d.paymentMethod}` }
        ]
      });
    } else if (d.direction === 'REFUND') {
      await postJournal(tx, actor, {
        entryDate: payDate,
        sourceType: 'PAYMENT_TRANSACTION',
        sourceId: payment.id,
        postingKey: 'POST',
        narration: `Customer refund ${payment.voucherNumber}`,
        lines: [
          { accountCode: '2300', debit: formatMoney(totalM), branchId: branch.id, partyType: 'CUSTOMER', partyId: d.customerId, description: `Refund of customer overpayment/advance` },
          { accountCode: acc.ledgerAccountCode, credit: formatMoney(totalM), branchId: branch.id, description: `Refunded via ${d.paymentMethod}` }
        ]
      });
    }

    await recordActivity(tx, actor, 'PAYMENT', payment.id, 'CREATE', { note: `${d.direction} ${payment.voucherNumber}: ${formatMoney(totalM)} (${formatMoney(allocSumM)} allocated, ${formatMoney(unappliedM)} unapplied)` });
    return payment;
  }

  async allocateUnapplied(id: string, body: unknown, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'payments.write');
    checkUuid(id);
    const d = parse(allocateSchema, body);

    return inTransaction(this.db, claim, async tx => {
      await lockRows(tx, 'PaymentTransaction', actor.companyId, [id]);
      const pay = await tx.paymentTransaction.findFirst({ where: { id, companyId: actor.companyId } });
      if (!pay) throw new NotFoundException();
      requireBranch(actor, pay.branchId);

      const unappliedM = toMicros(pay.unappliedAmount.toString());
      const reqM = d.allocations.reduce((s, a) => s + toMicros(a.amount), 0n);
      if (reqM > unappliedM) throw new BadRequestException(`Requested allocation (${formatMoney(reqM)}) exceeds unapplied balance (${formatMoney(unappliedM)})`);

      await lockRows(tx, 'FreightInvoice', actor.companyId, d.allocations.map(a => a.invoiceId));
      await lockRows(tx, 'VendorBill', actor.companyId, d.allocations.map(a => a.vendorBillId));
      const allocationIds: string[] = [];
      for (const a of d.allocations) {
        const aM = toMicros(a.amount);
        if (pay.direction === 'RECEIPT' && a.invoiceId) {
          const inv = await tx.freightInvoice.findFirst({ where: { id: a.invoiceId, companyId: actor.companyId, customerId: pay.customerId! } });
          if (!inv || !['FINALIZED', 'PARTIALLY_PAID'].includes(inv.status)) throw new BadRequestException('Invoice is not open for allocation');
          const balM = toMicros(inv.balanceAmount.toString());
          if (aM > balM) throw new BadRequestException(`Allocation exceeds invoice ${inv.invoiceNumber} balance`);
          await tx.freightInvoice.update({ where: { id: inv.id }, data: { paidAmount: formatMoney(toMicros(inv.paidAmount.toString()) + aM), balanceAmount: formatMoney(balM - aM), status: balM - aM === 0n ? 'PAID' : 'PARTIALLY_PAID' } });
          allocationIds.push((await tx.paymentAllocation.create({ data: { paymentId: pay.id, invoiceId: inv.id, amount: formatMoney(aM) } })).id);
        } else if (pay.direction === 'PAYMENT' && a.vendorBillId) {
          const bill = await tx.vendorBill.findFirst({ where: { id: a.vendorBillId, companyId: actor.companyId, transporterId: pay.transporterId! } });
          if (!bill || !['APPROVED', 'PARTIALLY_PAID'].includes(bill.status)) throw new BadRequestException('Vendor bill is not open');
          const balM = toMicros(bill.balanceAmount.toString());
          if (aM > balM) throw new BadRequestException(`Allocation exceeds vendor bill ${bill.billNumber} balance`);
          await tx.vendorBill.update({ where: { id: bill.id }, data: { paidAmount: formatMoney(toMicros(bill.paidAmount.toString()) + aM), balanceAmount: formatMoney(balM - aM), status: balM - aM === 0n ? 'PAID' : 'PARTIALLY_PAID' } });
          allocationIds.push((await tx.paymentAllocation.create({ data: { paymentId: pay.id, vendorBillId: bill.id, amount: formatMoney(aM) } })).id);
        } else {
          throw new BadRequestException('Invalid allocation target');
        }
      }

      if (pay.direction === 'RECEIPT') {
        await postJournal(tx, actor, {
          entryDate: new Date(),
          sourceType: 'PAYMENT_ALLOCATION',
          sourceId: pay.id,
          postingKey: `ALLOC_${allocationIds[0]}`,
          narration: `Applied customer advance from ${pay.voucherNumber}`,
          lines: [
            { accountCode: '2300', debit: formatMoney(reqM), branchId: pay.branchId, partyType: 'CUSTOMER', partyId: pay.customerId, description: `Apply unapplied advance` },
            { accountCode: '1200', credit: formatMoney(reqM), branchId: pay.branchId, partyType: 'CUSTOMER', partyId: pay.customerId, description: `Clear customer receivable` }
          ]
        });
      }

      return tx.paymentTransaction.update({
        where: { id: pay.id },
        data: { allocatedAmount: formatMoney(toMicros(pay.allocatedAmount.toString()) + reqM), unappliedAmount: formatMoney(unappliedM - reqM) },
        include: { allocations: true }
      });
    });
  }

  async updateClearance(id: string, clearanceStatus: string, actor: Actor) {
    requirePermission(actor, 'payments.approve');
    checkUuid(id);
    if (!['RECORDED', 'CLEARED', 'BOUNCED'].includes(clearanceStatus)) throw new BadRequestException('Invalid clearance status');
    const pay = await this.db.paymentTransaction.findFirst({ where: { id, companyId: actor.companyId } });
    if (!pay) throw new NotFoundException();
    requireBranch(actor, pay.branchId);
    return this.db.paymentTransaction.update({ where: { id }, data: { clearanceStatus } });
  }

  async voucherPdf(id: string, actor: Actor, res: Response) {
    requirePermission(actor, 'payments.read');
    checkUuid(id);
    const pay = await this.db.paymentTransaction.findFirst({ where: { id, companyId: actor.companyId }, include: { customer: true, transporter: true, driver: true, cashBankAccount: true } });
    if (!pay) throw new NotFoundException();
    requireBranch(actor, pay.branchId);
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const partyName = pay.customer?.displayName || pay.transporter?.legalName || pay.driver?.name || '-';
    const buf = generateVoucherPdf({
      company,
      title: pay.direction === 'RECEIPT' ? 'RECEIPT VOUCHER' : pay.direction === 'REFUND' ? 'REFUND VOUCHER' : 'PAYMENT VOUCHER',
      voucherNumber: pay.voucherNumber,
      date: pay.paymentDate,
      partyLabel: pay.partyType,
      partyName,
      rows: [
        ['Account', `${pay.cashBankAccount.name} (${pay.cashBankAccount.code})`],
        ['Method / Ref', `${pay.paymentMethod} / ${pay.referenceNumber || '-'}`],
        ['Amount', `INR ${pay.amount}`],
        ['Allocated / Unapplied', `INR ${pay.allocatedAmount} / INR ${pay.unappliedAmount}`],
        ['Clearance / Execution', `${pay.clearanceStatus} / ${pay.externalExecutionStatus}`],
        ['Notes', pay.notes || '-']
      ]
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${pay.voucherNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
    res.send(buf);
  }

  // --- Receivables Aging & Statements ---
  async receivablesAging(actor: Actor) {
    requirePermission(actor, 'finance.reports');
    const invoices = await this.db.freightInvoice.findMany({
      where: { companyId: actor.companyId, ...branchWhere(actor), invoiceType: { in: ['TAX_INVOICE', 'DEBIT_NOTE'] }, status: { in: ['FINALIZED', 'PARTIALLY_PAID'] } },
      include: { customer: { select: { id: true, code: true, displayName: true, creditLimit: true, creditDays: true } } },
      orderBy: { dueDate: 'asc' }
    });
    const now = Date.now();
    const buckets = { current: 0n, d1_30: 0n, d31_60: 0n, d61_90: 0n, d90Plus: 0n, total: 0n };
    for (const inv of invoices) {
      const bal = toMicros(inv.balanceAmount.toString());
      buckets.total += bal;
      const overdueDays = Math.floor((now - inv.dueDate.getTime()) / 86400000);
      if (overdueDays <= 0) buckets.current += bal;
      else if (overdueDays <= 30) buckets.d1_30 += bal;
      else if (overdueDays <= 60) buckets.d31_60 += bal;
      else if (overdueDays <= 90) buckets.d61_90 += bal;
      else buckets.d90Plus += bal;
    }
    return {
      summary: {
        current: formatMoney(buckets.current),
        days1To30: formatMoney(buckets.d1_30),
        days31To60: formatMoney(buckets.d31_60),
        days61To90: formatMoney(buckets.d61_90),
        days90Plus: formatMoney(buckets.d90Plus),
        totalOutstanding: formatMoney(buckets.total)
      },
      invoices
    };
  }

  async customerStatement(customerId: string, actor: Actor) {
    requirePermission(actor, 'finance.reports');
    checkUuid(customerId);
    const customer = await this.db.customer.findFirst({ where: { id: customerId, companyId: actor.companyId } });
    if (!customer) throw new NotFoundException();
    if (customer.branchId) requireBranch(actor, customer.branchId);
    const [invoices, receipts] = await Promise.all([
      this.db.freightInvoice.findMany({ where: { companyId: actor.companyId, ...branchWhere(actor), customerId, status: { not: 'CANCELLED' }, invoiceType: { not: 'PRO_FORMA' } }, orderBy: { invoiceDate: 'asc' } }),
      this.db.paymentTransaction.findMany({ where: { companyId: actor.companyId, ...branchWhere(actor), customerId }, orderBy: { paymentDate: 'asc' } })
    ]);
    const totalBilledM = invoices.reduce((s, i) => s + (i.invoiceType === 'CREDIT_NOTE' ? -toMicros(i.totalAmount.toString()) : toMicros(i.totalAmount.toString())), 0n);
    const totalReceiptsM = receipts.reduce((s, r) => s + (r.direction === 'REFUND' ? -toMicros(r.amount.toString()) : toMicros(r.amount.toString())), 0n);
    const outstandingReceivableM = invoices.filter(i => ['FINALIZED', 'PARTIALLY_PAID'].includes(i.status)).reduce((s, i) => s + toMicros(i.balanceAmount.toString()), 0n);
    const unappliedAdvanceM = receipts.filter(r => r.direction === 'RECEIPT').reduce((s, r) => s + toMicros(r.unappliedAmount.toString()), 0n);
    return {
      customer: { id: customer.id, code: customer.code, displayName: customer.displayName, creditLimit: customer.creditLimit },
      totalBilled: formatMoney(totalBilledM),
      totalReceivedNet: formatMoney(totalReceiptsM),
      outstandingReceivable: formatMoney(outstandingReceivableM),
      unappliedAdvance: formatMoney(unappliedAdvanceM),
      invoices,
      receipts
    };
  }

  // --- Comprehensive Trip Financial Summary & Profitability + PTL Cost Allocation ---
  async tripFinancialSummary(tripId: string, actor: Actor, methodQuery?: string) {
    requirePermission(actor, 'finance.reports');
    checkUuid(tripId);
    const trip = await this.db.trip.findFirst({
      where: { id: tripId, companyId: actor.companyId },
      include: {
        consignments: { include: { consignment: { include: { booking: true } } } },
        expenses: { where: { status: { notIn: ['REJECTED', 'REVERSED'] } } },
        driverAdvances: { where: { status: 'DISBURSED' } },
        driverSettlements: true,
        hireAgreement: true,
        vendorBillLines: { include: { vendorBill: true } },
        invoiceLines: { include: { invoice: true } }
      }
    });
    if (!trip) throw new NotFoundException();
    requireBranch(actor, trip.branchId);

    // 1. Estimated & Confirmed Billable Revenue (excluding pass-through tax)
    const bookingIds = [...new Set(trip.consignments.map(l => l.consignment.bookingId))];
    const confirmedBookings = await this.db.booking.findMany({ where: { id: { in: bookingIds }, companyId: actor.companyId } });
    const estimatedRevenueM = confirmedBookings.reduce((s, b) => s + toMicros(b.baseFreight.toString()) + toMicros(b.additionalChargesTotal.toString()) - toMicros(b.discountAmount.toString()), 0n);

    // Invoices covering this trip OR its consignments/bookings
    const cnIds = trip.consignments.map(l => l.consignmentId);
    const relatedInvLines = await this.db.freightInvoiceLine.findMany({
      where: {
        invoice: { companyId: actor.companyId, invoiceType: 'TAX_INVOICE', status: { in: ['FINALIZED', 'PARTIALLY_PAID', 'PAID'] } },
        OR: [{ tripId }, ...(cnIds.length ? [{ consignmentId: { in: cnIds } }] : []), ...(bookingIds.length ? [{ bookingId: { in: bookingIds } }] : [])]
      },
      include: { invoice: true }
    });
    const invoicedPreTaxM = relatedInvLines.reduce((s, l) => s + toMicros(l.lineTotal.toString()), 0n);
    const uniqueInvMap = new Map(relatedInvLines.map(l => [l.invoiceId, l.invoice]));
    const invoicedGrossM = [...uniqueInvMap.values()].reduce((s, i) => s + toMicros(i.totalAmount.toString()), 0n);
    const receivedPaymentsM = [...uniqueInvMap.values()].reduce((s, i) => s + toMicros(i.paidAmount.toString()), 0n);

    // 2. Approved Direct Operating Expenses (pre-tax; never double-counting driver advances!)
    const estimatedExpM = trip.expenses.filter(e => e.isEstimate).reduce((s, e) => s + toMicros(e.totalAmount.toString()), 0n);
    const approvedDirectExpM = trip.expenses
      .filter(e => !e.isEstimate && e.status === 'APPROVED')
      .reduce((s, e) => s + (toMicros(e.totalAmount.toString()) - toMicros(e.taxAmount.toString())), 0n);
    const pendingExpCount = trip.expenses.filter(e => !e.isEstimate && ['DRAFT', 'PENDING_APPROVAL'].includes(e.status)).length;

    // 3. Hired-Vehicle Cost (distinct from owned operating costs!)
    const approvedBillLinesM = trip.vendorBillLines
      .filter(l => ['APPROVED', 'PARTIALLY_PAID', 'PAID'].includes(l.vendorBill.status))
      .reduce((s, l) => s + toMicros(l.amount.toString()), 0n);
    const hiredVehicleCostM = approvedBillLinesM > 0n
      ? approvedBillLinesM
      : trip.hireAgreement && trip.hireAgreement.status === 'APPROVED'
        ? toMicros(trip.hireAgreement.agreedTotal.toString())
        : 0n;
    const transporterBillsMap = new Map(trip.vendorBillLines.map(l => [l.vendorBillId, l.vendorBill]));
    const transporterPaidM = [...transporterBillsMap.values()].reduce((s, b) => s + toMicros(b.paidAmount.toString()), 0n);
    const transporterOutstandingM = [...transporterBillsMap.values()].reduce((s, b) => s + toMicros(b.balanceAmount.toString()), 0n);

    // 4. Driver Advances & Settlements (tracked separately, NOT added to trip expense!)
    const driverAdvancesM = trip.driverAdvances.reduce((s, a) => s + toMicros(a.disbursedAmount.toString()), 0n);
    const driverSettlementOutstandingM = trip.driverSettlements.reduce((s, st) => s + toMicros(st.outstandingBalance.toString()), 0n);

    // 5. Recognized Revenue, Total Recognized Cost & Contribution
    const recognizedRevenueM = invoicedPreTaxM > 0n ? invoicedPreTaxM : estimatedRevenueM;
    const totalRecognizedCostM = approvedDirectExpM + hiredVehicleCostM;
    const contribution = calculateMargin(formatMoney(recognizedRevenueM), formatMoney(hiredVehicleCostM), formatMoney(approvedDirectExpM));
    const isFinalProfit = trip.financialSettlementStatus === 'CLOSED' && pendingExpCount === 0 && invoicedPreTaxM > 0n;

    // 6. PTL Cost Allocation across consolidated consignments
    const allocMethod = (['WEIGHT', 'PACKAGES', 'REVENUE'].includes(String(methodQuery || '').toUpperCase())
      ? String(methodQuery).toUpperCase()
      : trip.ptlAllocationMethod || 'WEIGHT') as 'WEIGHT' | 'PACKAGES' | 'REVENUE';
    const ptlAllocations = allocatePtlCosts(
      formatMoney(totalRecognizedCostM),
      allocMethod,
      trip.consignments.map(l => ({
        id: l.id,
        consignmentNumber: l.consignment.consignmentNumber,
        weightKg: Number(l.loadedWeightKg ?? l.plannedWeightKg),
        packages: l.loadedPackages ?? l.plannedPackages,
        revenue: Number(l.consignment.freightAmount || 0)
      }))
    );

    return {
      tripId: trip.id,
      tripNumber: trip.tripNumber,
      tripType: trip.tripType,
      serviceMode: trip.serviceMode,
      operationalStatus: trip.status,
      financialSettlementStatus: trip.financialSettlementStatus,
      isFinalProfit,
      profitabilityNote: isFinalProfit
        ? 'Finalized actual profitability (trip financially closed and invoiced)'
        : 'Provisional estimate — trip has pending billing, unapproved expenses, or is not yet financially closed',
      revenue: {
        estimatedFreightRevenue: formatMoney(estimatedRevenueM),
        invoicedPreTaxRevenue: formatMoney(invoicedPreTaxM),
        invoicedTotalWithTax: formatMoney(invoicedGrossM),
        receivedCustomerPayments: formatMoney(receivedPaymentsM),
        recognizedOperatingRevenue: formatMoney(recognizedRevenueM)
      },
      costs: {
        estimatedTripExpenses: formatMoney(estimatedExpM),
        approvedDirectExpensesPreTax: formatMoney(approvedDirectExpM),
        pendingExpenseApprovals: pendingExpCount,
        approvedHiredVehicleCost: formatMoney(hiredVehicleCostM),
        totalRecognizedOperatingCost: formatMoney(totalRecognizedCostM)
      },
      balancesAndSettlements: {
        driverAdvancesDisbursed: formatMoney(driverAdvancesM),
        driverSettlementOutstanding: formatMoney(driverSettlementOutstandingM),
        transporterPaymentsMade: formatMoney(transporterPaidM),
        transporterOutstandingPayable: formatMoney(transporterOutstandingM)
      },
      profitability: {
        tripContribution: contribution.estimatedGrossProfit,
        contributionMarginPct: contribution.estimatedMarginPct
      },
      ptlAllocationMethod: allocMethod,
      ptlCostAllocations: ptlAllocations
    };
  }

  async closeTripFinancially(tripId: string, body: { notes?: string; ptlAllocationMethod?: string }, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'trips.financial_close');
    checkUuid(tripId);
    return inTransaction(this.db, claim, async tx => {
      await lockRows(tx, 'Trip', actor.companyId, [tripId]);
      const trip = await tx.trip.findFirst({
        where: { id: tripId, companyId: actor.companyId },
        include: { expenses: true, driverSettlements: true }
      });
      if (!trip) throw new NotFoundException();
      requireBranch(actor, trip.branchId);
      if (trip.financialSettlementStatus === 'CLOSED') return trip;

      const pendingExpenses = trip.expenses.filter(e => !e.isEstimate && ['DRAFT', 'PENDING_APPROVAL'].includes(e.status));
      if (pendingExpenses.length > 0) {
        throw new BadRequestException(`${pendingExpenses.length} trip expense(s) are still pending approval; approve or reject them before financial closure`);
      }

      const updated = await tx.trip.update({
        where: { id: tripId },
        data: {
          financialSettlementStatus: 'CLOSED',
          financialClosedAt: new Date(),
          financialClosedById: actor.id,
          financialClosureNotes: body?.notes || null,
          ...(body?.ptlAllocationMethod && ['WEIGHT', 'PACKAGES', 'REVENUE'].includes(body.ptlAllocationMethod) ? { ptlAllocationMethod: body.ptlAllocationMethod } : {})
        }
      });
      await recordActivity(tx, actor, 'TRIP', tripId, 'FINANCIAL_CLOSE', { note: body?.notes || 'Trip financially closed (independent of operational status and invoice payment status)' });
      return updated;
    });
  }
}

@Controller('api/payments')
export class PaymentsController {
  constructor(@Inject(PaymentsService) private service: PaymentsService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.list(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, 'PAYMENT_CREATE', req.headers['idempotency-key'], body, claim => this.service.create(body, actor, claim));
  }
  @Post(':id/allocate') async allocate(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { 
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `PAYMENT_ALLOCATE:${id}`, req.headers['idempotency-key'], body, claim => this.service.allocateUnapplied(id, body, actor, claim));
  }
  @Patch(':id/clearance') async clearance(@Req() req: Request, @Param('id') id: string, @Body() body: { clearanceStatus: string }) { return this.service.updateClearance(id, body?.clearanceStatus, await actorFromRequest(this.db, req)); }
  @Get(':id/pdf') async pdf(@Req() req: Request, @Param('id') id: string, @Res() res: Response) { return this.service.voucherPdf(id, await actorFromRequest(this.db, req), res); }
}

@Controller('api/finance')
export class FinanceReportsController {
  constructor(@Inject(PaymentsService) private service: PaymentsService, @Inject(Db) private db: Db) {}
  @Get('receivables/aging') async arAging(@Req() req: Request) { return this.service.receivablesAging(await actorFromRequest(this.db, req)); }
  @Get('statements/customer/:customerId') async custStmt(@Req() req: Request, @Param('customerId') id: string) { return this.service.customerStatement(id, await actorFromRequest(this.db, req)); }
  @Get('trips/:tripId/summary') async tripSummary(@Req() req: Request, @Param('tripId') id: string, @Query('method') method?: string) { return this.service.tripFinancialSummary(id, await actorFromRequest(this.db, req), method); }
  @Post('trips/:tripId/close') async closeTrip(@Req() req: Request, @Param('tripId') id: string, @Body() body: any) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `TRIP_FIN_CLOSE:${id}`, req.headers['idempotency-key'], body, claim => this.service.closeTripFinancially(id, body || {}, actor, claim));
  }
}
