import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { defaults } from '../src/security';

async function main() {
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error('Refusing to seed demo data. Set ALLOW_DEMO_SEED=true in a non-production environment.');
  }
  const ownerPassword = process.env.DEMO_OWNER_PASSWORD;
  if (!ownerPassword || ownerPassword.length < 12) {
    throw new Error('Set DEMO_OWNER_PASSWORD (minimum 12 characters) before running the optional demo seed.');
  }

  const db = new PrismaClient();
  try {
    const email = 'owner@deccanroadlines.demo.test';
    if (await db.user.findUnique({ where: { email } })) {
      console.log('Demo dataset already exists for owner@deccanroadlines.demo.test; skipping.');
      return;
    }

    const passwordHash = await bcrypt.hash(ownerPassword, 12);
    const company = await db.company.create({
      data: {
        name: 'Deccan Highway Roadlines Pvt Ltd (Demo)',
        address: 'Plot 42, Sector 7, PCNTDA Transport Nagar, Pune, Maharashtra 411026',
        phone: '+91-20-27120000',
        email: 'ops@deccanroadlines.demo.test',
        gstin: '27AABCD1234F1Z5',
        preferences: { lrTerminology: 'LR', minQuotationMarginPct: 12 }
      }
    });

    const roles = await Promise.all(
      Object.entries(defaults).map(([name, permissions]) => db.role.create({ data: { companyId: company.id, name, permissions, system: true } }))
    );
    const owner = await db.user.create({
      data: { companyId: company.id, name: 'Rajesh Deshmukh', email, passwordHash, roleId: roles.find(r => r.name === 'Owner')!.id }
    });

    const pune = await db.branch.create({
      data: { companyId: company.id, code: 'PNQ', name: 'Pune Chakan Hub', address: 'Chakan MIDC Phase II', city: 'Pune', state: 'Maharashtra', pinCode: '411001', phone: '9822001001' }
    });
    const mumbai = await db.branch.create({
      data: { companyId: company.id, code: 'MUM', name: 'Mumbai Bhiwandi Hub', address: 'Anjurphata Logistics Park', city: 'Mumbai', state: 'Maharashtra', pinCode: '421302', phone: '9822001002' }
    });

    await db.masterRecord.createMany({
      data: [
        { companyId: company.id, type: 'vehicle_type', code: '32FT-MXL', name: '32 Ft Multi-Axle Container' },
        { companyId: company.id, type: 'vehicle_type', code: '19FT-OPEN', name: '19 Ft Open Body Truck' },
        { companyId: company.id, type: 'route', code: 'PNQ-MUM', name: 'Pune to Mumbai (NH-48)' },
        { companyId: company.id, type: 'route', code: 'PNQ-BLR', name: 'Pune to Bengaluru (NH-48)' }
      ]
    });

    const cust1 = await db.customer.create({
      data: { companyId: company.id, branchId: pune.id, code: 'CUST-BAFL', legalName: 'Bharat Auto Forge Ltd', displayName: 'Bharat Auto Forge', category: 'Manufacturer', gstin: '27AAACB1111A1Z2', creditLimit: '500000', paymentTerms: 'Net 30 days' }
    });
    const cust2 = await db.customer.create({
      data: { companyId: company.id, branchId: pune.id, code: 'CUST-WPI', legalName: 'Western Polymer Industries', displayName: 'Western Polymers', category: 'Distributor', gstin: '27AAACW2222B1Z9', creditLimit: '250000', paymentTerms: 'Net 15 days' }
    });

    const vendor = await db.transporter.create({
      data: { companyId: company.id, branchId: pune.id, code: 'TR-SFC', category: 'Fleet operator', legalName: 'Sahyadri Fleet Contractors', phone: '9822003001', coverage: ['Maharashtra', 'Karnataka'], vehicleCategories: ['32 Ft Multi-Axle Container'] }
    });

    const ownedVeh = await db.vehicle.create({
      data: { companyId: company.id, branchId: pune.id, registrationNumber: 'MH12TR4401', vehicleType: '32 Ft Multi-Axle Container', loadCapacity: '15000', ownershipType: 'OWNED', status: 'ON_TRIP', odometer: 84210 }
    });
    const hiredVeh = await db.vehicle.create({
      data: { companyId: company.id, branchId: pune.id, transporterId: vendor.id, registrationNumber: 'MH04HK8821', vehicleType: '19 Ft Open Body Truck', loadCapacity: '9000', ownershipType: 'HIRED', status: 'AVAILABLE', odometer: 112400 }
    });

    const drv1 = await db.driver.create({
      data: { companyId: company.id, branchId: pune.id, vehicleId: ownedVeh.id, code: 'DRV-01', name: 'Santosh Pawar', phone: '9822004001', employmentType: 'EMPLOYEE', licenceNumber: 'MH1220190044112', licenceExpiry: new Date('2029-12-31T00:00:00Z'), status: 'ON_TRIP' }
    });
    const drv2 = await db.driver.create({
      data: { companyId: company.id, branchId: mumbai.id, transporterId: vendor.id, vehicleId: hiredVeh.id, code: 'DRV-02', name: 'Imran Shaikh', phone: '9822004002', employmentType: 'TRANSPORTER', licenceNumber: 'MH0420200088221', licenceExpiry: new Date('2029-06-30T00:00:00Z'), status: 'AVAILABLE' }
    });

    const b1 = await db.booking.create({
      data: {
        companyId: company.id, branchId: pune.id, bookingNumber: 'BKG/PNQ/2026-27/0001', customerId: cust1.id, serviceCategory: 'FTL', loadType: 'FTL',
        pickupAddress: 'Chakan MIDC Plant 1', pickupCity: 'Pune', deliveryAddress: 'Peenya Industrial Area', deliveryCity: 'Bengaluru',
        totalPackages: 40, actualWeight: '12000', chargeableWeight: '12000', baseFreight: '48000', totalFreight: '48000', status: 'CONFIRMED', readyForDispatch: true, createdById: owner.id
      }
    });
    const b2 = await db.booking.create({
      data: {
        companyId: company.id, branchId: pune.id, bookingNumber: 'BKG/PNQ/2026-27/0002', customerId: cust2.id, serviceCategory: 'PTL', loadType: 'PTL',
        pickupAddress: 'Bhosari MIDC', pickupCity: 'Pune', deliveryAddress: 'Bhiwandi Warehouse 14', deliveryCity: 'Mumbai',
        totalPackages: 20, actualWeight: '3200', chargeableWeight: '3200', baseFreight: '11500', totalFreight: '11500', status: 'CONFIRMED', readyForDispatch: true, createdById: owner.id
      }
    });

    const cn1 = await db.consignment.create({
      data: {
        companyId: company.id, branchId: pune.id, consignmentNumber: 'CN/PNQ/2026-27/0001', bookingId: b1.id, customerId: cust1.id,
        consignorName: 'Bharat Auto Forge', consignorAddress: 'Chakan MIDC, Pune', consigneeName: 'Southern Axle Assembly', consigneeAddress: 'Peenya, Bengaluru',
        originCity: 'Pune', originAddress: 'Chakan MIDC, Pune', destinationCity: 'Bengaluru', destinationAddress: 'Peenya, Bengaluru',
        goodsDescription: 'Forged Crankshafts (Crates)', packageCount: 40, actualWeight: '12000', chargeableWeight: '12000',
        customerInvoiceNumber: 'BAFL/26-27/441', ewayBillNumber: '271000889911', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '48000', status: 'IN_TRANSIT', createdById: owner.id
      }
    });
    await db.consignment.create({
      data: {
        companyId: company.id, branchId: pune.id, consignmentNumber: 'CN/PNQ/2026-27/0002', bookingId: b2.id, customerId: cust2.id,
        consignorName: 'Western Polymers', consignorAddress: 'Bhosari, Pune', consigneeName: 'Konkan Packaging Depot', consigneeAddress: 'Bhiwandi, Mumbai',
        originCity: 'Pune', originAddress: 'Bhosari, Pune', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi, Mumbai',
        goodsDescription: 'HDPE Granules Bags', packageCount: 20, actualWeight: '3200', chargeableWeight: '3200',
        freightPaymentMode: 'TO_PAY', freightAmount: '11500', status: 'AWAITING_VEHICLE_ALLOCATION', createdById: owner.id
      }
    });

    const trip = await db.trip.create({
      data: {
        companyId: company.id, branchId: pune.id, tripNumber: 'TRP/PNQ/2026-27/0001', tripType: 'FTL', serviceMode: 'OWNED', status: 'IN_TRANSIT',
        vehicleId: ownedVeh.id, driverId: drv1.id, originCity: 'Pune', originAddress: 'Chakan MIDC', destinationCity: 'Bengaluru', destinationAddress: 'Peenya Industrial Area',
        plannedDepartureAt: new Date(Date.now() - 8 * 3600000), plannedArrivalAt: new Date(Date.now() + 16 * 3600000),
        actualDepartureAt: new Date(Date.now() - 8 * 3600000), estimatedDistanceKm: '840', vehicleCapacityKg: '15000', plannedWeightKg: '12000', loadedWeightKg: '12000',
        loadingDate: new Date(Date.now() - 9 * 3600000), loadingSupervisor: 'Mahesh Kulkarni', sealNumber: 'SEAL-7781', vehicleInspectionPassed: true, checklistCompleted: true,
        dispatchOdometer: 84210, lastReportedLocation: 'Kolhapur Toll Plaza (NH-48)', lastReportedAt: new Date(Date.now() - 2 * 3600000), lastLocationSource: 'MANUAL_CALL',
        isDelayed: true, delayReason: 'Highway diversion near Satara', createdById: owner.id
      }
    });

    await db.tripConsignment.create({
      data: { companyId: company.id, tripId: trip.id, consignmentId: cn1.id, legNumber: 1, status: 'IN_TRANSIT', plannedPackages: 40, plannedWeightKg: '12000', loadedPackages: 40, loadedWeightKg: '12000', loadedBy: 'Mahesh Kulkarni' }
    });
    await db.tripVehicleAssignment.create({ data: { companyId: company.id, tripId: trip.id, vehicleId: ownedVeh.id, assignedById: owner.id, reason: 'Demo FTL allocation' } });
    await db.tripDriverAssignment.create({ data: { companyId: company.id, tripId: trip.id, driverId: drv1.id, assignedById: owner.id, reason: 'Demo FTL allocation' } });
    await db.trackingEvent.create({
      data: { companyId: company.id, tripId: trip.id, reportedAt: new Date(Date.now() - 2 * 3600000), location: 'Kolhapur Toll Plaza (NH-48)', status: 'IN_TRANSIT', remarks: 'Driver confirmed crossing Kolhapur; minor diversion delay', source: 'MANUAL_CALL', isGpsVerified: false, recordedById: owner.id, recordedByName: owner.name }
    });
    await db.operationalIncident.create({
      data: { companyId: company.id, branchId: pune.id, incidentNumber: 'INC/PNQ/2026-27/0001', category: 'DELAY', severity: 'MEDIUM', status: 'OPEN', tripId: trip.id, vehicleId: ownedVeh.id, driverId: drv1.id, consignmentId: cn1.id, location: 'Satara NH-48', description: 'Road maintenance diversion adding ~2 hours transit time', createdById: owner.id }
    });

    // Phase 4 Demonstration Finance Records (clearly identified demonstration-only values)
    const cashAcc = await db.cashBankAccount.create({
      data: { companyId: company.id, branchId: pune.id, code: 'CASH-PNQ', name: 'Pune Branch Petty Cash (Demo)', accountType: 'CASH', ledgerAccountCode: '1100', openingBalance: '150000.00', currentBalance: '135000.00' }
    });
    const bankAcc = await db.cashBankAccount.create({
      data: { companyId: company.id, branchId: pune.id, code: 'HDFC-MAIN', name: 'HDFC Current Account (Demo)', accountType: 'BANK', bankName: 'HDFC Bank (Demo)', accountNumber: 'DEMO000123456', ifscCode: 'HDFC0000001', ledgerAccountCode: '1110', openingBalance: '850000.00', currentBalance: '874000.00' }
    });
    await db.driverAdvance.create({
      data: { companyId: company.id, branchId: pune.id, advanceNumber: 'ADV/PNQ/2026-27/0001', tripId: trip.id, driverId: drv1.id, requestedAmount: '15000.00', approvedAmount: '15000.00', disbursedAmount: '15000.00', paymentMethod: 'CASH', cashBankAccountId: cashAcc.id, paymentDate: new Date(), status: 'DISBURSED', createdById: owner.id, approvedById: owner.id, disbursedById: owner.id }
    });
    await db.tripExpense.create({
      data: { companyId: company.id, branchId: pune.id, expenseNumber: 'EXP/PNQ/2026-27/0001', tripId: trip.id, vehicleId: ownedVeh.id, driverId: drv1.id, category: 'DIESEL', isFuel: true, isEstimate: false, expenseDate: new Date(), paidBy: 'DRIVER', paymentMethod: 'CASH', quantity: '120.000', unit: 'LITRE', unitPrice: '92.0000', taxAmount: '0.00', totalAmount: '11040.00', fuelStation: 'NH-48 HPCL Pump (Demo)', odometerReading: 84560, receiptRef: 'DEMO-DSL-001', status: 'APPROVED', createdById: owner.id, approvedById: owner.id, approvedAt: new Date() }
    });
    const demoInv = await db.freightInvoice.create({
      data: {
        companyId: company.id, branchId: pune.id, invoiceNumber: 'INV/PNQ/2026-27/0001', invoiceType: 'TAX_INVOICE', billingScope: 'BOOKING', customerId: cust1.id,
        invoiceDate: new Date(), dueDate: new Date(Date.now() + 30 * 86400000), taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12.00', sacCode: '996511', placeOfSupply: 'Maharashtra',
        supplierGstin: company.gstin, customerGstin: cust1.gstin, subtotalAmount: '48000.00', discountAmount: '0.00', taxableAmount: '48000.00', taxAmount: '5760.00', advanceApplied: '0.00',
        totalAmount: '53760.00', paidAmount: '24000.00', balanceAmount: '29760.00', status: 'PARTIALLY_PAID', eInvoiceStatus: 'PENDING_INTEGRATION', createdById: owner.id, approvedById: owner.id, finalizedAt: new Date(),
        lines: { create: [{ bookingId: b1.id, consignmentId: cn1.id, tripId: trip.id, description: 'FTL Freight Pune -> Bengaluru (Demo)', baseFreight: '48000.00', additionalCharges: '0.00', discountAmount: '0.00', lineTotal: '48000.00' }] }
      }
    });
    await db.paymentTransaction.create({
      data: {
        companyId: company.id, branchId: pune.id, voucherNumber: 'RCP/PNQ/2026-27/0001', direction: 'RECEIPT', partyType: 'CUSTOMER', customerId: cust1.id, cashBankAccountId: bankAcc.id,
        paymentMethod: 'NEFT_RTGS', paymentDate: new Date(), referenceNumber: 'DEMO-UTR-8812', amount: '24000.00', allocatedAmount: '24000.00', unappliedAmount: '0.00', clearanceStatus: 'CLEARED', externalExecutionStatus: 'MANUAL_RECORDED', createdById: owner.id,
        allocations: { create: [{ invoiceId: demoInv.id, amount: '24000.00' }] }
      }
    });

    // Phase 5 Demonstration Maintenance, Compliance, Notification & Integration Records (non-production only)
    const demoWorkshop = await db.workshop.create({
      data: { companyId: company.id, branchId: pune.id, code: 'WS-PNQ-01', name: 'Chakan Commercial Motors (Demo)', category: 'AUTHORIZED_SERVICE', contactName: 'Suresh Jadhav', phone: '9822001122', address: 'Chakan MIDC Phase II, Pune' }
    });
    const demoSchedule = await db.maintenanceSchedule.create({
      data: {
        companyId: company.id, branchId: pune.id, vehicleId: ownedVeh.id, title: '10,000 km Preventive Engine & Brake Service (Demo)',
        maintenanceType: 'PREVENTIVE', policySource: 'OEM Manufacturer Recommendation', intervalDays: 90, intervalKm: 10000, warningDays: 10, warningKm: 800,
        lastServiceDate: new Date(Date.now() - 80 * 86400000), lastServiceOdometer: 75000, nextDueDate: new Date(Date.now() + 10 * 86400000), nextDueOdometer: 85000, estimatedCost: '12500.00'
      }
    });
    await db.maintenanceWorkOrder.create({
      data: {
        companyId: company.id, branchId: pune.id, workOrderNumber: 'MWO/PNQ/2026-27/0001', vehicleId: ownedVeh.id, scheduleId: demoSchedule.id, workshopId: demoWorkshop.id,
        maintenanceType: 'TYRE', priority: 'MEDIUM', status: 'RELEASED', blocksAllocation: false, reportedAt: new Date(Date.now() - 15 * 86400000),
        startedAt: new Date(Date.now() - 15 * 86400000), completedAt: new Date(Date.now() - 14 * 86400000), releasedAt: new Date(Date.now() - 14 * 86400000),
        odometerAtService: 82400, problemDescription: 'Rear axle tyre replacement & wheel alignment (Demo)', estimatedCost: '22000.00', actualLabourCost: '2500.00',
        actualPartsCost: '18500.00', taxAmount: '0.00', actualTotalCost: '21000.00', downtimeHours: '12.00', releaseRemarks: 'Inspected and released for dispatch', createdById: owner.id, approvedById: owner.id, releasedById: owner.id,
        items: { create: [{ itemType: 'TYRE', partName: 'Radial Commercial Tyre 295/80R22.5 (Demo)', serialNumber: 'DEMO-TYR-8821', axlePosition: 'REAR_LEFT_OUTER', quantity: '1.000', unit: 'PCS', unitCost: '18500.0000', totalCost: '18500.00', warrantyMonths: 24 }] }
      }
    });
    await db.complianceRule.createMany({
      data: [
        { companyId: company.id, documentType: 'INSURANCE', entityScope: 'VEHICLE', ownershipTypes: ['OWNED', 'ATTACHED'], mandatory: true, reminderDays: 30, blockOnMissing: false, blockOnExpired: true },
        { companyId: company.id, documentType: 'FITNESS', entityScope: 'VEHICLE', ownershipTypes: ['OWNED'], mandatory: true, reminderDays: 30, blockOnMissing: false, blockOnExpired: true },
        { companyId: company.id, documentType: 'PUC', entityScope: 'VEHICLE', ownershipTypes: ['OWNED', 'HIRED'], mandatory: true, reminderDays: 15, blockOnMissing: false, blockOnExpired: true }
      ]
    });
    await db.notificationRule.create({
      data: { companyId: company.id, eventType: 'COMPLIANCE_EXPIRY', channels: ['IN_APP'], recipientRoles: ['Owner', 'Transport Manager', 'Fleet Maintenance'], enabled: true }
    });
    await db.integrationConfig.create({
      data: { companyId: company.id, category: 'ACCOUNTING', provider: 'tally-prime-export', displayName: 'Tally Prime Mapping Export (Demo)', config: { format: 'CSV_JOURNAL_EXPORT' }, enabled: true, healthStatus: 'UNCONFIGURED', lastTestMessage: 'Ready for chart-of-account mapping export', createdById: owner.id }
    });

    console.log(`Seeded optional demo workspace for ${company.name} (owner login: ${email}, drivers: ${drv1.code}, ${drv2.code})`);
  } finally {
    await db.$disconnect();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
