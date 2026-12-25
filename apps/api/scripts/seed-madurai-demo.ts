import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { defaults } from '../src/security';

function assertSafeDemoEnvironment() {
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error('Refusing to seed demo data. Set ALLOW_DEMO_SEED=true in a non-production environment.');
  }
  const dbUrl = process.env.DATABASE_URL || '';
  const isLocal = /@(localhost|127\.0\.0\.1)(:|\/)/i.test(dbUrl);
  if (!isLocal && process.env.ALLOW_STAGING_DEMO_SEED !== 'true') {
    throw new Error('Refusing to seed non-local database without explicit ALLOW_STAGING_DEMO_SEED=true.');
  }
  const pass = process.env.DEMO_PASSWORD;
  if (!pass || pass.length < 12) {
    throw new Error('Set DEMO_PASSWORD (minimum 12 characters) in environment before running Madurai demo seed.');
  }
  return pass;
}

async function main() {
  const demoPassword = assertSafeDemoEnvironment();
  const db = new PrismaClient();
  const ownerEmail = 'owner@vaigai-demo.test';

  try {
    const isReset = process.argv.includes('--reset');
    const existingCo = await db.company.findFirst({ where: { name: 'Vaigai Roadlines Pvt Ltd (Demo)' } });
    if (existingCo && !isReset) {
      console.log('Madurai demo company (Vaigai Roadlines Pvt Ltd) already seeded. Pass --reset in a non-production environment to re-seed.');
      return;
    }
    if (existingCo && isReset) {
      // Safe demo-only cleanup scoped strictly to the fictional demo company ID
      const cid = existingCo.id;
      await db.customerSupportMessage.deleteMany({ where: { ticket: { companyId: cid } } });
      await db.customerSupportTicket.deleteMany({ where: { companyId: cid } });
      await db.documentSequence.deleteMany({ where: { companyId: cid } });
      await db.customerPaymentReport.deleteMany({ where: { companyId: cid } });
      await db.maintenanceWorkOrder.deleteMany({ where: { companyId: cid } });
      await db.workshop.deleteMany({ where: { companyId: cid } });
      await db.tripExpense.deleteMany({ where: { companyId: cid } });
      await db.driverAdvance.deleteMany({ where: { companyId: cid } });
      await db.freightInvoiceLine.deleteMany({ where: { invoice: { companyId: cid } } });
      await db.freightInvoice.deleteMany({ where: { companyId: cid } });
      await db.cashBankAccount.deleteMany({ where: { companyId: cid } });
      await db.trackingEvent.deleteMany({ where: { companyId: cid } });
      await db.deliveryRecord.deleteMany({ where: { companyId: cid } });
      await db.tripConsignment.deleteMany({ where: { trip: { companyId: cid } } });
      await db.trip.deleteMany({ where: { companyId: cid } });
      await db.lorryReceipt.deleteMany({ where: { companyId: cid } });
      await db.consignment.deleteMany({ where: { companyId: cid } });
      await db.booking.deleteMany({ where: { companyId: cid } });
      await db.quotation.deleteMany({ where: { companyId: cid } });
      await db.enquiry.deleteMany({ where: { companyId: cid } });
      await db.freightRateCard.deleteMany({ where: { companyId: cid } });
      await db.session.deleteMany({ where: { companyId: cid } });
      await db.userBranch.deleteMany({ where: { user: { companyId: cid } } });
      await db.user.deleteMany({ where: { companyId: cid } });
      await db.driver.deleteMany({ where: { companyId: cid } });
      await db.vehicle.deleteMany({ where: { companyId: cid } });
      await db.transporter.deleteMany({ where: { companyId: cid } });
      await db.customer.deleteMany({ where: { companyId: cid } });
      await db.masterRecord.deleteMany({ where: { companyId: cid } });
      await db.branch.deleteMany({ where: { companyId: cid } });
      await db.role.deleteMany({ where: { companyId: cid } });
      await db.company.delete({ where: { id: cid } });
    }

    const passwordHash = await bcrypt.hash(demoPassword, 12);

    // 1. Company
    const company = await db.company.create({
      data: {
        name: 'Vaigai Roadlines Pvt Ltd (Demo)',
        address: 'Plot 18, Mattuthavani Integrated Truck Terminal, Madurai, Tamil Nadu 625007',
        phone: '+91-452-2589000',
        email: 'ops@vaigai-demo.test',
        gstin: '33AAACV9901K1Z8',
        preferences: { lrTerminology: 'LR', minQuotationMarginPct: 12, demoEnvironment: true }
      }
    });

    // 2. System Roles
    const roleMap = new Map<string, string>();
    for (const [name, permissions] of Object.entries(defaults)) {
      const r = await db.role.create({ data: { companyId: company.id, name, permissions, system: true } });
      roleMap.set(name, r.id);
    }

    // 3. Regional Branches (Madurai HQ + Chennai, Coimbatore, Trichy, Salem, Bengaluru)
    const branchDefs = [
      { code: 'MDU', name: 'Madurai Mattuthavani Hub (HQ)', address: 'Mattuthavani Truck Terminal', city: 'Madurai', state: 'Tamil Nadu', pinCode: '625007', phone: '9842100001' },
      { code: 'CHN', name: 'Chennai Madhavaram Hub', address: 'Madhavaram Truck Terminal', city: 'Chennai', state: 'Tamil Nadu', pinCode: '600110', phone: '9840100002' },
      { code: 'CBE', name: 'Coimbatore Neelambur Hub', address: 'Neelambur Logistics Park', city: 'Coimbatore', state: 'Tamil Nadu', pinCode: '641062', phone: '9843100003' },
      { code: 'TRY', name: 'Tiruchirappalli Ariyamangalam Hub', address: 'Ariyamangalam Bypass', city: 'Tiruchirappalli', state: 'Tamil Nadu', pinCode: '620010', phone: '9842400004' },
      { code: 'SLM', name: 'Salem Kondalampatti Hub', address: 'Kondalampatti NH-44', city: 'Salem', state: 'Tamil Nadu', pinCode: '636010', phone: '9842700005' },
      { code: 'BLR', name: 'Bengaluru Peenya Hub', address: 'Peenya Industrial Phase 2', city: 'Bengaluru', state: 'Karnataka', pinCode: '560058', phone: '9845100006' }
    ];
    const branches: Record<string, any> = {};
    for (const b of branchDefs) {
      branches[b.code] = await db.branch.create({ data: { companyId: company.id, ...b } });
    }
    const mdu = branches.MDU;
    const chn = branches.CHN;
    const cbe = branches.CBE;

    // 4. Master Data
    await db.masterRecord.createMany({
      data: [
        { companyId: company.id, type: 'vehicle_type', code: '32FT-MXL', name: '32 Ft Multi-Axle Container' },
        { companyId: company.id, type: 'vehicle_type', code: '20FT-CNT', name: '20 Ft Closed Container' },
        { companyId: company.id, type: 'vehicle_type', code: '17FT-EIC', name: '17 Ft Eicher Open' },
        { companyId: company.id, type: 'route', code: 'MDU-CHN', name: 'Madurai to Chennai (NH-38)' },
        { companyId: company.id, type: 'route', code: 'MDU-BLR', name: 'Madurai to Bengaluru (NH-44)' },
        { companyId: company.id, type: 'route', code: 'MDU-CBE', name: 'Madurai to Coimbatore' },
        { companyId: company.id, type: 'goods_category', code: 'TEXTILES', name: 'Cotton Yarn & Textiles' },
        { companyId: company.id, type: 'goods_category', code: 'ENGG', name: 'Precision Engineering Parts' },
        { companyId: company.id, type: 'goods_category', code: 'AGRO', name: 'Packaged Agro Products' }
      ]
    });

    // 5. Internal Staff Users (7 roles)
    async function createUser(name: string, email: string, roleName: string, branchIds: string[] = [], extra: Record<string, any> = {}) {
      const u = await db.user.create({
        data: { companyId: company.id, name, email, passwordHash, roleId: roleMap.get(roleName)!, active: true, ...extra }
      });
      if (branchIds.length) {
        await db.userBranch.createMany({ data: branchIds.map(branchId => ({ userId: u.id, branchId })) });
      }
      return u;
    }

    const owner = await createUser('Senthil Nathan (Owner)', ownerEmail, 'Owner');
    await createUser('Meenakshi Sundaram', 'branch.mdu@vaigai-demo.test', 'Branch Manager', [mdu.id, chn.id]);
    await createUser('Kavitha Raj', 'booking@vaigai-demo.test', 'Booking Operator', [mdu.id, cbe.id]);
    await createUser('Karthikeyan M', 'transport@vaigai-demo.test', 'Transport Manager', [mdu.id, chn.id, cbe.id, branches.BLR.id]);
    await createUser('Arjun Vel', 'dispatch@vaigai-demo.test', 'Dispatcher', [mdu.id, chn.id]);
    await createUser('Lakshmi Narayanan', 'finance@vaigai-demo.test', 'Finance Manager', [mdu.id, chn.id, cbe.id]);
    await createUser('Murugan K', 'maintenance@vaigai-demo.test', 'Fleet Maintenance', [mdu.id]);

    // 6. Fictional Customers (2 with Customer Portal Enabled)
    const pandian = await db.customer.create({
      data: {
        companyId: company.id, branchId: mdu.id, code: 'CUST-PANDIAN', legalName: 'Pandian Textiles Pvt Ltd (Demo)', displayName: 'Pandian Textiles',
        category: 'Manufacturer', gstin: '33AAACP1111A1Z5', phone: '9842111001', email: 'logistics@pandian-demo.test',
        creditLimit: '600000', creditDays: 30, paymentTerms: 'Net 30 days', portalEnabled: true,
        portalVisibilityPolicy: { showDriverContact: false, showExactGps: true, allowPublicTrackingShare: true }
      }
    });
    const kongu = await db.customer.create({
      data: {
        companyId: company.id, branchId: cbe.id, code: 'CUST-KONGU', legalName: 'Kongu Precision Engineering Ltd (Demo)', displayName: 'Kongu Engineering',
        category: 'Manufacturer', gstin: '33AAACK2222B1Z1', phone: '9843222002', email: 'dispatch@kongu-demo.test',
        creditLimit: '450000', creditDays: 21, paymentTerms: 'Net 21 days', portalEnabled: true,
        portalVisibilityPolicy: { showDriverContact: false, showExactGps: true, allowPublicTrackingShare: true }
      }
    });
    const kaveri = await db.customer.create({
      data: {
        companyId: company.id, branchId: branches.TRY.id, code: 'CUST-KAVERI', legalName: 'Kaveri Agro Foods (Demo)', displayName: 'Kaveri Agro Foods',
        category: 'Distributor', gstin: '33AAACK3333C1Z9', phone: '9842433003', email: 'supply@kaveri-demo.test',
        creditLimit: '200000', creditDays: 15, paymentTerms: 'Net 15 days', portalEnabled: false
      }
    });

    // Customer Portal Users (4 distinct customer roles for Pandian Textiles)
    await createUser('Anitha Subramanian', 'cust.admin@pandian-demo.test', 'Customer Administrator', [], { customerId: pandian.id });
    await createUser('Deepak Kumar', 'cust.booking@pandian-demo.test', 'Customer Booking Operator', [], { customerId: pandian.id });
    await createUser('Saravanan P', 'cust.viewer@pandian-demo.test', 'Customer Shipment Viewer', [], { customerId: pandian.id });
    await createUser('Revathi S', 'cust.finance@pandian-demo.test', 'Customer Finance User', [], { customerId: pandian.id });

    // 7. Transporters, Vehicles, Drivers (1 mobile-app driver account)
    const theniVendor = await db.transporter.create({
      data: {
        companyId: company.id, branchId: mdu.id, code: 'TR-THENI', category: 'Fleet operator',
        legalName: 'Theni Fleet Contractors (Demo)', phone: '9842555001', email: 'ops@thenifleet-demo.test',
        gstin: '33AAACT4444D1Z3', coverage: ['Tamil Nadu', 'Karnataka'], vehicleCategories: ['32 Ft Multi-Axle Container', '20 Ft Closed Container'], paymentTerms: 'Net 15 days'
      }
    });

    const vehOwned1 = await db.vehicle.create({
      data: { companyId: company.id, branchId: mdu.id, registrationNumber: 'TN58VA1001', vehicleType: '32 Ft Multi-Axle Container', loadCapacity: '15000', ownershipType: 'OWNED', status: 'ON_TRIP', odometer: 94200 }
    });
    const vehOwned2 = await db.vehicle.create({
      data: { companyId: company.id, branchId: mdu.id, registrationNumber: 'TN58VA1002', vehicleType: '20 Ft Closed Container', loadCapacity: '9000', ownershipType: 'OWNED', status: 'AVAILABLE', odometer: 61500 }
    });
    const vehHired = await db.vehicle.create({
      data: { companyId: company.id, branchId: cbe.id, transporterId: theniVendor.id, registrationNumber: 'TN37HK2045', vehicleType: '32 Ft Multi-Axle Container', loadCapacity: '15000', ownershipType: 'HIRED', status: 'AVAILABLE', odometer: 128400 }
    });
    const vehMaint = await db.vehicle.create({
      data: { companyId: company.id, branchId: mdu.id, registrationNumber: 'TN58VA1009', vehicleType: '17 Ft Eicher Open', loadCapacity: '7000', ownershipType: 'OWNED', status: 'UNDER_MAINTENANCE', odometer: 142000 }
    });

    const drvMuthu = await db.driver.create({
      data: { companyId: company.id, branchId: mdu.id, vehicleId: vehOwned1.id, code: 'DRV-MDU-01', name: 'Muthuvel Pandian', phone: '9842199001', employmentType: 'EMPLOYEE', licenceNumber: 'TN5820180012345', licenceExpiry: new Date('2029-12-31T00:00:00Z'), status: 'ON_TRIP' }
    });
    const drvRaja = await db.driver.create({
      data: { companyId: company.id, branchId: cbe.id, transporterId: theniVendor.id, vehicleId: vehHired.id, code: 'DRV-CBE-02', name: 'Raja Selvam', phone: '9843199002', employmentType: 'TRANSPORTER', licenceNumber: 'TN3720190054321', licenceExpiry: new Date('2029-06-30T00:00:00Z'), status: 'AVAILABLE' }
    });
    await createUser('Muthuvel Pandian (Driver)', 'driver.muthu@vaigai-demo.test', 'Driver', [], { driverId: drvMuthu.id, phone: '9842199001', preferredLanguage: 'ta' });

    // 8. Rate Card & Contract
    await db.freightRateCard.create({
      data: {
        companyId: company.id, branchId: mdu.id, code: 'RC-MDU-CHN-01', name: 'Pandian Madurai-Chennai FTL Rate',
        rateScope: 'CUSTOMER', side: 'SELLING', customerId: pandian.id, originCity: 'Madurai', destinationCity: 'Chennai',
        vehicleCategory: '32 Ft Multi-Axle Container', serviceType: 'FTL', pricingMethod: 'FIXED_TRIP', baseRate: '34000',
        loadingCharge: '1500', unloadingCharge: '1000', effectiveFrom: new Date('2026-04-01T00:00:00Z'), effectiveTo: new Date('2027-03-31T23:59:59Z'),
        approvalStatus: 'APPROVED', approvedById: owner.id, approvedAt: new Date()
      }
    });

    // 9. Enquiry & Open Quotation awaiting customer acceptance
    const enq1 = await db.enquiry.create({
      data: {
        companyId: company.id, branchId: mdu.id, enquiryNumber: 'ENQ/MDU/2026-27/0001', customerId: pandian.id,
        customerName: pandian.displayName, contactPerson: 'Anitha Subramanian', source: 'CUSTOMER_PORTAL',
        pickupAddress: 'Kappalur SIDCO Estate, Madurai', pickupCity: 'Madurai', deliveryAddress: 'Sriperumbudur Park, Chennai', deliveryCity: 'Chennai',
        serviceType: 'FTL', loadType: 'FTL', cargoDescription: 'Combed Cotton Yarn Cones', totalPackages: 60, actualWeight: '11500', chargeableWeight: '11500',
        status: 'QUOTED', createdById: owner.id
      }
    });
    await db.quotation.create({
      data: {
        companyId: company.id, branchId: mdu.id, quotationNumber: 'QTN/MDU/2026-27/0001', enquiryId: enq1.id, customerId: pandian.id,
        validUntil: new Date(Date.now() + 20 * 86400_000), originAddress: 'Kappalur SIDCO Estate', originCity: 'Madurai',
        destinationAddress: 'Sriperumbudur Park', destinationCity: 'Chennai', serviceType: 'FTL', loadType: 'FTL',
        requiredVehicleType: '32 Ft Multi-Axle Container', baseFreight: '34000', additionalChargesTotal: '2500', taxableAmount: '36500',
        taxRatePct: '12', taxAmount: '4380', totalAmount: '40880', estimatedTransporterCost: '26000', estimatedGrossProfit: '10500', estimatedMarginPct: '28.77',
        status: 'SENT', paymentTerms: 'Net 30 days', createdById: owner.id,
        customerSnapshot: { code: pandian.code, displayName: pandian.displayName, gstin: pandian.gstin },
        items: { create: [{ description: 'Combed Cotton Yarn Cones', packageCount: 60, actualWeight: '11500', chargeableWeight: '11500' }] }
      }
    });

    // 10. Completed FTL Booking/Consignment/LR/Trip/Delivery/POD + Finalized Invoice + Partial Receipt
    const bDone = await db.booking.create({
      data: {
        companyId: company.id, branchId: mdu.id, bookingNumber: 'BKG/MDU/2026-27/0001', customerId: pandian.id, customerPoNumber: 'PT-PO-4410',
        serviceCategory: 'FTL', loadType: 'FTL', pickupAddress: 'Kappalur SIDCO, Madurai', pickupCity: 'Madurai',
        deliveryAddress: 'Ambattur Estate, Chennai', deliveryCity: 'Chennai', scheduledPickupDate: new Date(Date.now() - 4 * 86400_000),
        expectedDeliveryDate: new Date(Date.now() - 2 * 86400_000), totalPackages: 50, actualWeight: '10500', chargeableWeight: '10500',
        baseFreight: '34000', taxAmount: '4080', totalFreight: '38080', status: 'CONFIRMED', customerRequestStatus: 'CONFIRMED', readyForDispatch: true, createdById: owner.id
      }
    });
    const cnDone = await db.consignment.create({
      data: {
        companyId: company.id, branchId: mdu.id, consignmentNumber: 'CN/MDU/2026-27/0001', bookingId: bDone.id, customerId: pandian.id,
        consignorName: 'Pandian Textiles Madurai', consignorAddress: 'Kappalur SIDCO, Madurai',
        consigneeName: 'Pandian Garments Chennai', consigneeAddress: 'Ambattur Estate, Chennai',
        originCity: 'Madurai', originAddress: 'Kappalur SIDCO, Madurai', destinationCity: 'Chennai', destinationAddress: 'Ambattur Estate, Chennai',
        goodsDescription: 'Export Grey Fabric Rolls', packageCount: 50, actualWeight: '10500', chargeableWeight: '10500',
        customerInvoiceNumber: 'PT-INV-901', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '34000', status: 'DELIVERED', createdById: owner.id
      }
    });
    const lrDone = await db.lorryReceipt.create({
      data: {
        companyId: company.id, branchId: mdu.id, lrNumber: 'LR/MDU/2026-27/0001', consignmentId: cnDone.id, bookingId: bDone.id,
        status: 'ISSUED', freightPaymentMode: 'TO_BE_BILLED', vehicleNumber: vehOwned2.registrationNumber, driverName: drvRaja.name,
        documentSnapshot: { bookingNumber: bDone.bookingNumber, consignmentNumber: cnDone.consignmentNumber, consignorName: cnDone.consignorName, consigneeName: cnDone.consigneeName, originCity: 'Madurai', destinationCity: 'Chennai', goodsDescription: cnDone.goodsDescription, packageCount: 50, actualWeight: '10500', chargeableWeight: '10500', freightAmount: '34000' }
      }
    });
    const tripDone = await db.trip.create({
      data: {
        companyId: company.id, branchId: mdu.id, tripNumber: 'TRP/MDU/2026-27/0001', tripType: 'FTL', serviceMode: 'OWNED',
        vehicleId: vehOwned2.id, driverId: drvRaja.id, originCity: 'Madurai', originAddress: 'Kappalur SIDCO', destinationCity: 'Chennai', destinationAddress: 'Ambattur Estate',
        plannedDepartureAt: new Date(Date.now() - 4 * 86400_000), plannedArrivalAt: new Date(Date.now() - 2 * 86400_000),
        actualDepartureAt: new Date(Date.now() - 4 * 86400_000), completedAt: new Date(Date.now() - 2 * 86400_000),
        plannedWeightKg: '10500', loadedWeightKg: '10500', status: 'COMPLETED', createdById: owner.id
      }
    });
    const legDone = await db.tripConsignment.create({
      data: { companyId: company.id, tripId: tripDone.id, consignmentId: cnDone.id, plannedPackages: 50, plannedWeightKg: '10500', loadedPackages: 50, loadedWeightKg: '10500', status: 'DELIVERED' }
    });
    await db.deliveryRecord.create({
      data: {
        companyId: company.id, branchId: chn.id, deliveryNumber: 'DEL/CHN/2026-27/0001', tripId: tripDone.id, consignmentId: cnDone.id, tripConsignmentId: legDone.id,
        arrivalAt: new Date(Date.now() - 2 * 86400_000), unloadingAt: new Date(Date.now() - 2 * 86400_000), deliveredAt: new Date(Date.now() - 2 * 86400_000),
        recipientName: 'Suresh Store Manager', attemptedPackages: 50, acceptedPackages: 50, deliveredWeightKg: '10500', outcome: 'COMPLETE', podStatus: 'VERIFIED', podReviewedById: owner.id, podReviewedAt: new Date(Date.now() - 86400_000)
      }
    });

    // 11. Active In-Transit Consolidated PTL Trip (Pandian + Kongu on same truck — great PTL privacy demo!)
    const bPtl1 = await db.booking.create({
      data: {
        companyId: company.id, branchId: mdu.id, bookingNumber: 'BKG/MDU/2026-27/0002', customerId: pandian.id, customerPoNumber: 'PT-PO-4455',
        serviceCategory: 'PTL', loadType: 'PTL', pickupAddress: 'Kappalur SIDCO, Madurai', pickupCity: 'Madurai',
        deliveryAddress: 'Peenya Phase 2, Bengaluru', deliveryCity: 'Bengaluru', scheduledPickupDate: new Date(Date.now() - 86400_000),
        expectedDeliveryDate: new Date(Date.now() + 86400_000), totalPackages: 25, actualWeight: '4200', chargeableWeight: '4200',
        baseFreight: '18000', taxAmount: '2160', totalFreight: '20160', status: 'CONFIRMED', customerRequestStatus: 'CONFIRMED', readyForDispatch: true, createdById: owner.id
      }
    });
    const cnPtl1 = await db.consignment.create({
      data: {
        companyId: company.id, branchId: mdu.id, consignmentNumber: 'CN/MDU/2026-27/0002', bookingId: bPtl1.id, customerId: pandian.id,
        consignorName: 'Pandian Textiles Madurai', consignorAddress: 'Kappalur SIDCO, Madurai',
        consigneeName: 'Bengaluru Apparel Hub', consigneeAddress: 'Peenya Phase 2, Bengaluru',
        originCity: 'Madurai', originAddress: 'Kappalur SIDCO', destinationCity: 'Bengaluru', destinationAddress: 'Peenya Phase 2',
        goodsDescription: 'Dyed Cotton Bales', packageCount: 25, actualWeight: '4200', chargeableWeight: '4200',
        customerInvoiceNumber: 'PT-INV-922', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '18000', status: 'IN_TRANSIT', createdById: owner.id
      }
    });
    const bPtl2 = await db.booking.create({
      data: {
        companyId: company.id, branchId: cbe.id, bookingNumber: 'BKG/CBE/2026-27/0001', customerId: kongu.id, customerPoNumber: 'KE-PO-771',
        serviceCategory: 'PTL', loadType: 'PTL', pickupAddress: 'Neelambur SIDCO, Coimbatore', pickupCity: 'Coimbatore',
        deliveryAddress: 'Hosur Road Industrial Area, Bengaluru', deliveryCity: 'Bengaluru', scheduledPickupDate: new Date(Date.now() - 86400_000),
        expectedDeliveryDate: new Date(Date.now() + 86400_000), totalPackages: 18, actualWeight: '3800', chargeableWeight: '3800',
        baseFreight: '15500', taxAmount: '1860', totalFreight: '17360', status: 'CONFIRMED', customerRequestStatus: 'CONFIRMED', readyForDispatch: true, createdById: owner.id
      }
    });
    const cnPtl2 = await db.consignment.create({
      data: {
        companyId: company.id, branchId: cbe.id, consignmentNumber: 'CN/CBE/2026-27/0001', bookingId: bPtl2.id, customerId: kongu.id,
        consignorName: 'Kongu Engineering Coimbatore', consignorAddress: 'Neelambur SIDCO',
        consigneeName: 'Hosur Precision Motors', consigneeAddress: 'Hosur Road, Bengaluru',
        originCity: 'Coimbatore', originAddress: 'Neelambur SIDCO', destinationCity: 'Bengaluru', destinationAddress: 'Hosur Road',
        goodsDescription: 'CNC Pump Housings', packageCount: 18, actualWeight: '3800', chargeableWeight: '3800',
        customerInvoiceNumber: 'KE-INV-310', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '15500', status: 'IN_TRANSIT', createdById: owner.id
      }
    });
    const tripActive = await db.trip.create({
      data: {
        companyId: company.id, branchId: mdu.id, tripNumber: 'TRP/MDU/2026-27/0002', tripType: 'PTL', serviceMode: 'OWNED',
        vehicleId: vehOwned1.id, driverId: drvMuthu.id, originCity: 'Madurai', originAddress: 'Mattuthavani Hub', destinationCity: 'Bengaluru', destinationAddress: 'Peenya Hub',
        plannedDepartureAt: new Date(Date.now() - 18 * 3600_000), plannedArrivalAt: new Date(Date.now() + 6 * 3600_000),
        actualDepartureAt: new Date(Date.now() - 17 * 3600_000), plannedWeightKg: '8000', loadedWeightKg: '8000', status: 'IN_TRANSIT', createdById: owner.id
      }
    });
    await db.tripConsignment.createMany({
      data: [
        { companyId: company.id, tripId: tripActive.id, consignmentId: cnPtl1.id, plannedPackages: 25, plannedWeightKg: '4200', loadedPackages: 25, loadedWeightKg: '4200', status: 'IN_TRANSIT' },
        { companyId: company.id, tripId: tripActive.id, consignmentId: cnPtl2.id, plannedPackages: 18, plannedWeightKg: '3800', loadedPackages: 18, loadedWeightKg: '3800', status: 'IN_TRANSIT' }
      ]
    });
    await db.trackingEvent.createMany({
      data: [
        { companyId: company.id, tripId: tripActive.id, reportedAt: new Date(Date.now() - 14 * 3600_000), location: 'Dindigul NH-44 Toll', status: 'IN_TRANSIT', source: 'MANUAL', remarks: 'Departed Madurai hub on schedule' },
        { companyId: company.id, tripId: tripActive.id, driverId: drvMuthu.id, reportedAt: new Date(Date.now() - 20 * 60_000), location: 'Krishnagiri NH-44 Highway', latitude: '12.5186', longitude: '78.2137', accuracyMeters: '11.5', speedKmh: '56', status: 'IN_TRANSIT', source: 'DRIVER_APP_GPS', isGpsVerified: true }
      ]
    });

    // 12. Finance: Cash/Bank, Balanced Ledger Accounts, Finalized Invoice, Partial Payment Report, Driver Advance & Expense
    await db.cashBankAccount.create({
      data: { companyId: company.id, branchId: mdu.id, code: 'SBI-MDU-CA', name: 'SBI Madurai Current Account', accountType: 'BANK', openingBalance: '250000' }
    });
    const inv1 = await db.freightInvoice.create({
      data: {
        companyId: company.id, branchId: mdu.id, invoiceNumber: 'INV/MDU/2026-27/0001', customerId: pandian.id,
        invoiceDate: new Date(Date.now() - 2 * 86400_000), dueDate: new Date(Date.now() + 28 * 86400_000),
        taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12', sacCode: '996511', placeOfSupply: 'Tamil Nadu (33)',
        supplierGstin: company.gstin, customerGstin: pandian.gstin, subtotalAmount: '34000', taxableAmount: '34000',
        taxAmount: '4080', totalAmount: '38080', paidAmount: '20000', balanceAmount: '18080', status: 'PARTIALLY_PAID',
        finalizedAt: new Date(Date.now() - 2 * 86400_000), createdById: owner.id,
        customerSnapshot: { code: pandian.code, legalName: pandian.legalName, displayName: pandian.displayName, gstin: pandian.gstin },
        lines: { create: [{ bookingId: bDone.id, consignmentId: cnDone.id, tripId: tripDone.id, lrNumber: lrDone.lrNumber, description: 'Freight Madurai -> Chennai (FTL)', baseFreight: '34000', lineTotal: '34000' }] }
      }
    });
    await db.customerPaymentReport.create({
      data: {
        companyId: company.id, customerId: pandian.id, invoiceId: inv1.id, amount: '18080',
        paymentDate: new Date(), paymentMethod: 'NEFT_RTGS', paymentReference: 'SBINR20261225000881',
        bankOrUpiInfo: 'SBI NEFT balance settlement', status: 'PENDING_VERIFICATION', submittedByUserId: owner.id
      }
    });
    await db.driverAdvance.create({
      data: {
        companyId: company.id, branchId: mdu.id, advanceNumber: 'ADV/MDU/2026-27/0001', tripId: tripActive.id, driverId: drvMuthu.id,
        requestedAmount: '8000', approvedAmount: '8000', disbursedAmount: '8000', paymentMethod: 'UPI', status: 'DISBURSED',
        disbursedAt: new Date(Date.now() - 18 * 3600_000), createdById: owner.id
      }
    });
    await db.tripExpense.create({
      data: {
        companyId: company.id, branchId: mdu.id, expenseNumber: 'EXP/MDU/2026-27/0001', tripId: tripActive.id, vehicleId: vehOwned1.id, driverId: drvMuthu.id,
        category: 'DIESEL', paidBy: 'DRIVER', expenseDate: new Date(Date.now() - 12 * 3600_000), quantity: '65', unitPrice: '94.50', totalAmount: '6142.50',
        fuelStation: 'IndianOil Karur Bypass', odometerReading: 94380, receiptRef: 'IOC-KRR-8821', status: 'APPROVED', approvedById: owner.id, approvedAt: new Date()
      }
    });

    // 13. Maintenance Work Order & Support Ticket
    const workshop = await db.workshop.create({
      data: { companyId: company.id, branchId: mdu.id, code: 'WS-MDU-01', name: 'Madurai Ashok Leyland Service Point', phone: '9842177001', address: 'Mattuthavani Bypass, Madurai' }
    });
    await db.maintenanceWorkOrder.create({
      data: {
        companyId: company.id, branchId: mdu.id, workOrderNumber: 'MWO/MDU/2026-27/0001', vehicleId: vehMaint.id, workshopId: workshop.id,
        maintenanceType: 'PREVENTIVE', priority: 'HIGH', status: 'IN_PROGRESS', problemDescription: 'Clutch plate & brake liner replacement before highway allocation',
        estimatedCost: '18500', blocksAllocation: true, createdById: owner.id
      }
    });
    await db.customerSupportTicket.create({
      data: {
        companyId: company.id, branchId: mdu.id, customerId: pandian.id, ticketNumber: 'TKT/MDU/2026-27/0001',
        category: 'SHIPMENT_DELAY', priority: 'MEDIUM', subject: 'ETA check for Bengaluru PTL consignment',
        consignmentId: cnPtl1.id, status: 'IN_PROGRESS', createdByUserId: owner.id,
        messages: {
          create: [
            { senderUserId: owner.id, senderType: 'CUSTOMER', isInternalNote: false, body: 'Could you confirm expected arrival time at Peenya Phase 2?' },
            { senderUserId: owner.id, senderType: 'TRANSPORTER', isInternalNote: true, body: 'Internal note: driver cleared Krishnagiri toll; on track for morning unload.' },
            { senderUserId: owner.id, senderType: 'TRANSPORTER', isInternalNote: false, body: 'Vehicle TN58VA1001 is crossing Krishnagiri NH-44 and is on schedule for Peenya delivery.' }
          ]
        }
      }
    });

    // 14. Advance DocumentSequence counters past seeded demo numbers so new operational records never collide
    const fy = '2026-27';
    const seqTypes: Array<[string, string]> = [
      ['ENQUIRY', 'ENQ'], ['QUOTATION', 'QTN'], ['BOOKING', 'BKG'], ['CONSIGNMENT', 'CN'], ['LR', 'LR'],
      ['TRIP', 'TRP'], ['DELIVERY', 'DEL'], ['INVOICE', 'INV'], ['ADVANCE', 'ADV'], ['EXPENSE', 'EXP'],
      ['WORK_ORDER', 'MWO'], ['SUPPORT_TICKET', 'TKT']
    ];
    await db.documentSequence.createMany({
      data: [mdu, chn, cbe].flatMap(br => seqTypes.map(([docType, prefix]) => ({
        companyId: company.id, branchId: br.id, branchKey: br.id, docType, financialYear: fy, prefix, padding: 4, nextNumber: 10
      }))),
      skipDuplicates: true
    });

    console.log('Seeded Madurai Regional Demo Company: Vaigai Roadlines Pvt Ltd (Demo)');
    console.log('Owner: owner@vaigai-demo.test | Driver: driver.muthu@vaigai-demo.test | Customer Admin: cust.admin@pandian-demo.test');
    console.log(`Customers: ${pandian.displayName}, ${kongu.displayName}, ${kaveri.displayName} | Active Trips: ${tripActive.tripNumber}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
