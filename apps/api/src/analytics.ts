import { BadRequestException, Controller, ForbiddenException, Get, Inject, Injectable, NotFoundException, Param, Query, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { formatMoney, toMicros } from './pricing';
import { allocatePtlCosts } from './ledger';
import { calculateFuelEfficiency } from './expenses';
import { evaluateEntityCompliance, evaluateScheduleStatus } from './maintenance';
import { buildCsv, buildXlsxBuffer } from './spreadsheet';
import { generateReportPdf } from './pdf';

export interface FleetUtilizationResult {
  activeVehiclesCount: number;
  periodDays: number;
  totalFleetVehicleDays: number;
  maintenanceDowntimeDays: number;
  availableVehicleDays: number;
  utilizedVehicleDays: number;
  utilizationPct: number | null;
  methodology: string;
}

export function calculateFleetUtilization(params: {
  periodStart: Date;
  periodEnd: Date;
  vehicleIds: string[];
  trips: Array<{ vehicleId: string | null; startAt: Date; endAt: Date }>;
  maintenanceDowntimeHours: number;
}): FleetUtilizationResult {
  const startMs = params.periodStart.getTime();
  const endMs = Math.max(startMs + 86400000, params.periodEnd.getTime());
  const periodDays = Math.max(1, Math.ceil((endMs - startMs) / 86400000));
  const activeSet = new Set(params.vehicleIds);
  const totalFleetVehicleDays = activeSet.size * periodDays;
  const maintenanceDowntimeDays = Number(Math.min(totalFleetVehicleDays, Math.max(0, params.maintenanceDowntimeHours / 24)).toFixed(2));
  const availableVehicleDays = Number(Math.max(0, totalFleetVehicleDays - maintenanceDowntimeDays).toFixed(2));

  const perVehicleMs = new Map<string, number>();
  for (const t of params.trips) {
    if (!t.vehicleId || !activeSet.has(t.vehicleId)) continue;
    const s = Math.max(startMs, t.startAt.getTime());
    const e = Math.min(endMs, Math.max(s, t.endAt.getTime()));
    if (e > s) {
      perVehicleMs.set(t.vehicleId, (perVehicleMs.get(t.vehicleId) || 0) + (e - s));
    }
  }
  let utilizedDays = 0;
  for (const ms of perVehicleMs.values()) {
    utilizedDays += Math.min(periodDays, ms / 86400000);
  }
  const utilizedVehicleDays = Number(Math.min(availableVehicleDays, utilizedDays).toFixed(2));
  const utilizationPct = availableVehicleDays > 0 ? Number(((utilizedVehicleDays / availableVehicleDays) * 100).toFixed(2)) : null;

  return {
    activeVehiclesCount: activeSet.size,
    periodDays,
    totalFleetVehicleDays,
    maintenanceDowntimeDays,
    availableVehicleDays,
    utilizedVehicleDays,
    utilizationPct,
    methodology: 'Utilized trip vehicle-days within period divided by (Active vehicles * Period days - Maintenance downtime days). Null when available vehicle-days is zero.'
  };
}

export interface OnTimeDeliveryResult {
  evaluatedCount: number;
  onTimeCount: number;
  lateCount: number;
  excludedMissingTimestampCount: number;
  onTimePct: number | null;
  methodology: string;
}

export function calculateOnTimeDelivery(
  records: Array<{ plannedDeliveryAt: Date | null | undefined; actualDeliveredAt: Date | null | undefined }>
): OnTimeDeliveryResult {
  let evaluatedCount = 0;
  let onTimeCount = 0;
  let lateCount = 0;
  let excludedMissingTimestampCount = 0;

  for (const r of records) {
    if (!r.plannedDeliveryAt || !r.actualDeliveredAt) {
      excludedMissingTimestampCount++;
      continue;
    }
    evaluatedCount++;
    if (r.actualDeliveredAt.getTime() <= r.plannedDeliveryAt.getTime()) onTimeCount++;
    else lateCount++;
  }
  const onTimePct = evaluatedCount > 0 ? Number(((onTimeCount / evaluatedCount) * 100).toFixed(2)) : null;
  return {
    evaluatedCount,
    onTimeCount,
    lateCount,
    excludedMissingTimestampCount,
    onTimePct,
    methodology: 'Delivered consignments where actualDeliveredAt <= plannedDeliveryAt divided by deliveries having both timestamps. Records missing either timestamp are excluded and disclosed.'
  };
}

export function calculateEnquiryConversion(statuses: string[]): {
  totalEnquiries: number;
  eligibleEnquiries: number;
  convertedCount: number;
  conversionRatePct: number | null;
} {
  const totalEnquiries = statuses.length;
  const eligible = statuses.filter(s => s !== 'CANCELLED');
  const convertedCount = eligible.filter(s => s === 'CONVERTED').length;
  return {
    totalEnquiries,
    eligibleEnquiries: eligible.length,
    convertedCount,
    conversionRatePct: eligible.length > 0 ? Number(((convertedCount / eligible.length) * 100).toFixed(2)) : null
  };
}

export interface ReportCatalogItem {
  key: string;
  title: string;
  category: 'Sales & Bookings' | 'Transportation Operations' | 'Fleet & Compliance' | 'Finance & Ledger' | 'Profitability & Branch';
  financial: boolean;
  drilldownSection: string;
  description: string;
}

export const REPORT_CATALOG: ReportCatalogItem[] = [
  { key: 'sales_enquiries', title: 'Sales & Enquiries Report', category: 'Sales & Bookings', financial: false, drilldownSection: 'enquiries', description: 'Enquiry pipeline by source, branch, status, and cargo volume' },
  { key: 'quotation_conversion', title: 'Quotation Conversion Report', category: 'Sales & Bookings', financial: false, drilldownSection: 'quotations', description: 'Quotation issuance, approval, acceptance, and booking conversion' },
  { key: 'booking_register', title: 'Booking Register', category: 'Sales & Bookings', financial: false, drilldownSection: 'bookings', description: 'Confirmed and active bookings with freight, load type, and dispatch readiness' },
  { key: 'customer_freight', title: 'Customer Freight Report', category: 'Sales & Bookings', financial: true, drilldownSection: 'freight_invoices', description: 'Customer-wise booked freight, invoiced pre-tax revenue, and collections' },
  { key: 'consignment_register', title: 'Consignment Register', category: 'Sales & Bookings', financial: false, drilldownSection: 'consignments', description: 'Consignment-level consignor, consignee, weights, payment mode, and status' },
  { key: 'lorry_receipt_register', title: 'Lorry Receipt Register', category: 'Sales & Bookings', financial: false, drilldownSection: 'lorry_receipts', description: 'Issued and draft LRs/GRs/Bilties with vehicle, driver, and revision count' },
  { key: 'route_performance', title: 'Route Performance Report', category: 'Transportation Operations', financial: false, drilldownSection: 'trip_planning', description: 'Origin-destination corridor trip volume, delays, and transit performance' },
  { key: 'trip_register', title: 'Trip Register', category: 'Transportation Operations', financial: false, drilldownSection: 'trip_planning', description: 'All FTL and PTL trips with allocation, weight, and lifecycle status' },
  { key: 'vehicle_allocation', title: 'Vehicle Allocation Report', category: 'Transportation Operations', financial: false, drilldownSection: 'vehicle_allocation', description: 'Owned vs hired vehicle assignments, capacity utilization, and overlap history' },
  { key: 'driver_performance', title: 'Driver Performance Report', category: 'Transportation Operations', financial: false, drilldownSection: 'drivers', description: 'Driver completed trips, on-time deliveries, and incident counts' },
  { key: 'dispatch_report', title: 'Dispatch Report', category: 'Transportation Operations', financial: false, drilldownSection: 'loading_dispatch', description: 'Dispatched trips with actual departure, odometer, seal, and challans' },
  { key: 'shipment_tracking', title: 'Shipment Tracking Report', category: 'Transportation Operations', financial: false, drilldownSection: 'shipment_tracking', description: 'Active transit status, last reported location, GPS vs manual source, and delays' },
  { key: 'delivery_performance', title: 'Delivery Performance Report', category: 'Transportation Operations', financial: false, drilldownSection: 'delivery_management', description: 'Delivery outcomes, accepted vs damaged packages, and on-time rate (strict timestamps)' },
  { key: 'pending_pod', title: 'Pending POD Report', category: 'Transportation Operations', financial: false, drilldownSection: 'proof_of_delivery', description: 'Deliveries awaiting POD upload, verification, or resubmission' },
  { key: 'incident_return', title: 'Incident & Return Report', category: 'Transportation Operations', financial: false, drilldownSection: 'incidents_returns', description: 'Operational exceptions, breakdowns, and cargo return movements' },
  { key: 'trip_expenses', title: 'Trip Expense Report', category: 'Fleet & Compliance', financial: true, drilldownSection: 'trip_expenses', description: 'Estimated vs approved trip expenses by category and payment source' },
  { key: 'fuel_efficiency', title: 'Fuel Efficiency Report', category: 'Fleet & Compliance', financial: false, drilldownSection: 'fuel_management', description: 'Verified odometer-interval fuel consumption and km/L per vehicle' },
  { key: 'vehicle_maintenance', title: 'Vehicle Maintenance Report', category: 'Fleet & Compliance', financial: false, drilldownSection: 'vehicle_maintenance', description: 'Work orders, spare parts, workshop costs, and vehicle downtime hours' },
  { key: 'fleet_compliance', title: 'Fleet Compliance Report', category: 'Fleet & Compliance', financial: false, drilldownSection: 'fleet_compliance', description: 'Vehicle and driver statutory documents, expiry alerts, and allocation blocks' },
  { key: 'customer_invoices', title: 'Customer Invoice Register', category: 'Finance & Ledger', financial: true, drilldownSection: 'freight_invoices', description: 'Tax invoices, credit/debit notes, tax treatments, totals, and balances' },
  { key: 'vendor_bills', title: 'Vendor Bill Register', category: 'Finance & Ledger', financial: true, drilldownSection: 'vendor_bills', description: 'Transporter vendor bills with subtotal, tax, TDS, net payable, and status' },
  { key: 'receivables_aging', title: 'Customer Receivables Aging', category: 'Finance & Ledger', financial: true, drilldownSection: 'receivables', description: 'Open customer invoices grouped by overdue aging buckets' },
  { key: 'payables_aging', title: 'Vendor Payables Aging', category: 'Finance & Ledger', financial: true, drilldownSection: 'payables', description: 'Open vendor bills grouped by overdue aging buckets' },
  { key: 'driver_advances', title: 'Driver Advance Report', category: 'Finance & Ledger', financial: true, drilldownSection: 'driver_advances', description: 'Requested, approved, and disbursed trip advances tracked as receivables' },
  { key: 'driver_settlements', title: 'Driver Settlement Report', category: 'Finance & Ledger', financial: true, drilldownSection: 'driver_settlements', description: 'Driver advance vs approved expense reconciliations and outstanding balances' },
  { key: 'cash_bank_register', title: 'Cash & Bank Transaction Register', category: 'Finance & Ledger', financial: true, drilldownSection: 'cash_bank', description: 'Customer receipts, vendor payments, refunds, and clearance statuses' },
  { key: 'trial_balance', title: 'Trial Balance', category: 'Finance & Ledger', financial: true, drilldownSection: 'cash_bank', description: 'Double-entry sub-ledger debit/credit balances reconciling directly to JournalLine' },
  { key: 'trip_profitability', title: 'Trip Profitability Report', category: 'Profitability & Branch', financial: true, drilldownSection: 'trip_profitability', description: 'Trip-wise invoiced pre-tax revenue, direct expenses, vehicle hire, and trip contribution' },
  { key: 'customer_contribution', title: 'Customer Contribution Report', category: 'Profitability & Branch', financial: true, drilldownSection: 'trip_profitability', description: 'Customer contribution using Phase 4 PTL cost allocation with unallocated-cost disclosure' },
  { key: 'route_contribution', title: 'Route Contribution Report', category: 'Profitability & Branch', financial: true, drilldownSection: 'trip_profitability', description: 'Route corridor invoiced revenue vs direct trip and hire costs' },
  { key: 'vehicle_operating_cost', title: 'Vehicle Operating Cost Report', category: 'Profitability & Branch', financial: true, drilldownSection: 'vehicle_maintenance', description: 'Vehicle-wise fuel, direct trip expenses, maintenance, and hire costs' },
  { key: 'branch_performance', title: 'Branch Performance Report', category: 'Profitability & Branch', financial: true, drilldownSection: 'branches', description: 'Branch-level bookings, trips, deliveries, invoiced revenue, and direct costs' }
];

function resolveDateRange(query: Record<string, string>, financialYearStart = 4): { from: Date; to: Date; fyLabel: string | null } {
  const now = new Date();
  if (query.financialYear && /^\d{4}-\d{2}$/.test(query.financialYear)) {
    const startYear = Number(query.financialYear.slice(0, 4));
    const from = new Date(Date.UTC(startYear, financialYearStart - 1, 1, 0, 0, 0));
    const to = new Date(Date.UTC(startYear + 1, financialYearStart - 1, 0, 23, 59, 59, 999));
    return { from, to, fyLabel: query.financialYear };
  }
  const from = query.fromDate ? new Date(query.fromDate) : new Date(now.getTime() - 90 * 86400000);
  const to = query.toDate ? new Date(query.toDate) : new Date(now.getTime() + 86400000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new BadRequestException('Invalid fromDate or toDate');
  return { from, to, fyLabel: null };
}

function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

@Injectable()
export class AnalyticsService {
  constructor(@Inject(Db) private db: Db) {}

  private hasFinancialAccess(actor: Actor): boolean {
    return actor.permissions.includes('analytics.financial') || actor.permissions.includes('finance.reports');
  }

  private resolveBranchFilter(actor: Actor, branchId?: string) {
    if (branchId) {
      checkUuid(branchId);
      requireBranch(actor, branchId);
      return { branchId };
    }
    return branchWhere(actor);
  }

  async executiveDashboard(actor: Actor, query: Record<string, string>) {
    if (!actor.permissions.includes('analytics.read') && !actor.permissions.includes('company.read')) {
      throw new ForbiddenException('Permission denied');
    }
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const { from, to, fyLabel } = resolveDateRange(query, company.financialYearStart);
    const bFilter = this.resolveBranchFilter(actor, query.branchId);
    const canFinancial = this.hasFinancialAccess(actor);

    const routeQ = query.route?.trim().toLowerCase() || '';
    const ownershipFilter = query.ownershipType || '';
    const customerId = query.customerId ? (checkUuid(query.customerId), query.customerId) : undefined;
    const transporterId = query.transporterId ? (checkUuid(query.transporterId), query.transporterId) : undefined;

    const [
      enquiries,
      bookings,
      consignments,
      trips,
      deliveries,
      vehicles,
      workOrders,
      schedules,
      expiringDocsCount,
      openIncidentsCount,
      pendingQuotationsCount,
      invoices,
      expenses,
      hireAgreements,
      vendorBills,
      payments,
      driverAdvances,
      driverSettlements
    ] = await Promise.all([
      this.db.enquiry.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), enquiryDate: { gte: from, lte: to } }, select: { id: true, status: true, enquiryDate: true } }),
      this.db.booking.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), bookingDate: { gte: from, lte: to } }, select: { id: true, status: true, bookingDate: true, expectedDeliveryDate: true, pickupCity: true, deliveryCity: true, totalFreight: true } }),
      this.db.consignment.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), status: { in: ['DRAFT', 'READY', 'AWAITING_VEHICLE_ALLOCATION', 'PARTIALLY_DELIVERED'] } }, include: { tripLegs: { where: { status: { notIn: ['CANCELLED', 'TRANSFERRED'] } }, select: { plannedPackages: true } } } }),
      this.db.trip.findMany({
        where: {
          companyId: actor.companyId,
          ...bFilter,
          ...(transporterId ? { transporterId } : {}),
          ...(ownershipFilter ? { vehicle: { ownershipType: ownershipFilter } } : {}),
          plannedDepartureAt: { gte: from, lte: to }
        },
        include: { vehicle: { select: { id: true, ownershipType: true } } }
      }),
      this.db.deliveryRecord.findMany({
        where: { companyId: actor.companyId, ...bFilter, arrivalAt: { gte: from, lte: to } },
        include: { consignment: { select: { booking: { select: { expectedDeliveryDate: true } } } }, trip: { select: { plannedArrivalAt: true } } }
      }),
      this.db.vehicle.findMany({
        where: { companyId: actor.companyId, active: true, ...(query.branchId ? { branchId: query.branchId } : (actor.allBranches ? {} : { OR: [{ branchId: null }, { branchId: { in: actor.branchIds } }] })), ...(ownershipFilter ? { ownershipType: ownershipFilter } : {}) },
        select: { id: true, status: true, ownershipType: true, maintenanceBlocked: true, odometer: true, operatingHours: true }
      }),
      this.db.maintenanceWorkOrder.findMany({ where: { companyId: actor.companyId, ...bFilter, reportedAt: { gte: from, lte: to }, status: { not: 'CANCELLED' } } }),
      this.db.maintenanceSchedule.findMany({ where: { companyId: actor.companyId, active: true }, include: { vehicle: { select: { odometer: true, operatingHours: true } } } }),
      this.db.document.count({ where: { companyId: actor.companyId, isLatestVersion: true, archivedAt: null, expiryDate: { lte: new Date(Date.now() + 30 * 86400000) } } }),
      this.db.operationalIncident.count({ where: { companyId: actor.companyId, ...bFilter, status: { in: ['OPEN', 'INVESTIGATING', 'ACTION_TAKEN'] } } }),
      this.db.quotation.count({ where: { companyId: actor.companyId, ...bFilter, status: 'PENDING_APPROVAL' } }),
      canFinancial ? this.db.freightInvoice.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), invoiceDate: { gte: from, lte: to }, status: { not: 'CANCELLED' } } }) : Promise.resolve([]),
      canFinancial ? this.db.tripExpense.findMany({ where: { companyId: actor.companyId, ...bFilter, expenseDate: { gte: from, lte: to }, status: { notIn: ['REJECTED', 'REVERSED'] } } }) : Promise.resolve([]),
      canFinancial ? this.db.vehicleHireAgreement.findMany({ where: { companyId: actor.companyId, ...(transporterId ? { transporterId } : {}), status: 'APPROVED', createdAt: { gte: from, lte: to } } }) : Promise.resolve([]),
      canFinancial ? this.db.vendorBill.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(transporterId ? { transporterId } : {}), status: { in: ['DRAFT', 'APPROVED', 'PARTIALLY_PAID', 'DISPUTED'] } } }) : Promise.resolve([]),
      canFinancial ? this.db.paymentTransaction.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), paymentDate: { gte: from, lte: to } } }) : Promise.resolve([]),
      canFinancial ? this.db.driverAdvance.findMany({ where: { companyId: actor.companyId, ...bFilter, status: { in: ['REQUESTED', 'APPROVED', 'DISBURSED'] } } }) : Promise.resolve([]),
      canFinancial ? this.db.driverSettlement.findMany({ where: { companyId: actor.companyId, ...bFilter, status: { in: ['DRAFT', 'APPROVED', 'PARTIALLY_SETTLED'] } } }) : Promise.resolve([])
    ]);

    const filteredTrips = routeQ
      ? trips.filter(t => `${t.originCity} ${t.destinationCity}`.toLowerCase().includes(routeQ))
      : trips;

    const enquiryConv = calculateEnquiryConversion(enquiries.map(e => e.status));
    const confirmedBookings = bookings.filter(b => ['CONFIRMED', 'AWAITING_VEHICLE_ALLOCATION'].includes(b.status)).length;
    const unallocatedConsignments = consignments.filter(c => c.tripLegs.reduce((s, l) => s + l.plannedPackages, 0) < c.packageCount).length;
    const activeTrips = filteredTrips.filter(t => !['COMPLETED', 'CANCELLED', 'DRAFT'].includes(t.status)).length;
    const completedTrips = filteredTrips.filter(t => t.status === 'COMPLETED').length;
    const delayedTrips = filteredTrips.filter(t => t.isDelayed && !['COMPLETED', 'CANCELLED'].includes(t.status)).length;

    const onTimeDelivery = calculateOnTimeDelivery(
      deliveries.filter(d => ['COMPLETE', 'PARTIAL'].includes(d.outcome)).map(d => ({
        plannedDeliveryAt: d.consignment.booking.expectedDeliveryDate || d.trip.plannedArrivalAt,
        actualDeliveredAt: d.deliveredAt
      }))
    );
    const pendingPodDocuments = deliveries.filter(d => ['PENDING_UPLOAD', 'SUBMITTED', 'RESUBMITTED', 'REJECTED'].includes(d.podStatus)).length;

    const availableVehicles = vehicles.filter(v => v.status === 'AVAILABLE' && !v.maintenanceBlocked).length;
    const vehiclesUnderMaintenance = vehicles.filter(v => v.status === 'UNDER_MAINTENANCE' || v.maintenanceBlocked).length;
    const maintDowntimeHours = workOrders.reduce((s, wo) => s + Number(wo.downtimeHours || 0), 0);
    const fleetUtilization = calculateFleetUtilization({
      periodStart: from,
      periodEnd: to,
      vehicleIds: vehicles.map(v => v.id),
      trips: filteredTrips.filter(t => t.status !== 'CANCELLED').map(t => ({
        vehicleId: t.vehicleId,
        startAt: t.actualDepartureAt || t.plannedDepartureAt,
        endAt: t.actualArrivalAt || t.completedAt || t.plannedArrivalAt
      })),
      maintenanceDowntimeHours: maintDowntimeHours
    });

    const overdueMaintenanceCount = schedules.filter(s => evaluateScheduleStatus(s, s.vehicle).status === 'OVERDUE').length;
    const isEmptyWorkspace = enquiries.length === 0 && bookings.length === 0 && filteredTrips.length === 0 && invoices.length === 0;

    // Booking & Delivery monthly trend
    const trendMap = new Map<string, { period: string; bookings: number; deliveries: number }>();
    for (const b of bookings) {
      const k = monthKey(b.bookingDate);
      const cur = trendMap.get(k) || { period: k, bookings: 0, deliveries: 0 };
      cur.bookings++;
      trendMap.set(k, cur);
    }
    for (const d of deliveries) {
      const k = monthKey(d.arrivalAt);
      const cur = trendMap.get(k) || { period: k, bookings: 0, deliveries: 0 };
      cur.deliveries++;
      trendMap.set(k, cur);
    }

    // Top routes by volume
    const routeMap = new Map<string, { route: string; trips: number; completed: number; delayed: number }>();
    for (const t of filteredTrips) {
      const key = `${t.originCity} -> ${t.destinationCity}`;
      const cur = routeMap.get(key) || { route: key, trips: 0, completed: 0, delayed: 0 };
      cur.trips++;
      if (t.status === 'COMPLETED') cur.completed++;
      if (t.isDelayed) cur.delayed++;
      routeMap.set(key, cur);
    }

    // Financial KPIs (strictly gated by financial permission!)
    let financialKpis: Record<string, unknown> | null = null;
    let revenueVsDirectCost: Array<{ period: string; invoicedRevenue: number; directCost: number }> = [];
    let receivablesAgingBuckets: Record<string, string> | null = null;

    if (canFinancial) {
      let invoicedPreTaxM = 0n;
      let openReceivablesM = 0n;
      const revCostMap = new Map<string, { revM: bigint; costM: bigint }>();
      const aging = { current: 0n, days1To30: 0n, days31To60: 0n, days61To90: 0n, days90Plus: 0n };
      const nowMs = Date.now();

      for (const inv of invoices) {
        if (['FINALIZED', 'PARTIALLY_PAID', 'PAID'].includes(inv.status)) {
          const taxableM = toMicros(inv.taxableAmount.toString());
          const signedM = inv.invoiceType === 'CREDIT_NOTE' ? -taxableM : (inv.invoiceType === 'PRO_FORMA' ? 0n : taxableM);
          invoicedPreTaxM += signedM;
          const k = monthKey(inv.invoiceDate);
          const cur = revCostMap.get(k) || { revM: 0n, costM: 0n };
          cur.revM += signedM;
          revCostMap.set(k, cur);
        }
        if (['TAX_INVOICE', 'DEBIT_NOTE'].includes(inv.invoiceType) && ['FINALIZED', 'PARTIALLY_PAID'].includes(inv.status)) {
          const balM = toMicros(inv.balanceAmount.toString());
          openReceivablesM += balM;
          const overdueDays = Math.floor((nowMs - inv.dueDate.getTime()) / 86400000);
          if (overdueDays <= 0) aging.current += balM;
          else if (overdueDays <= 30) aging.days1To30 += balM;
          else if (overdueDays <= 60) aging.days31To60 += balM;
          else if (overdueDays <= 90) aging.days61To90 += balM;
          else aging.days90Plus += balM;
        }
      }

      let estimatedExpM = 0n;
      let approvedDirectExpM = 0n;
      let unallocatedExpensesCount = 0;
      for (const e of expenses) {
        const preTaxM = toMicros(e.totalAmount.toString()) - toMicros(e.taxAmount.toString());
        if (e.isEstimate) {
          estimatedExpM += preTaxM;
        } else if (e.status === 'APPROVED') {
          approvedDirectExpM += preTaxM;
          if (!e.tripId) unallocatedExpensesCount++;
          const k = monthKey(e.expenseDate);
          const cur = revCostMap.get(k) || { revM: 0n, costM: 0n };
          cur.costM += preTaxM;
          revCostMap.set(k, cur);
        }
      }

      const approvedHireM = hireAgreements.reduce((s, h) => s + toMicros(h.agreedTotal.toString()), 0n);
      const approvedMaintM = workOrders.filter(wo => wo.expensePosted).reduce((s, wo) => s + (toMicros(wo.actualTotalCost.toString()) - toMicros(wo.taxAmount.toString())), 0n);
      const cashCollectedM = payments.filter(p => p.direction === 'RECEIPT' && p.clearanceStatus !== 'BOUNCED').reduce((s, p) => s + toMicros(p.amount.toString()), 0n);
      const openPayablesM = vendorBills.filter(v => ['APPROVED', 'PARTIALLY_PAID'].includes(v.status)).reduce((s, v) => s + toMicros(v.balanceAmount.toString()), 0n);
      const outstandingDriverAdvM = driverAdvances.filter(a => a.status === 'DISBURSED').reduce((s, a) => s + toMicros(a.disbursedAmount.toString()), 0n);
      const tripContributionM = invoicedPreTaxM - approvedDirectExpM - approvedHireM;
      const contributionMarginPct = invoicedPreTaxM > 0n ? Number(((Number(tripContributionM) / Number(invoicedPreTaxM)) * 100).toFixed(2)) : null;

      financialKpis = {
        invoicedPreTaxRevenue: formatMoney(invoicedPreTaxM),
        cashCollected: formatMoney(cashCollectedM),
        estimatedTripExpenses: formatMoney(estimatedExpM),
        approvedDirectExpenses: formatMoney(approvedDirectExpM),
        approvedHireCosts: formatMoney(approvedHireM),
        approvedMaintenanceCosts: formatMoney(approvedMaintM),
        tripContribution: formatMoney(tripContributionM),
        contributionMarginPct,
        outstandingReceivables: formatMoney(openReceivablesM),
        outstandingPayables: formatMoney(openPayablesM),
        outstandingDriverAdvances: formatMoney(outstandingDriverAdvM),
        pendingFinancialSettlements: driverSettlements.length + filteredTrips.filter(t => t.status === 'COMPLETED' && t.financialSettlementStatus !== 'CLOSED').length,
        unallocatedExpensesCount
      };
      revenueVsDirectCost = [...revCostMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([period, v]) => ({
        period,
        invoicedRevenue: Number(formatMoney(v.revM)),
        directCost: Number(formatMoney(v.costM))
      }));
      receivablesAgingBuckets = {
        current: formatMoney(aging.current),
        days1To30: formatMoney(aging.days1To30),
        days31To60: formatMoney(aging.days31To60),
        days61To90: formatMoney(aging.days61To90),
        days90Plus: formatMoney(aging.days90Plus)
      };
    }

    const fleetStatusMap = new Map<string, number>();
    for (const v of vehicles) {
      const label = v.maintenanceBlocked ? 'UNDER_MAINTENANCE' : v.status;
      fleetStatusMap.set(label, (fleetStatusMap.get(label) || 0) + 1);
    }

    return {
      isEmptyWorkspace,
      roleView: query.view || (canFinancial ? 'OWNER' : 'TRANSPORT'),
      canViewFinancial: canFinancial,
      filtersApplied: { fromDate: from.toISOString(), toDate: to.toISOString(), financialYear: fyLabel, branchId: query.branchId || null, ownershipType: ownershipFilter || null, route: routeQ || null },
      kpis: {
        enquiryConversion: enquiryConv,
        confirmedBookings,
        unallocatedConsignments,
        activeTrips,
        completedTrips,
        delayedTrips,
        onTimeDelivery,
        pendingPodDocuments,
        availableVehicles,
        vehiclesUnderMaintenance,
        fleetUtilization,
        openIncidentsCount,
        expiringDocumentsCount: expiringDocsCount,
        overdueMaintenanceCount,
        financial: financialKpis
      },
      kpiDefinitions: {
        enquiryConversion: 'Converted enquiries / non-cancelled enquiries within date window (based on enquiryDate). Null when eligible enquiries = 0.',
        fleetUtilization: fleetUtilization.methodology,
        onTimeDelivery: onTimeDelivery.methodology,
        invoicedPreTaxRevenue: 'Finalized Tax Invoices + Debit Notes minus Credit Notes (taxableAmount, excluding pass-through GST) by invoiceDate. Distinct from cashCollected.',
        cashCollected: 'Recorded non-bounced Customer Receipts by paymentDate. Distinct from invoiced revenue.',
        tripContribution: 'invoicedPreTaxRevenue - approvedDirectExpenses (pre-tax) - approvedHireCosts. Represents direct trip contribution, NOT overall company net profit (excludes corporate overhead and unallocated fleet maintenance).'
      },
      charts: {
        revenueVsDirectCost,
        bookingDeliveryTrend: [...trendMap.values()].sort((a, b) => a.period.localeCompare(b.period)),
        receivablesAging: receivablesAgingBuckets,
        topRoutes: [...routeMap.values()].sort((a, b) => b.trips - a.trips).slice(0, 8),
        fleetStatusBreakdown: [...fleetStatusMap.entries()].map(([status, count]) => ({ status, count }))
      },
      approvalQueues: {
        pendingQuotations: pendingQuotationsCount,
        pendingMaintenanceApprovals: workOrders.filter(wo => ['REQUESTED', 'INSPECTED'].includes(wo.status)).length,
        pendingPodVerifications: pendingPodDocuments,
        pendingExpenseApprovals: canFinancial ? expenses.filter(e => e.status === 'SUBMITTED').length : null,
        pendingVendorBills: canFinancial ? vendorBills.filter(v => v.status === 'DRAFT').length : null,
        pendingDriverAdvances: canFinancial ? driverAdvances.filter(a => a.status === 'REQUESTED').length : null
      }
    };
  }

  // --- Comprehensive 32-Report Engine ---
  catalog(actor: Actor) {
    requirePermission(actor, 'reports.read');
    const canFin = this.hasFinancialAccess(actor);
    return REPORT_CATALOG.filter(r => !r.financial || canFin);
  }

  async runReport(reportKey: string, actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'reports.read');
    const meta = REPORT_CATALOG.find(r => r.key === reportKey);
    if (!meta) throw new NotFoundException(`Unknown report: ${reportKey}`);
    if (meta.financial && !this.hasFinancialAccess(actor)) {
      throw new ForbiddenException('Financial analytics/reporting permission required for this report');
    }

    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const { from, to } = resolveDateRange(query, company.financialYearStart);
    const bFilter = this.resolveBranchFilter(actor, query.branchId);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(500, Number(query.limit) || 50));

    const result = await this.buildReportData(reportKey, actor, { from, to, bFilter, query });

    // Optional comparison period summary
    let comparison: Record<string, unknown> | null = null;
    if (query.compareFromDate && query.compareToDate) {
      const cFrom = new Date(query.compareFromDate);
      const cTo = new Date(query.compareToDate);
      if (!Number.isNaN(cFrom.getTime()) && !Number.isNaN(cTo.getTime())) {
        const prev = await this.buildReportData(reportKey, actor, { from: cFrom, to: cTo, bFilter, query });
        comparison = { fromDate: cFrom.toISOString(), toDate: cTo.toISOString(), summary: prev.summary, totalRecords: prev.rows.length };
      }
    }

    // Sorting
    const rows = [...result.rows];
    if (query.sortBy && result.columns.some(c => c.key === query.sortBy)) {
      const dir = query.sortDir === 'asc' ? 1 : -1;
      const k = query.sortBy;
      rows.sort((a, b) => {
        const av = a[k] ?? '';
        const bv = b[k] ?? '';
        const an = Number(av);
        const bn = Number(bv);
        if (!Number.isNaN(an) && !Number.isNaN(bn) && av !== '' && bv !== '') return (an - bn) * dir;
        return String(av).localeCompare(String(bv)) * dir;
      });
    }

    const total = rows.length;
    const paginatedRows = rows.slice((page - 1) * limit, page * limit);

    return {
      meta,
      filtersApplied: { fromDate: from.toISOString(), toDate: to.toISOString(), branchId: query.branchId || null },
      columns: result.columns,
      summary: result.summary,
      comparison,
      disclosures: result.disclosures,
      total,
      page,
      limit,
      rows: paginatedRows
    };
  }

  async exportReport(reportKey: string, format: string, actor: Actor, query: Record<string, string>, res: Response) {
    requirePermission(actor, 'reports.export');
    const data = await this.runReport(reportKey, actor, { ...query, page: '1', limit: '500' });
    const headers = data.columns.map(c => c.label);
    const matrix = data.rows.map(r => data.columns.map(c => r[c.key] ?? ''));
    const safeFile = `${reportKey}_${new Date().toISOString().slice(0, 10)}`;

    if (format === 'csv') {
      const csv = buildCsv(headers, matrix);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFile}.csv"`);
      return res.send(csv);
    }
    if (format === 'xlsx') {
      const buf = buildXlsxBuffer(data.meta.title, headers, matrix);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFile}.xlsx"`);
      return res.send(buf);
    }
    if (format === 'pdf') {
      const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const summaryPairs: Array<[string, string]> = Object.entries(data.summary).map(([k, v]) => [k, String(v ?? '-')]);
      const buf = generateReportPdf({
        company,
        title: data.meta.title,
        subtitle: `Period: ${data.filtersApplied.fromDate.slice(0, 10)} to ${data.filtersApplied.toDate.slice(0, 10)} | Records: ${data.total}`,
        summaryPairs,
        headers,
        rows: matrix,
        disclosures: data.disclosures
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${safeFile}.pdf"`);
      return res.send(buf);
    }
    throw new BadRequestException('format must be csv, xlsx, or pdf');
  }

  private async buildReportData(
    key: string,
    actor: Actor,
    ctx: { from: Date; to: Date; bFilter: Record<string, unknown>; query: Record<string, string> }
  ): Promise<{
    columns: Array<{ key: string; label: string }>;
    rows: Array<Record<string, unknown>>;
    summary: Record<string, unknown>;
    disclosures: string[];
  }> {
    const { from, to, bFilter, query } = ctx;
    const customerId = query.customerId ? (checkUuid(query.customerId), query.customerId) : undefined;
    const transporterId = query.transporterId ? (checkUuid(query.transporterId), query.transporterId) : undefined;
    const vehicleId = query.vehicleId ? (checkUuid(query.vehicleId), query.vehicleId) : undefined;

    switch (key) {
      case 'sales_enquiries': {
        const items = await this.db.enquiry.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), enquiryDate: { gte: from, lte: to } }, include: { branch: { select: { name: true } } }, orderBy: { enquiryDate: 'desc' } });
        const conv = calculateEnquiryConversion(items.map(i => i.status));
        return {
          columns: [{ key: 'enquiryNumber', label: 'Enquiry #' }, { key: 'date', label: 'Date' }, { key: 'branch', label: 'Branch' }, { key: 'customer', label: 'Customer' }, { key: 'route', label: 'Route' }, { key: 'source', label: 'Source' }, { key: 'loadType', label: 'Load' }, { key: 'weightKg', label: 'Chargeable Wt (kg)' }, { key: 'status', label: 'Status' }],
          rows: items.map(i => ({ id: i.id, enquiryNumber: i.enquiryNumber, date: i.enquiryDate.toISOString().slice(0, 10), branch: i.branch.name, customer: i.customerName, route: `${i.pickupCity} -> ${i.deliveryCity}`, source: i.source, loadType: i.loadType, weightKg: Number(i.chargeableWeight), status: i.status })),
          summary: { totalEnquiries: conv.totalEnquiries, converted: conv.convertedCount, conversionRatePct: conv.conversionRatePct ?? 'N/A' },
          disclosures: ['Conversion rate excludes CANCELLED enquiries from denominator.']
        };
      }

      case 'quotation_conversion': {
        const items = await this.db.quotation.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), issueDate: { gte: from, lte: to } }, include: { customer: { select: { displayName: true } }, branch: { select: { name: true } } }, orderBy: { issueDate: 'desc' } });
        const converted = items.filter(i => i.status === 'CONVERTED').length;
        const totalM = items.reduce((s, i) => s + toMicros(i.totalAmount.toString()), 0n);
        return {
          columns: [{ key: 'quotationNumber', label: 'Quotation #' }, { key: 'date', label: 'Issue Date' }, { key: 'customer', label: 'Customer' }, { key: 'route', label: 'Route' }, { key: 'version', label: 'Ver' }, { key: 'totalAmount', label: 'Quoted Total' }, { key: 'status', label: 'Status' }],
          rows: items.map(i => ({ id: i.id, quotationNumber: i.quotationNumber, date: i.issueDate.toISOString().slice(0, 10), customer: i.customer.displayName, route: `${i.originCity} -> ${i.destinationCity}`, version: i.versionNumber, totalAmount: formatMoney(toMicros(i.totalAmount.toString())), status: i.status })),
          summary: { totalQuotations: items.length, convertedCount: converted, conversionPct: items.length ? Number(((converted / items.length) * 100).toFixed(2)) : 'N/A', totalQuotedValue: formatMoney(totalM) },
          disclosures: ['Confidential transporter purchase costs are omitted from this sales conversion report.']
        };
      }

      case 'booking_register': {
        const items = await this.db.booking.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), bookingDate: { gte: from, lte: to } }, include: { customer: { select: { displayName: true } }, branch: { select: { name: true } } }, orderBy: { bookingDate: 'desc' } });
        const totalM = items.reduce((s, b) => s + toMicros(b.totalFreight.toString()), 0n);
        return {
          columns: [{ key: 'bookingNumber', label: 'Booking #' }, { key: 'date', label: 'Date' }, { key: 'branch', label: 'Branch' }, { key: 'customer', label: 'Customer' }, { key: 'route', label: 'Route' }, { key: 'loadType', label: 'Load' }, { key: 'totalFreight', label: 'Booked Freight' }, { key: 'readyForDispatch', label: 'Dispatch Ready' }, { key: 'status', label: 'Status' }],
          rows: items.map(b => ({ id: b.id, bookingNumber: b.bookingNumber, date: b.bookingDate.toISOString().slice(0, 10), branch: b.branch.name, customer: b.customer.displayName, route: `${b.pickupCity} -> ${b.deliveryCity}`, loadType: b.loadType, totalFreight: formatMoney(toMicros(b.totalFreight.toString())), readyForDispatch: b.readyForDispatch ? 'YES' : 'NO', status: b.status })),
          summary: { totalBookings: items.length, confirmed: items.filter(b => ['CONFIRMED', 'AWAITING_VEHICLE_ALLOCATION'].includes(b.status)).length, totalBookedFreight: formatMoney(totalM) },
          disclosures: ['Booked freight reflects confirmed/draft order values, distinct from finalized tax invoices.']
        };
      }

      case 'customer_freight': {
        const [bookings, invoices, receipts] = await Promise.all([
          this.db.booking.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), bookingDate: { gte: from, lte: to }, status: { not: 'CANCELLED' } }, include: { customer: { select: { id: true, code: true, displayName: true } } } }),
          this.db.freightInvoice.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), invoiceDate: { gte: from, lte: to }, status: { in: ['FINALIZED', 'PARTIALLY_PAID', 'PAID'] } }, include: { customer: { select: { id: true, code: true, displayName: true } } } }),
          this.db.paymentTransaction.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), direction: 'RECEIPT', clearanceStatus: { not: 'BOUNCED' }, paymentDate: { gte: from, lte: to } }, include: { customer: { select: { id: true, code: true, displayName: true } } } })
        ]);
        const map = new Map<string, { code: string; customer: string; bookings: number; bookedM: bigint; invoicedM: bigint; collectedM: bigint; outstandingM: bigint }>();
        const getOr = (c: { id: string; code: string; displayName: string }) => {
          const cur = map.get(c.id) || { code: c.code, customer: c.displayName, bookings: 0, bookedM: 0n, invoicedM: 0n, collectedM: 0n, outstandingM: 0n };
          map.set(c.id, cur);
          return cur;
        };
        for (const b of bookings) { const cur = getOr(b.customer); cur.bookings++; cur.bookedM += toMicros(b.totalFreight.toString()); }
        for (const i of invoices) {
          const cur = getOr(i.customer);
          const sign = i.invoiceType === 'CREDIT_NOTE' ? -1n : (i.invoiceType === 'PRO_FORMA' ? 0n : 1n);
          cur.invoicedM += sign * toMicros(i.taxableAmount.toString());
          if (['TAX_INVOICE', 'DEBIT_NOTE'].includes(i.invoiceType)) cur.outstandingM += toMicros(i.balanceAmount.toString());
        }
        for (const p of receipts) { if (p.customer) getOr(p.customer).collectedM += toMicros(p.amount.toString()); }
        const list = [...map.values()];
        return {
          columns: [{ key: 'code', label: 'Code' }, { key: 'customer', label: 'Customer' }, { key: 'bookings', label: 'Bookings' }, { key: 'bookedFreight', label: 'Booked Freight' }, { key: 'invoicedPreTax', label: 'Invoiced (Pre-Tax)' }, { key: 'collected', label: 'Cash Collected' }, { key: 'outstanding', label: 'Open Receivable' }],
          rows: list.map(x => ({ code: x.code, customer: x.customer, bookings: x.bookings, bookedFreight: formatMoney(x.bookedM), invoicedPreTax: formatMoney(x.invoicedM), collected: formatMoney(x.collectedM), outstanding: formatMoney(x.outstandingM) })),
          summary: { customersCount: list.length, totalInvoicedPreTax: formatMoney(list.reduce((s, x) => s + x.invoicedM, 0n)), totalCollected: formatMoney(list.reduce((s, x) => s + x.collectedM, 0n)) },
          disclosures: ['Invoiced revenue excludes pass-through GST; cash collected reflects recorded non-bounced receipts.']
        };
      }

      case 'consignment_register': {
        const items = await this.db.consignment.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), createdAt: { gte: from, lte: to } }, include: { booking: { select: { bookingNumber: true } }, customer: { select: { displayName: true } } }, orderBy: { createdAt: 'desc' } });
        return {
          columns: [{ key: 'consignmentNumber', label: 'CN #' }, { key: 'bookingNumber', label: 'Booking #' }, { key: 'customer', label: 'Customer' }, { key: 'route', label: 'Route' }, { key: 'packages', label: 'Pkgs' }, { key: 'weightKg', label: 'Chg Wt (kg)' }, { key: 'paymentMode', label: 'Freight Mode' }, { key: 'status', label: 'Status' }],
          rows: items.map(c => ({ id: c.id, consignmentNumber: c.consignmentNumber, bookingNumber: c.booking.bookingNumber, customer: c.customer.displayName, route: `${c.originCity} -> ${c.destinationCity}`, packages: c.packageCount, weightKg: Number(c.chargeableWeight), paymentMode: c.freightPaymentMode, status: c.status })),
          summary: { totalConsignments: items.length, totalPackages: items.reduce((s, c) => s + c.packageCount, 0) },
          disclosures: []
        };
      }

      case 'lorry_receipt_register': {
        const items = await this.db.lorryReceipt.findMany({ where: { companyId: actor.companyId, ...bFilter, lrDate: { gte: from, lte: to } }, include: { consignment: { select: { consignmentNumber: true, originCity: true, destinationCity: true } } }, orderBy: { lrDate: 'desc' } });
        return {
          columns: [{ key: 'lrNumber', label: 'LR/GR #' }, { key: 'date', label: 'LR Date' }, { key: 'consignment', label: 'CN #' }, { key: 'route', label: 'Route' }, { key: 'vehicleNumber', label: 'Vehicle' }, { key: 'driverName', label: 'Driver' }, { key: 'version', label: 'Ver' }, { key: 'status', label: 'Status' }],
          rows: items.map(l => ({ id: l.id, lrNumber: l.lrNumber, date: l.lrDate.toISOString().slice(0, 10), consignment: l.consignment.consignmentNumber, route: `${l.consignment.originCity} -> ${l.consignment.destinationCity}`, vehicleNumber: l.vehicleNumber || 'Awaiting Allocation', driverName: l.driverName || '-', version: l.versionNumber, status: l.status })),
          summary: { totalLrs: items.length, issued: items.filter(l => l.status === 'ISSUED').length, drafts: items.filter(l => ['DRAFT', 'AWAITING_VEHICLE_ALLOCATION'].includes(l.status)).length },
          disclosures: []
        };
      }

      case 'route_performance': {
        const trips = await this.db.trip.findMany({ where: { companyId: actor.companyId, ...bFilter, plannedDepartureAt: { gte: from, lte: to }, status: { not: 'CANCELLED' } } });
        const map = new Map<string, { route: string; trips: number; completed: number; delayed: number; totalWeight: number; totalKm: number }>();
        for (const t of trips) {
          const r = `${t.originCity} -> ${t.destinationCity}`;
          const cur = map.get(r) || { route: r, trips: 0, completed: 0, delayed: 0, totalWeight: 0, totalKm: 0 };
          cur.trips++;
          if (t.status === 'COMPLETED') cur.completed++;
          if (t.isDelayed) cur.delayed++;
          cur.totalWeight += Number(t.loadedWeightKg || t.plannedWeightKg || 0);
          cur.totalKm += Number(t.estimatedDistanceKm || 0);
          map.set(r, cur);
        }
        const rows = [...map.values()].map(x => ({ ...x, totalWeight: Number(x.totalWeight.toFixed(2)), totalKm: Number(x.totalKm.toFixed(1)), delayRatePct: x.trips ? Number(((x.delayed / x.trips) * 100).toFixed(2)) : 0 }));
        return {
          columns: [{ key: 'route', label: 'Route Corridor' }, { key: 'trips', label: 'Trips' }, { key: 'completed', label: 'Completed' }, { key: 'delayed', label: 'Delayed' }, { key: 'delayRatePct', label: 'Delay %' }, { key: 'totalWeight', label: 'Weight (kg)' }, { key: 'totalKm', label: 'Est. Distance (km)' }],
          rows,
          summary: { distinctRoutes: rows.length, totalTrips: trips.length },
          disclosures: []
        };
      }

      case 'trip_register': {
        const items = await this.db.trip.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(vehicleId ? { vehicleId } : {}), ...(transporterId ? { transporterId } : {}), plannedDepartureAt: { gte: from, lte: to } }, include: { vehicle: { select: { registrationNumber: true, ownershipType: true } }, driver: { select: { name: true } }, branch: { select: { name: true } } }, orderBy: { plannedDepartureAt: 'desc' } });
        return {
          columns: [{ key: 'tripNumber', label: 'Trip #' }, { key: 'branch', label: 'Branch' }, { key: 'tripType', label: 'Type' }, { key: 'route', label: 'Route' }, { key: 'vehicle', label: 'Vehicle' }, { key: 'driver', label: 'Driver' }, { key: 'plannedDep', label: 'Planned Dep' }, { key: 'status', label: 'Status' }, { key: 'financialStatus', label: 'Financial Closure' }],
          rows: items.map(t => ({ id: t.id, tripNumber: t.tripNumber, branch: t.branch.name, tripType: t.tripType, route: `${t.originCity} -> ${t.destinationCity}`, vehicle: t.vehicle?.registrationNumber || 'Unallocated', driver: t.driver?.name || '-', plannedDep: t.plannedDepartureAt.toISOString().slice(0, 10), status: t.status, financialStatus: t.financialSettlementStatus })),
          summary: { totalTrips: items.length, completed: items.filter(t => t.status === 'COMPLETED').length, financiallyClosed: items.filter(t => t.financialSettlementStatus === 'CLOSED').length },
          disclosures: ['Operational trip completion and financial settlement closure are tracked independently.']
        };
      }

      case 'vehicle_allocation': {
        const items = await this.db.tripVehicleAssignment.findMany({ where: { companyId: actor.companyId, assignedAt: { gte: from, lte: to }, trip: bFilter }, include: { trip: { select: { tripNumber: true, originCity: true, destinationCity: true, plannedWeightKg: true, status: true } }, vehicle: { select: { registrationNumber: true, ownershipType: true, loadCapacity: true } } }, orderBy: { assignedAt: 'desc' } });
        return {
          columns: [{ key: 'tripNumber', label: 'Trip #' }, { key: 'vehicle', label: 'Vehicle' }, { key: 'ownership', label: 'Ownership' }, { key: 'route', label: 'Route' }, { key: 'plannedWeightKg', label: 'Load (kg)' }, { key: 'capacityKg', label: 'Capacity (kg)' }, { key: 'active', label: 'Current Assignment' }, { key: 'assignedAt', label: 'Assigned At' }],
          rows: items.map(a => ({ tripNumber: a.trip.tripNumber, vehicle: a.vehicle.registrationNumber, ownership: a.vehicle.ownershipType, route: `${a.trip.originCity} -> ${a.trip.destinationCity}`, plannedWeightKg: Number(a.trip.plannedWeightKg), capacityKg: a.vehicle.loadCapacity ? Number(a.vehicle.loadCapacity) : 'N/A', active: a.isActive ? 'YES' : 'REPLACED', assignedAt: a.assignedAt.toISOString().slice(0, 10) })),
          summary: { totalAllocations: items.length, ownedAllocations: items.filter(a => a.vehicle.ownershipType === 'OWNED').length, hiredAllocations: items.filter(a => a.vehicle.ownershipType !== 'OWNED').length },
          disclosures: []
        };
      }

      case 'driver_performance': {
        const [drivers, trips, incidents] = await Promise.all([
          this.db.driver.findMany({ where: { companyId: actor.companyId, ...(query.branchId ? { branchId: query.branchId } : {}) }, select: { id: true, code: true, name: true, status: true, licenceExpiry: true } }),
          this.db.trip.findMany({ where: { companyId: actor.companyId, ...bFilter, plannedDepartureAt: { gte: from, lte: to }, driverId: { not: null } }, select: { driverId: true, status: true, isDelayed: true } }),
          this.db.operationalIncident.findMany({ where: { companyId: actor.companyId, ...bFilter, incidentAt: { gte: from, lte: to }, driverId: { not: null } }, select: { driverId: true } })
        ]);
        const rows = drivers.map(d => {
          const dt = trips.filter(t => t.driverId === d.id);
          const inc = incidents.filter(i => i.driverId === d.id).length;
          return { code: d.code, name: d.name, status: d.status, tripsAssigned: dt.length, tripsCompleted: dt.filter(t => t.status === 'COMPLETED').length, delayedTrips: dt.filter(t => t.isDelayed).length, incidents: inc, licenceExpiry: d.licenceExpiry ? d.licenceExpiry.toISOString().slice(0, 10) : '-' };
        });
        return {
          columns: [{ key: 'code', label: 'Code' }, { key: 'name', label: 'Driver' }, { key: 'status', label: 'Status' }, { key: 'tripsAssigned', label: 'Trips' }, { key: 'tripsCompleted', label: 'Completed' }, { key: 'delayedTrips', label: 'Delayed' }, { key: 'incidents', label: 'Incidents' }, { key: 'licenceExpiry', label: 'Licence Expiry' }],
          rows,
          summary: { driversEvaluated: rows.length, totalTrips: trips.length },
          disclosures: ['Metrics reflect actual recorded trips and incidents; no arbitrary driver score is fabricated.']
        };
      }

      case 'dispatch_report': {
        const items = await this.db.trip.findMany({ where: { companyId: actor.companyId, ...bFilter, actualDepartureAt: { gte: from, lte: to } }, include: { vehicle: { select: { registrationNumber: true } }, driver: { select: { name: true } }, _count: { select: { challans: true, consignments: true } } }, orderBy: { actualDepartureAt: 'desc' } });
        return {
          columns: [{ key: 'tripNumber', label: 'Trip #' }, { key: 'dispatchedAt', label: 'Dispatched At' }, { key: 'vehicle', label: 'Vehicle' }, { key: 'driver', label: 'Driver' }, { key: 'odometer', label: 'Odometer' }, { key: 'loadedWeightKg', label: 'Loaded (kg)' }, { key: 'sealNumber', label: 'Seal #' }, { key: 'challans', label: 'Docs Issued' }],
          rows: items.map(t => ({ id: t.id, tripNumber: t.tripNumber, dispatchedAt: t.actualDepartureAt ? t.actualDepartureAt.toISOString().slice(0, 16).replace('T', ' ') : '-', vehicle: t.vehicle?.registrationNumber || '-', driver: t.driver?.name || '-', odometer: t.dispatchOdometer ?? '-', loadedWeightKg: Number(t.loadedWeightKg), sealNumber: t.sealNumber || '-', challans: t._count.challans })),
          summary: { dispatchedTrips: items.length, totalLoadedKg: Number(items.reduce((s, t) => s + Number(t.loadedWeightKg), 0).toFixed(2)) },
          disclosures: []
        };
      }

      case 'shipment_tracking': {
        const items = await this.db.trip.findMany({ where: { companyId: actor.companyId, ...bFilter, status: { in: ['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD'] } }, include: { vehicle: { select: { registrationNumber: true } } }, orderBy: { updatedAt: 'desc' } });
        return {
          columns: [{ key: 'tripNumber', label: 'Trip #' }, { key: 'vehicle', label: 'Vehicle' }, { key: 'route', label: 'Route' }, { key: 'status', label: 'Status' }, { key: 'lastLocation', label: 'Last Location' }, { key: 'source', label: 'Source' }, { key: 'delayed', label: 'Delayed' }],
          rows: items.map(t => ({ id: t.id, tripNumber: t.tripNumber, vehicle: t.vehicle?.registrationNumber || '-', route: `${t.originCity} -> ${t.destinationCity}`, status: t.status, lastLocation: t.lastReportedLocation || 'Not Reported', source: t.lastLocationSource || '-', delayed: t.isDelayed ? 'YES' : 'NO' })),
          summary: { activeInTransit: items.length, delayedCount: items.filter(t => t.isDelayed).length },
          disclosures: ['GPS webhook coordinates and manually reported locations are explicitly differentiated by Source.']
        };
      }

      case 'delivery_performance': {
        const items = await this.db.deliveryRecord.findMany({ where: { companyId: actor.companyId, ...bFilter, arrivalAt: { gte: from, lte: to } }, include: { consignment: { select: { consignmentNumber: true, booking: { select: { expectedDeliveryDate: true } } } }, trip: { select: { tripNumber: true, plannedArrivalAt: true } } }, orderBy: { arrivalAt: 'desc' } });
        const otd = calculateOnTimeDelivery(items.filter(d => ['COMPLETE', 'PARTIAL'].includes(d.outcome)).map(d => ({ plannedDeliveryAt: d.consignment.booking.expectedDeliveryDate || d.trip.plannedArrivalAt, actualDeliveredAt: d.deliveredAt })));
        return {
          columns: [{ key: 'deliveryNumber', label: 'Delivery #' }, { key: 'tripNumber', label: 'Trip #' }, { key: 'consignment', label: 'CN #' }, { key: 'outcome', label: 'Outcome' }, { key: 'accepted', label: 'Accepted Pkgs' }, { key: 'damaged', label: 'Damaged' }, { key: 'deliveredAt', label: 'Delivered At' }, { key: 'podStatus', label: 'POD Status' }],
          rows: items.map(d => ({ id: d.id, deliveryNumber: d.deliveryNumber, tripNumber: d.trip.tripNumber, consignment: d.consignment.consignmentNumber, outcome: d.outcome, accepted: d.acceptedPackages, damaged: d.damagedPackages, deliveredAt: d.deliveredAt ? d.deliveredAt.toISOString().slice(0, 16).replace('T', ' ') : 'Missing', podStatus: d.podStatus })),
          summary: { totalAttempts: items.length, evaluatedForOnTime: otd.evaluatedCount, onTimeCount: otd.onTimeCount, onTimePct: otd.onTimePct ?? 'Insufficient Timestamp Data', excludedMissingTimestamps: otd.excludedMissingTimestampCount },
          disclosures: [otd.methodology]
        };
      }

      case 'pending_pod': {
        const items = await this.db.deliveryRecord.findMany({ where: { companyId: actor.companyId, ...bFilter, podStatus: { in: ['PENDING_UPLOAD', 'SUBMITTED', 'RESUBMITTED', 'REJECTED'] } }, include: { consignment: { select: { consignmentNumber: true, customer: { select: { displayName: true } } } }, trip: { select: { tripNumber: true } } }, orderBy: { arrivalAt: 'asc' } });
        return {
          columns: [{ key: 'deliveryNumber', label: 'Delivery #' }, { key: 'tripNumber', label: 'Trip #' }, { key: 'consignment', label: 'CN #' }, { key: 'customer', label: 'Customer' }, { key: 'arrivalDate', label: 'Arrival Date' }, { key: 'outcome', label: 'Outcome' }, { key: 'podStatus', label: 'POD Status' }],
          rows: items.map(d => ({ id: d.id, deliveryNumber: d.deliveryNumber, tripNumber: d.trip.tripNumber, consignment: d.consignment.consignmentNumber, customer: d.consignment.customer.displayName, arrivalDate: d.arrivalAt.toISOString().slice(0, 10), outcome: d.outcome, podStatus: d.podStatus })),
          summary: { pendingPodCount: items.length, awaitingUpload: items.filter(d => d.podStatus === 'PENDING_UPLOAD').length, awaitingVerification: items.filter(d => ['SUBMITTED', 'RESUBMITTED'].includes(d.podStatus)).length },
          disclosures: []
        };
      }

      case 'incident_return': {
        const [incidents, returns] = await Promise.all([
          this.db.operationalIncident.findMany({ where: { companyId: actor.companyId, ...bFilter, incidentAt: { gte: from, lte: to } }, include: { trip: { select: { tripNumber: true } } }, orderBy: { incidentAt: 'desc' } }),
          this.db.returnMovement.findMany({ where: { companyId: actor.companyId, ...bFilter, createdAt: { gte: from, lte: to } }, include: { originalConsignment: { select: { consignmentNumber: true } } }, orderBy: { createdAt: 'desc' } })
        ]);
        const rows = [
          ...incidents.map(i => ({ kind: 'INCIDENT', refNumber: i.incidentNumber, date: i.incidentAt.toISOString().slice(0, 10), category: i.category, reference: i.trip?.tripNumber || '-', location: i.location, status: i.status })),
          ...returns.map(r => ({ kind: 'RETURN', refNumber: r.returnNumber, date: r.createdAt.toISOString().slice(0, 10), category: r.returnType, reference: r.originalConsignment.consignmentNumber, location: r.destinationCity, status: r.status }))
        ];
        return {
          columns: [{ key: 'kind', label: 'Record Type' }, { key: 'refNumber', label: 'Ref #' }, { key: 'date', label: 'Date' }, { key: 'category', label: 'Category / Return Type' }, { key: 'reference', label: 'Linked Trip / CN' }, { key: 'location', label: 'Location' }, { key: 'status', label: 'Status' }],
          rows,
          summary: { totalIncidents: incidents.length, totalReturns: returns.length, openIncidents: incidents.filter(i => !['RESOLVED', 'CLOSED'].includes(i.status)).length },
          disclosures: []
        };
      }

      case 'trip_expenses': {
        const items = await this.db.tripExpense.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(vehicleId ? { vehicleId } : {}), expenseDate: { gte: from, lte: to } }, include: { trip: { select: { tripNumber: true } }, vehicle: { select: { registrationNumber: true } } }, orderBy: { expenseDate: 'desc' } });
        const approvedM = items.filter(e => !e.isEstimate && e.status === 'APPROVED').reduce((s, e) => s + toMicros(e.totalAmount.toString()), 0n);
        const estimatedM = items.filter(e => e.isEstimate).reduce((s, e) => s + toMicros(e.totalAmount.toString()), 0n);
        return {
          columns: [{ key: 'expenseNumber', label: 'Expense #' }, { key: 'date', label: 'Date' }, { key: 'tripNumber', label: 'Trip #' }, { key: 'vehicle', label: 'Vehicle' }, { key: 'category', label: 'Category' }, { key: 'type', label: 'Basis' }, { key: 'paidBy', label: 'Paid By' }, { key: 'totalAmount', label: 'Amount' }, { key: 'status', label: 'Status' }],
          rows: items.map(e => ({ id: e.id, expenseNumber: e.expenseNumber, date: e.expenseDate.toISOString().slice(0, 10), tripNumber: e.trip.tripNumber, vehicle: e.vehicle?.registrationNumber || '-', category: e.category, type: e.isEstimate ? 'ESTIMATE' : 'ACTUAL', paidBy: e.paidBy, totalAmount: formatMoney(toMicros(e.totalAmount.toString())), status: e.status })),
          summary: { totalEntries: items.length, approvedActualTotal: formatMoney(approvedM), estimatedTotal: formatMoney(estimatedM) },
          disclosures: ['Approved actual expenses and pre-departure estimates are totaled separately.']
        };
      }

      case 'fuel_efficiency': {
        const fills = await this.db.tripExpense.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(vehicleId ? { vehicleId } : {}), isFuel: true, isEstimate: false, status: 'APPROVED', expenseDate: { gte: from, lte: to } }, include: { vehicle: { select: { id: true, registrationNumber: true } } }, orderBy: { expenseDate: 'asc' } });
        const byVeh = new Map<string, { reg: string; readings: Array<{ odometer: number; litres: number }>; costM: bigint }>();
        for (const f of fills) {
          if (!f.vehicle) continue;
          const cur = byVeh.get(f.vehicle.id) || { reg: f.vehicle.registrationNumber, readings: [], costM: 0n };
          cur.readings.push({ odometer: f.odometerReading || 0, litres: Number(f.quantity || 0) });
          cur.costM += toMicros(f.totalAmount.toString());
          byVeh.set(f.vehicle.id, cur);
        }
        const rows = [...byVeh.values()].map(v => {
          const eff = calculateFuelEfficiency(v.readings);
          return { vehicle: v.reg, fillsCount: v.readings.length, totalLitres: Number(eff.totalLitres.toFixed(2)), distanceKm: eff.distanceKm ?? 'Insufficient Odometer Data', kmPerLitre: eff.kmPerLitre ?? 'N/A', totalFuelCost: formatMoney(v.costM), note: eff.note };
        });
        return {
          columns: [{ key: 'vehicle', label: 'Vehicle' }, { key: 'fillsCount', label: 'Approved Fills' }, { key: 'totalLitres', label: 'Total Litres' }, { key: 'distanceKm', label: 'Measured Distance (km)' }, { key: 'kmPerLitre', label: 'Efficiency (km/L)' }, { key: 'totalFuelCost', label: 'Fuel Spend' }],
          rows,
          summary: { vehiclesEvaluated: rows.length, totalFuelSpend: formatMoney([...byVeh.values()].reduce((s, v) => s + v.costM, 0n)) },
          disclosures: ['Fuel efficiency (km/L) is computed ONLY when >= 2 verified odometer readings with positive interval exist.']
        };
      }

      case 'vehicle_maintenance': {
        const items = await this.db.maintenanceWorkOrder.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(vehicleId ? { vehicleId } : {}), reportedAt: { gte: from, lte: to } }, include: { vehicle: { select: { registrationNumber: true } }, workshop: { select: { name: true } } }, orderBy: { reportedAt: 'desc' } });
        const totalCostM = items.filter(w => w.status !== 'CANCELLED').reduce((s, w) => s + toMicros(w.actualTotalCost.toString()), 0n);
        const downtimeH = items.reduce((s, w) => s + Number(w.downtimeHours || 0), 0);
        return {
          columns: [{ key: 'workOrderNumber', label: 'WO #' }, { key: 'vehicle', label: 'Vehicle' }, { key: 'type', label: 'Type' }, { key: 'workshop', label: 'Workshop' }, { key: 'estimatedCost', label: 'Estimated' }, { key: 'actualTotalCost', label: 'Actual Cost' }, { key: 'downtimeHours', label: 'Downtime (hrs)' }, { key: 'status', label: 'Status' }, { key: 'expensePosted', label: 'Posted' }],
          rows: items.map(w => ({ id: w.id, workOrderNumber: w.workOrderNumber, vehicle: w.vehicle.registrationNumber, type: w.maintenanceType, workshop: w.workshop?.name || 'Internal', estimatedCost: formatMoney(toMicros(w.estimatedCost.toString())), actualTotalCost: formatMoney(toMicros(w.actualTotalCost.toString())), downtimeHours: w.downtimeHours ? Number(w.downtimeHours) : 0, status: w.status, expensePosted: w.expensePosted ? 'YES' : 'NO' })),
          summary: { totalWorkOrders: items.length, totalActualCost: formatMoney(totalCostM), totalDowntimeHours: Number(downtimeH.toFixed(2)) },
          disclosures: []
        };
      }

      case 'fleet_compliance': {
        const vehicles = await this.db.vehicle.findMany({ where: { companyId: actor.companyId, active: true, ...(query.branchId ? { branchId: query.branchId } : {}) }, include: { documents: true } });
        const rows: Array<Record<string, unknown>> = [];
        for (const v of vehicles) {
          const ev = await evaluateEntityCompliance(this.db, actor.companyId, 'VEHICLE', v);
          rows.push({ entityType: 'VEHICLE', entity: v.registrationNumber, ownership: v.ownershipType, compliant: ev.compliant && !v.maintenanceBlocked ? 'COMPLIANT' : 'BLOCKED', blockingIssues: [...(v.maintenanceBlocked ? ['Maintenance Block'] : []), ...ev.blockingReasons].join('; ') || 'None', warnings: ev.warnings.join('; ') || 'None' });
        }
        return {
          columns: [{ key: 'entityType', label: 'Scope' }, { key: 'entity', label: 'Vehicle' }, { key: 'ownership', label: 'Ownership' }, { key: 'compliant', label: 'Compliance Status' }, { key: 'blockingIssues', label: 'Blocking Issues' }, { key: 'warnings', label: 'Warnings' }],
          rows,
          summary: { vehiclesChecked: rows.length, blockedVehicles: rows.filter(r => r.compliant === 'BLOCKED').length },
          disclosures: ['Compliance status reflects internal/configured company rules and uploaded copies; does not claim live government portal verification.']
        };
      }

      case 'customer_invoices': {
        const items = await this.db.freightInvoice.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), invoiceDate: { gte: from, lte: to } }, include: { customer: { select: { displayName: true } } }, orderBy: { invoiceDate: 'desc' } });
        const taxableM = items.filter(i => i.status !== 'CANCELLED' && i.invoiceType !== 'PRO_FORMA').reduce((s, i) => s + (i.invoiceType === 'CREDIT_NOTE' ? -1n : 1n) * toMicros(i.taxableAmount.toString()), 0n);
        const taxM = items.filter(i => i.status !== 'CANCELLED' && i.invoiceType !== 'PRO_FORMA').reduce((s, i) => s + (i.invoiceType === 'CREDIT_NOTE' ? -1n : 1n) * toMicros(i.taxAmount.toString()), 0n);
        return {
          columns: [{ key: 'invoiceNumber', label: 'Invoice #' }, { key: 'type', label: 'Type' }, { key: 'date', label: 'Date' }, { key: 'customer', label: 'Customer' }, { key: 'taxTreatment', label: 'Tax Treatment' }, { key: 'taxableAmount', label: 'Taxable' }, { key: 'taxAmount', label: 'Tax' }, { key: 'totalAmount', label: 'Total' }, { key: 'balanceAmount', label: 'Balance' }, { key: 'status', label: 'Status' }],
          rows: items.map(i => ({ id: i.id, invoiceNumber: i.invoiceNumber, type: i.invoiceType, date: i.invoiceDate.toISOString().slice(0, 10), customer: i.customer.displayName, taxTreatment: i.taxTreatment, taxableAmount: formatMoney(toMicros(i.taxableAmount.toString())), taxAmount: formatMoney(toMicros(i.taxAmount.toString())), totalAmount: formatMoney(toMicros(i.totalAmount.toString())), balanceAmount: formatMoney(toMicros(i.balanceAmount.toString())), status: i.status })),
          summary: { count: items.length, netTaxable: formatMoney(taxableM), netTax: formatMoney(taxM) },
          disclosures: ['Net taxable excludes cancelled and non-fiscal pro forma documents.']
        };
      }

      case 'vendor_bills': {
        const items = await this.db.vendorBill.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(transporterId ? { transporterId } : {}), billDate: { gte: from, lte: to } }, include: { transporter: { select: { legalName: true } } }, orderBy: { billDate: 'desc' } });
        const netM = items.filter(b => b.status !== 'CANCELLED').reduce((s, b) => s + toMicros(b.netPayable.toString()), 0n);
        const tdsM = items.filter(b => b.status !== 'CANCELLED').reduce((s, b) => s + toMicros(b.tdsAmount.toString()), 0n);
        return {
          columns: [{ key: 'billNumber', label: 'Bill #' }, { key: 'vendorInvoiceNumber', label: 'Vendor Inv #' }, { key: 'transporter', label: 'Transporter' }, { key: 'billDate', label: 'Bill Date' }, { key: 'subtotal', label: 'Subtotal' }, { key: 'tds', label: 'TDS' }, { key: 'netPayable', label: 'Net Payable' }, { key: 'balance', label: 'Balance' }, { key: 'status', label: 'Status' }],
          rows: items.map(b => ({ id: b.id, billNumber: b.billNumber, vendorInvoiceNumber: b.vendorInvoiceNumber, transporter: b.transporter.legalName, billDate: b.billDate.toISOString().slice(0, 10), subtotal: formatMoney(toMicros(b.subtotalAmount.toString())), tds: formatMoney(toMicros(b.tdsAmount.toString())), netPayable: formatMoney(toMicros(b.netPayable.toString())), balance: formatMoney(toMicros(b.balanceAmount.toString())), status: b.status })),
          summary: { count: items.length, totalNetPayable: formatMoney(netM), totalTdsWithheld: formatMoney(tdsM) },
          disclosures: []
        };
      }

      case 'receivables_aging': {
        const items = await this.db.freightInvoice.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(customerId ? { customerId } : {}), invoiceType: { in: ['TAX_INVOICE', 'DEBIT_NOTE'] }, status: { in: ['FINALIZED', 'PARTIALLY_PAID'] } }, include: { customer: { select: { displayName: true } } }, orderBy: { dueDate: 'asc' } });
        const now = Date.now();
        const rows = items.map(i => {
          const days = Math.floor((now - i.dueDate.getTime()) / 86400000);
          const bucket = days <= 0 ? 'Current' : days <= 30 ? '1-30 Days' : days <= 60 ? '31-60 Days' : days <= 90 ? '61-90 Days' : '90+ Days';
          return { invoiceNumber: i.invoiceNumber, customer: i.customer.displayName, dueDate: i.dueDate.toISOString().slice(0, 10), overdueDays: Math.max(0, days), bucket, balanceAmount: formatMoney(toMicros(i.balanceAmount.toString())) };
        });
        const totalM = items.reduce((s, i) => s + toMicros(i.balanceAmount.toString()), 0n);
        return {
          columns: [{ key: 'invoiceNumber', label: 'Invoice #' }, { key: 'customer', label: 'Customer' }, { key: 'dueDate', label: 'Due Date' }, { key: 'overdueDays', label: 'Overdue Days' }, { key: 'bucket', label: 'Aging Bucket' }, { key: 'balanceAmount', label: 'Balance Due' }],
          rows,
          summary: { openInvoices: rows.length, totalReceivables: formatMoney(totalM) },
          disclosures: ['Reconciles directly with finalized open FreightInvoice balances.']
        };
      }

      case 'payables_aging': {
        const items = await this.db.vendorBill.findMany({ where: { companyId: actor.companyId, ...bFilter, ...(transporterId ? { transporterId } : {}), status: { in: ['APPROVED', 'PARTIALLY_PAID'] } }, include: { transporter: { select: { legalName: true } } }, orderBy: { dueDate: 'asc' } });
        const now = Date.now();
        const rows = items.map(b => {
          const days = Math.floor((now - b.dueDate.getTime()) / 86400000);
          const bucket = days <= 0 ? 'Current' : days <= 30 ? '1-30 Days' : days <= 60 ? '31-60 Days' : days <= 90 ? '61-90 Days' : '90+ Days';
          return { billNumber: b.billNumber, transporter: b.transporter.legalName, dueDate: b.dueDate.toISOString().slice(0, 10), overdueDays: Math.max(0, days), bucket, balanceAmount: formatMoney(toMicros(b.balanceAmount.toString())) };
        });
        const totalM = items.reduce((s, b) => s + toMicros(b.balanceAmount.toString()), 0n);
        return {
          columns: [{ key: 'billNumber', label: 'Bill #' }, { key: 'transporter', label: 'Transporter' }, { key: 'dueDate', label: 'Due Date' }, { key: 'overdueDays', label: 'Overdue Days' }, { key: 'bucket', label: 'Aging Bucket' }, { key: 'balanceAmount', label: 'Balance Payable' }],
          rows,
          summary: { openBills: rows.length, totalPayables: formatMoney(totalM) },
          disclosures: []
        };
      }

      case 'driver_advances': {
        const items = await this.db.driverAdvance.findMany({ where: { companyId: actor.companyId, ...bFilter, createdAt: { gte: from, lte: to } }, include: { driver: { select: { name: true } }, trip: { select: { tripNumber: true } } }, orderBy: { createdAt: 'desc' } });
        const disbursedM = items.filter(a => a.status === 'DISBURSED').reduce((s, a) => s + toMicros(a.disbursedAmount.toString()), 0n);
        return {
          columns: [{ key: 'advanceNumber', label: 'Advance #' }, { key: 'tripNumber', label: 'Trip #' }, { key: 'driver', label: 'Driver' }, { key: 'requested', label: 'Requested' }, { key: 'disbursed', label: 'Disbursed' }, { key: 'paymentMethod', label: 'Method' }, { key: 'status', label: 'Status' }],
          rows: items.map(a => ({ id: a.id, advanceNumber: a.advanceNumber, tripNumber: a.trip.tripNumber, driver: a.driver.name, requested: formatMoney(toMicros(a.requestedAmount.toString())), disbursed: formatMoney(toMicros(a.disbursedAmount.toString())), paymentMethod: a.paymentMethod, status: a.status })),
          summary: { count: items.length, totalDisbursed: formatMoney(disbursedM) },
          disclosures: ['Disbursed advances are tracked as Driver Advances Receivable (Account 1300), not trip expenses.']
        };
      }

      case 'driver_settlements': {
        const items = await this.db.driverSettlement.findMany({ where: { companyId: actor.companyId, ...bFilter, createdAt: { gte: from, lte: to } }, include: { driver: { select: { name: true } }, trip: { select: { tripNumber: true } } }, orderBy: { createdAt: 'desc' } });
        const outM = items.reduce((s, x) => s + toMicros(x.outstandingBalance.toString()), 0n);
        return {
          columns: [{ key: 'settlementNumber', label: 'Settlement #' }, { key: 'tripNumber', label: 'Trip #' }, { key: 'driver', label: 'Driver' }, { key: 'advances', label: 'Advances' }, { key: 'expenses', label: 'Approved Driver Exp' }, { key: 'netBalance', label: 'Net (+Rec / -Reimb)' }, { key: 'outstanding', label: 'Outstanding' }, { key: 'status', label: 'Status' }],
          rows: items.map(x => ({ id: x.id, settlementNumber: x.settlementNumber, tripNumber: x.trip.tripNumber, driver: x.driver.name, advances: formatMoney(toMicros(x.totalAdvancesDisbursed.toString())), expenses: formatMoney(toMicros(x.totalApprovedExpenses.toString())), netBalance: formatMoney(toMicros(x.netBalance.toString())), outstanding: formatMoney(toMicros(x.outstandingBalance.toString())), status: x.status })),
          summary: { count: items.length, settledCount: items.filter(x => x.status === 'SETTLED').length, netOutstanding: formatMoney(outM) },
          disclosures: []
        };
      }

      case 'cash_bank_register': {
        const items = await this.db.paymentTransaction.findMany({ where: { companyId: actor.companyId, ...bFilter, paymentDate: { gte: from, lte: to } }, include: { cashBankAccount: { select: { code: true, name: true } }, customer: { select: { displayName: true } }, transporter: { select: { legalName: true } }, driver: { select: { name: true } } }, orderBy: { paymentDate: 'desc' } });
        const inM = items.filter(p => p.direction === 'RECEIPT').reduce((s, p) => s + toMicros(p.amount.toString()), 0n);
        const outM = items.filter(p => p.direction !== 'RECEIPT').reduce((s, p) => s + toMicros(p.amount.toString()), 0n);
        return {
          columns: [{ key: 'voucherNumber', label: 'Voucher #' }, { key: 'date', label: 'Date' }, { key: 'direction', label: 'Type' }, { key: 'party', label: 'Party' }, { key: 'account', label: 'Account' }, { key: 'method', label: 'Method' }, { key: 'amount', label: 'Amount' }, { key: 'unapplied', label: 'Unapplied' }, { key: 'clearance', label: 'Clearance' }],
          rows: items.map(p => ({ id: p.id, voucherNumber: p.voucherNumber, date: p.paymentDate.toISOString().slice(0, 10), direction: p.direction, party: p.customer?.displayName || p.transporter?.legalName || p.driver?.name || '-', account: `${p.cashBankAccount.code} ${p.cashBankAccount.name}`, method: p.paymentMethod, amount: formatMoney(toMicros(p.amount.toString())), unapplied: formatMoney(toMicros(p.unappliedAmount.toString())), clearance: p.clearanceStatus })),
          summary: { totalTransactions: items.length, totalReceipts: formatMoney(inM), totalOutflows: formatMoney(outM) },
          disclosures: []
        };
      }

      case 'trial_balance': {
        const accounts = await this.db.ledgerAccount.findMany({ where: { companyId: actor.companyId }, orderBy: { code: 'asc' } });
        const lines = await this.db.journalLine.findMany({ where: { journalEntry: { companyId: actor.companyId, entryDate: { gte: from, lte: to } }, ...(query.branchId ? { branchId: query.branchId } : {}) } });
        const byAcc = new Map<string, { dM: bigint; cM: bigint }>();
        for (const l of lines) {
          const cur = byAcc.get(l.ledgerAccountId) || { dM: 0n, cM: 0n };
          cur.dM += toMicros(l.debit.toString());
          cur.cM += toMicros(l.credit.toString());
          byAcc.set(l.ledgerAccountId, cur);
        }
        let totD = 0n;
        let totC = 0n;
        const rows = accounts.map(a => {
          const t = byAcc.get(a.id) || { dM: 0n, cM: 0n };
          totD += t.dM;
          totC += t.cM;
          return { code: a.code, name: a.name, accountType: a.accountType, externalMappingCode: a.externalMappingCode || '-', totalDebit: formatMoney(t.dM), totalCredit: formatMoney(t.cM), netBalance: formatMoney(t.dM - t.cM) };
        });
        return {
          columns: [{ key: 'code', label: 'Code' }, { key: 'name', label: 'Ledger Account' }, { key: 'accountType', label: 'Type' }, { key: 'externalMappingCode', label: 'Tally Map' }, { key: 'totalDebit', label: 'Debit' }, { key: 'totalCredit', label: 'Credit' }, { key: 'netBalance', label: 'Net (Dr-Cr)' }],
          rows,
          summary: { totalDebit: formatMoney(totD), totalCredit: formatMoney(totC), isBalanced: totD === totC ? 'BALANCED' : 'UNBALANCED' },
          disclosures: ['Reconciles directly to posted JournalLine records within selected period.']
        };
      }

      case 'trip_profitability': {
        const trips = await this.db.trip.findMany({
          where: { companyId: actor.companyId, ...bFilter, plannedDepartureAt: { gte: from, lte: to }, status: { not: 'CANCELLED' } },
          include: {
            expenses: { where: { isEstimate: false, status: 'APPROVED' } },
            hireAgreement: true,
            invoiceLines: { include: { invoice: { select: { status: true, invoiceType: true } } } }
          },
          orderBy: { plannedDepartureAt: 'desc' }
        });
        let totRevM = 0n;
        let totExpM = 0n;
        let totHireM = 0n;
        const rows = trips.map(t => {
          const revM = t.invoiceLines.filter(l => ['FINALIZED', 'PARTIALLY_PAID', 'PAID'].includes(l.invoice.status) && l.invoice.invoiceType !== 'PRO_FORMA').reduce((s, l) => s + (l.invoice.invoiceType === 'CREDIT_NOTE' ? -1n : 1n) * toMicros(l.lineTotal.toString()), 0n);
          const expM = t.expenses.reduce((s, e) => s + (toMicros(e.totalAmount.toString()) - toMicros(e.taxAmount.toString())), 0n);
          const hireM = t.hireAgreement && t.hireAgreement.status === 'APPROVED' ? toMicros(t.hireAgreement.agreedTotal.toString()) : 0n;
          const contribM = revM - expM - hireM;
          totRevM += revM;
          totExpM += expM;
          totHireM += hireM;
          return {
            tripNumber: t.tripNumber,
            route: `${t.originCity} -> ${t.destinationCity}`,
            tripType: t.tripType,
            status: t.status,
            financialClosure: t.financialSettlementStatus,
            invoicedPreTax: formatMoney(revM),
            approvedDirectExp: formatMoney(expM),
            approvedHire: formatMoney(hireM),
            tripContribution: formatMoney(contribM),
            marginPct: revM > 0n ? `${((Number(contribM) / Number(revM)) * 100).toFixed(2)}%` : 'N/A'
          };
        });
        return {
          columns: [{ key: 'tripNumber', label: 'Trip #' }, { key: 'route', label: 'Route' }, { key: 'tripType', label: 'Type' }, { key: 'financialClosure', label: 'Financial Status' }, { key: 'invoicedPreTax', label: 'Invoiced Pre-Tax' }, { key: 'approvedDirectExp', label: 'Direct Exp' }, { key: 'approvedHire', label: 'Vehicle Hire' }, { key: 'tripContribution', label: 'Trip Contribution' }, { key: 'marginPct', label: 'Margin %' }],
          rows,
          summary: { tripsCount: rows.length, totalInvoicedPreTax: formatMoney(totRevM), totalDirectExp: formatMoney(totExpM), totalHire: formatMoney(totHireM), totalTripContribution: formatMoney(totRevM - totExpM - totHireM) },
          disclosures: ['Excludes pass-through tax and corporate overhead. Open/unclosed trips may have incomplete revenue or pending expense approvals.']
        };
      }

      case 'customer_contribution': {
        const trips = await this.db.trip.findMany({
          where: { companyId: actor.companyId, ...bFilter, plannedDepartureAt: { gte: from, lte: to }, status: { not: 'CANCELLED' } },
          include: {
            consignments: { where: { status: { notIn: ['CANCELLED', 'TRANSFERRED'] } }, include: { consignment: { include: { customer: { select: { id: true, code: true, displayName: true } } } } } },
            expenses: { where: { isEstimate: false, status: 'APPROVED' } },
            hireAgreement: true,
            invoiceLines: { include: { invoice: { select: { status: true, invoiceType: true, customerId: true } } } }
          }
        });
        const custMap = new Map<string, { code: string; customer: string; revM: bigint; allocatedCostM: bigint; consignmentsCount: number }>();
        let unallocatedCostM = 0n;
        let incompleteTrips = 0;

        for (const t of trips) {
          if (t.financialSettlementStatus !== 'CLOSED') incompleteTrips++;
          const tripCostM = t.expenses.reduce((s, e) => s + (toMicros(e.totalAmount.toString()) - toMicros(e.taxAmount.toString())), 0n)
            + (t.hireAgreement && t.hireAgreement.status === 'APPROVED' ? toMicros(t.hireAgreement.agreedTotal.toString()) : 0n);

          if (t.consignments.length === 0) {
            unallocatedCostM += tripCostM;
            continue;
          }
          // Reuse Phase 4 penny-exact PTL cost allocation!
          const ptlShares = allocatePtlCosts(
            formatMoney(tripCostM),
            (t.ptlAllocationMethod as 'WEIGHT' | 'PACKAGES' | 'REVENUE') || 'WEIGHT',
            t.consignments.map(l => ({
              id: l.id,
              consignmentNumber: l.consignment.consignmentNumber,
              weightKg: Number(l.loadedWeightKg ?? l.plannedWeightKg ?? 0),
              packages: l.loadedPackages ?? l.plannedPackages,
              revenue: Number(l.consignment.freightAmount || 0)
            }))
          );
          for (const leg of t.consignments) {
            const c = leg.consignment.customer;
            const cur = custMap.get(c.id) || { code: c.code, customer: c.displayName, revM: 0n, allocatedCostM: 0n, consignmentsCount: 0 };
            const share = ptlShares.find(s => s.tripConsignmentId === leg.id);
            if (share) cur.allocatedCostM += toMicros(share.allocatedCost);
            cur.consignmentsCount++;
            custMap.set(c.id, cur);
          }
          for (const il of t.invoiceLines) {
            if (!['FINALIZED', 'PARTIALLY_PAID', 'PAID'].includes(il.invoice.status) || il.invoice.invoiceType === 'PRO_FORMA') continue;
            const cur = custMap.get(il.invoice.customerId);
            if (cur) {
              const sign = il.invoice.invoiceType === 'CREDIT_NOTE' ? -1n : 1n;
              cur.revM += sign * toMicros(il.lineTotal.toString());
            }
          }
        }
        const rows = [...custMap.values()].map(c => ({
          code: c.code,
          customer: c.customer,
          consignmentsCount: c.consignmentsCount,
          invoicedPreTax: formatMoney(c.revM),
          allocatedDirectCost: formatMoney(c.allocatedCostM),
          contribution: formatMoney(c.revM - c.allocatedCostM),
          marginPct: c.revM > 0n ? `${((Number(c.revM - c.allocatedCostM) / Number(c.revM)) * 100).toFixed(2)}%` : 'N/A'
        }));
        return {
          columns: [{ key: 'code', label: 'Code' }, { key: 'customer', label: 'Customer' }, { key: 'consignmentsCount', label: 'Shipments' }, { key: 'invoicedPreTax', label: 'Invoiced Pre-Tax' }, { key: 'allocatedDirectCost', label: 'Allocated Trip Cost' }, { key: 'contribution', label: 'Customer Contribution' }, { key: 'marginPct', label: 'Margin %' }],
          rows,
          summary: { customersCount: rows.length, unallocatedTripCosts: formatMoney(unallocatedCostM), incompleteFinancialTrips: incompleteTrips },
          disclosures: [
            'Consolidated PTL trip costs are allocated using Phase 4 exact penny-rounded allocatePtlCosts (trip.ptlAllocationMethod).',
            `Unallocated trip costs (INR ${formatMoney(unallocatedCostM)}) and ${incompleteTrips} financially unclosed trip(s) are disclosed; contribution is NOT full net customer profitability.`
          ]
        };
      }

      case 'route_contribution': {
        const trips = await this.db.trip.findMany({
          where: { companyId: actor.companyId, ...bFilter, plannedDepartureAt: { gte: from, lte: to }, status: { not: 'CANCELLED' } },
          include: {
            expenses: { where: { isEstimate: false, status: 'APPROVED' } },
            hireAgreement: true,
            invoiceLines: { include: { invoice: { select: { status: true, invoiceType: true } } } }
          }
        });
        const map = new Map<string, { route: string; trips: number; revM: bigint; costM: bigint }>();
        for (const t of trips) {
          const r = `${t.originCity} -> ${t.destinationCity}`;
          const cur = map.get(r) || { route: r, trips: 0, revM: 0n, costM: 0n };
          cur.trips++;
          cur.revM += t.invoiceLines.filter(l => ['FINALIZED', 'PARTIALLY_PAID', 'PAID'].includes(l.invoice.status) && l.invoice.invoiceType !== 'PRO_FORMA').reduce((s, l) => s + (l.invoice.invoiceType === 'CREDIT_NOTE' ? -1n : 1n) * toMicros(l.lineTotal.toString()), 0n);
          cur.costM += t.expenses.reduce((s, e) => s + (toMicros(e.totalAmount.toString()) - toMicros(e.taxAmount.toString())), 0n)
            + (t.hireAgreement && t.hireAgreement.status === 'APPROVED' ? toMicros(t.hireAgreement.agreedTotal.toString()) : 0n);
          map.set(r, cur);
        }
        const rows = [...map.values()].map(x => ({ route: x.route, trips: x.trips, invoicedPreTax: formatMoney(x.revM), directAndHireCost: formatMoney(x.costM), contribution: formatMoney(x.revM - x.costM) }));
        return {
          columns: [{ key: 'route', label: 'Route Corridor' }, { key: 'trips', label: 'Trips' }, { key: 'invoicedPreTax', label: 'Invoiced Pre-Tax' }, { key: 'directAndHireCost', label: 'Direct + Hire Cost' }, { key: 'contribution', label: 'Route Contribution' }],
          rows,
          summary: { routesCount: rows.length, totalContribution: formatMoney([...map.values()].reduce((s, x) => s + (x.revM - x.costM), 0n)) },
          disclosures: ['Excludes corporate overheads and unallocated workshop maintenance not tied to a route.']
        };
      }

      case 'vehicle_operating_cost': {
        const [vehicles, expenses, workOrders, hires] = await Promise.all([
          this.db.vehicle.findMany({ where: { companyId: actor.companyId, ...(vehicleId ? { id: vehicleId } : {}), ...(query.branchId ? { branchId: query.branchId } : {}) }, select: { id: true, registrationNumber: true, ownershipType: true, vehicleType: true } }),
          this.db.tripExpense.findMany({ where: { companyId: actor.companyId, ...bFilter, isEstimate: false, status: 'APPROVED', expenseDate: { gte: from, lte: to } }, select: { vehicleId: true, isFuel: true, totalAmount: true, taxAmount: true } }),
          this.db.maintenanceWorkOrder.findMany({ where: { companyId: actor.companyId, ...bFilter, status: { in: ['COMPLETED', 'RELEASED'] }, reportedAt: { gte: from, lte: to } }, select: { vehicleId: true, actualTotalCost: true, taxAmount: true, downtimeHours: true } }),
          this.db.vehicleHireAgreement.findMany({ where: { companyId: actor.companyId, status: 'APPROVED', createdAt: { gte: from, lte: to } }, select: { vehicleId: true, agreedTotal: true } })
        ]);
        const rows = vehicles.map(v => {
          const fuelM = expenses.filter(e => e.vehicleId === v.id && e.isFuel).reduce((s, e) => s + (toMicros(e.totalAmount.toString()) - toMicros(e.taxAmount.toString())), 0n);
          const tripExpM = expenses.filter(e => e.vehicleId === v.id && !e.isFuel).reduce((s, e) => s + (toMicros(e.totalAmount.toString()) - toMicros(e.taxAmount.toString())), 0n);
          const maintM = workOrders.filter(w => w.vehicleId === v.id).reduce((s, w) => s + (toMicros(w.actualTotalCost.toString()) - toMicros(w.taxAmount.toString())), 0n);
          const hireM = hires.filter(h => h.vehicleId === v.id).reduce((s, h) => s + toMicros(h.agreedTotal.toString()), 0n);
          const dtH = workOrders.filter(w => w.vehicleId === v.id).reduce((s, w) => s + Number(w.downtimeHours || 0), 0);
          return { vehicle: v.registrationNumber, ownership: v.ownershipType, fuelCost: formatMoney(fuelM), otherTripCost: formatMoney(tripExpM), maintenanceCost: formatMoney(maintM), hireCost: formatMoney(hireM), totalCost: formatMoney(fuelM + tripExpM + maintM + hireM), downtimeHours: Number(dtH.toFixed(2)) };
        });
        return {
          columns: [{ key: 'vehicle', label: 'Vehicle' }, { key: 'ownership', label: 'Ownership' }, { key: 'fuelCost', label: 'Fuel (Pre-Tax)' }, { key: 'otherTripCost', label: 'Other Trip Exp' }, { key: 'maintenanceCost', label: 'Maintenance' }, { key: 'hireCost', label: 'Vehicle Hire' }, { key: 'totalCost', label: 'Total Operating Cost' }, { key: 'downtimeHours', label: 'Downtime (hrs)' }],
          rows,
          summary: { vehiclesCount: rows.length, totalOperatingCost: formatMoney(rows.reduce((s, r) => s + toMicros(r.totalCost), 0n)) },
          disclosures: ['Owned vehicle maintenance/fuel and hired vehicle hire charges are separated into distinct columns.']
        };
      }

      case 'branch_performance': {
        const branches = await this.db.branch.findMany({ where: { companyId: actor.companyId, ...(actor.allBranches ? {} : { id: { in: actor.branchIds } }), ...(query.branchId ? { id: query.branchId } : {}) }, orderBy: { code: 'asc' } });
        const [bookings, trips, invoices, expenses] = await Promise.all([
          this.db.booking.findMany({ where: { companyId: actor.companyId, ...bFilter, bookingDate: { gte: from, lte: to }, status: { not: 'CANCELLED' } }, select: { branchId: true } }),
          this.db.trip.findMany({ where: { companyId: actor.companyId, ...bFilter, plannedDepartureAt: { gte: from, lte: to }, status: { not: 'CANCELLED' } }, select: { branchId: true, status: true } }),
          this.db.freightInvoice.findMany({ where: { companyId: actor.companyId, ...bFilter, invoiceDate: { gte: from, lte: to }, status: { in: ['FINALIZED', 'PARTIALLY_PAID', 'PAID'] } }, select: { branchId: true, invoiceType: true, taxableAmount: true } }),
          this.db.tripExpense.findMany({ where: { companyId: actor.companyId, ...bFilter, isEstimate: false, status: 'APPROVED', expenseDate: { gte: from, lte: to } }, select: { branchId: true, totalAmount: true, taxAmount: true } })
        ]);
        const rows = branches.map(br => {
          const revM = invoices.filter(i => i.branchId === br.id && i.invoiceType !== 'PRO_FORMA').reduce((s, i) => s + (i.invoiceType === 'CREDIT_NOTE' ? -1n : 1n) * toMicros(i.taxableAmount.toString()), 0n);
          const expM = expenses.filter(e => e.branchId === br.id).reduce((s, e) => s + (toMicros(e.totalAmount.toString()) - toMicros(e.taxAmount.toString())), 0n);
          return {
            code: br.code,
            branch: br.name,
            bookings: bookings.filter(b => b.branchId === br.id).length,
            trips: trips.filter(t => t.branchId === br.id).length,
            completedTrips: trips.filter(t => t.branchId === br.id && t.status === 'COMPLETED').length,
            invoicedPreTax: formatMoney(revM),
            approvedDirectExp: formatMoney(expM),
            netDirectContribution: formatMoney(revM - expM)
          };
        });
        return {
          columns: [{ key: 'code', label: 'Code' }, { key: 'branch', label: 'Branch' }, { key: 'bookings', label: 'Bookings' }, { key: 'trips', label: 'Trips' }, { key: 'completedTrips', label: 'Completed' }, { key: 'invoicedPreTax', label: 'Invoiced Pre-Tax' }, { key: 'approvedDirectExp', label: 'Approved Direct Exp' }, { key: 'netDirectContribution', label: 'Direct Contribution' }],
          rows,
          summary: { branchesCount: rows.length, totalInvoiced: formatMoney(rows.reduce((s, r) => s + toMicros(r.invoicedPreTax), 0n)) },
          disclosures: ['Branch figures enforce strict branch-level RBAC scoping and exclude shared company-level overheads.']
        };
      }

      default:
        throw new NotFoundException(`Unsupported report key: ${key}`);
    }
  }
}

@Controller('api/analytics')
export class AnalyticsController {
  constructor(@Inject(Db) private db: Db, @Inject(AnalyticsService) private service: AnalyticsService) {}

  @Get('dashboard')
  async dashboard(@Req() req: Request, @Query() query: Record<string, string>) {
    return this.service.executiveDashboard(await actorFromRequest(this.db, req), query);
  }
}

@Controller('api/reports')
export class ReportsController {
  constructor(@Inject(Db) private db: Db, @Inject(AnalyticsService) private service: AnalyticsService) {}

  @Get('catalog')
  async catalog(@Req() req: Request) {
    return this.service.catalog(await actorFromRequest(this.db, req));
  }

  @Get(':reportKey')
  async run(@Req() req: Request, @Param('reportKey') reportKey: string, @Query() query: Record<string, string>) {
    return this.service.runReport(reportKey, await actorFromRequest(this.db, req), query);
  }

  @Get(':reportKey/export')
  async export(
    @Req() req: Request,
    @Param('reportKey') reportKey: string,
    @Query('format') format = 'csv',
    @Query() query: Record<string, string>,
    @Res() res: Response
  ) {
    return this.service.exportReport(reportKey, format, await actorFromRequest(this.db, req), query, res);
  }
}
