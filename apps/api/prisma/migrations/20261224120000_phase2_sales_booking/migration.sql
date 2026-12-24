-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "DocumentSequence" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT,
    "branchKey" TEXT NOT NULL DEFAULT 'COMPANY',
    "docType" TEXT NOT NULL,
    "financialYear" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "suffix" TEXT,
    "padding" INTEGER NOT NULL DEFAULT 4,
    "nextNumber" INTEGER NOT NULL DEFAULT 1,
    "terminology" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentSequence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Enquiry" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "enquiryNumber" TEXT NOT NULL,
    "customerId" TEXT,
    "customerName" TEXT NOT NULL,
    "contactPerson" TEXT NOT NULL,
    "contactPhone" TEXT,
    "contactEmail" TEXT,
    "enquiryDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "assignedToId" TEXT,
    "pickupAddress" TEXT NOT NULL,
    "pickupCity" TEXT NOT NULL,
    "pickupState" TEXT,
    "pickupPinCode" TEXT,
    "deliveryAddress" TEXT NOT NULL,
    "deliveryCity" TEXT NOT NULL,
    "deliveryState" TEXT,
    "deliveryPinCode" TEXT,
    "routeCode" TEXT,
    "expectedPickupDate" TIMESTAMP(3),
    "expectedDeliveryDate" TIMESTAMP(3),
    "pickupWindowStart" TEXT,
    "pickupWindowEnd" TEXT,
    "deliveryWindowStart" TEXT,
    "deliveryWindowEnd" TEXT,
    "serviceType" TEXT NOT NULL,
    "loadType" TEXT NOT NULL,
    "goodsCategory" TEXT,
    "cargoDescription" TEXT NOT NULL,
    "totalPackages" INTEGER NOT NULL DEFAULT 1,
    "actualWeight" DECIMAL(12,3) NOT NULL,
    "chargeableWeight" DECIMAL(12,3) NOT NULL,
    "dimensions" TEXT,
    "requiredVehicleType" TEXT,
    "specialHandling" TEXT,
    "customerNotes" TEXT,
    "followUpDate" TIMESTAMP(3),
    "followUpNotes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "rejectionReason" TEXT,
    "cancellationReason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Enquiry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EnquiryItem" (
    "id" TEXT NOT NULL,
    "enquiryId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "goodsCategory" TEXT,
    "packagingType" TEXT,
    "packageCount" INTEGER NOT NULL DEFAULT 1,
    "actualWeight" DECIMAL(12,3) NOT NULL,
    "chargeableWeight" DECIMAL(12,3) NOT NULL,
    "dimensions" TEXT,
    "declaredValue" DECIMAL(16,2),
    "specialHandling" TEXT,

    CONSTRAINT "EnquiryItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FreightRateCard" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rateScope" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "customerId" TEXT,
    "transporterId" TEXT,
    "originCity" TEXT NOT NULL,
    "destinationCity" TEXT NOT NULL,
    "routeCode" TEXT,
    "vehicleCategory" TEXT,
    "serviceType" TEXT NOT NULL DEFAULT 'ALL',
    "pricingMethod" TEXT NOT NULL,
    "baseRate" DECIMAL(14,4) NOT NULL,
    "minimumFreight" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "minimumChargeableWeight" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "additionalStopCharge" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "loadingCharge" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "unloadingCharge" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "detentionChargePerDay" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "fuelSurchargePct" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "tollCharge" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "handlingCharge" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "discountPct" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "otherCharges" JSONB NOT NULL DEFAULT '[]',
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "paymentTerms" TEXT,
    "billingConditions" TEXT,
    "approvalStatus" TEXT NOT NULL DEFAULT 'DRAFT',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FreightRateCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FreightRateRule" (
    "id" TEXT NOT NULL,
    "rateCardId" TEXT NOT NULL,
    "ruleType" TEXT NOT NULL,
    "minValue" DECIMAL(12,3) NOT NULL,
    "maxValue" DECIMAL(12,3),
    "rate" DECIMAL(14,4) NOT NULL,
    "isFlat" BOOLEAN NOT NULL DEFAULT false,
    "chargeName" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FreightRateRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FreightContract" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT,
    "contractNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "customerId" TEXT,
    "transporterId" TEXT,
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3) NOT NULL,
    "paymentTerms" TEXT,
    "billingConditions" TEXT,
    "approvalStatus" TEXT NOT NULL DEFAULT 'DRAFT',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FreightContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FreightContractVersion" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3) NOT NULL,
    "termsSnapshot" JSONB NOT NULL DEFAULT '{}',
    "rateCardIds" TEXT[],
    "rateRulesSnapshot" JSONB NOT NULL DEFAULT '[]',
    "changeNotes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FreightContractVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Quotation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "quotationNumber" TEXT NOT NULL,
    "enquiryId" TEXT,
    "customerId" TEXT NOT NULL,
    "contractId" TEXT,
    "rateCardId" TEXT,
    "purchaseRateCardId" TEXT,
    "versionNumber" INTEGER NOT NULL DEFAULT 1,
    "issueDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "originAddress" TEXT NOT NULL,
    "originCity" TEXT NOT NULL,
    "destinationAddress" TEXT NOT NULL,
    "destinationCity" TEXT NOT NULL,
    "serviceType" TEXT NOT NULL,
    "loadType" TEXT NOT NULL,
    "requiredVehicleType" TEXT,
    "distanceKm" DECIMAL(10,2),
    "stopsCount" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "baseFreight" DECIMAL(16,2) NOT NULL,
    "additionalChargesTotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "discountAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "taxableAmount" DECIMAL(16,2) NOT NULL,
    "taxProfileCode" TEXT,
    "taxRatePct" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL(16,2) NOT NULL,
    "chargeBreakdown" JSONB NOT NULL DEFAULT '[]',
    "estimatedTransporterCost" DECIMAL(16,2),
    "estimatedDirectExpenses" DECIMAL(16,2),
    "estimatedGrossProfit" DECIMAL(16,2),
    "estimatedMarginPct" DECIMAL(6,2),
    "hasPricingOverride" BOOLEAN NOT NULL DEFAULT false,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "approvalReason" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "paymentTerms" TEXT,
    "operationalConditions" TEXT,
    "signatoryName" TEXT,
    "signatoryDesignation" TEXT,
    "customerSnapshot" JSONB NOT NULL DEFAULT '{}',
    "rateSnapshot" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "rejectionReason" TEXT,
    "cancellationReason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Quotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuotationItem" (
    "id" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "goodsCategory" TEXT,
    "packagingType" TEXT,
    "packageCount" INTEGER NOT NULL DEFAULT 1,
    "actualWeight" DECIMAL(12,3) NOT NULL,
    "chargeableWeight" DECIMAL(12,3) NOT NULL,
    "dimensions" TEXT,
    "declaredValue" DECIMAL(16,2),

    CONSTRAINT "QuotationItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuotationVersion" (
    "id" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "changeSummary" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuotationVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuotationShareLog" (
    "id" TEXT NOT NULL,
    "quotationId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "deliveryStatus" TEXT NOT NULL DEFAULT 'RECORDED_EXTERNALLY',
    "notes" TEXT,
    "sharedById" TEXT,
    "sharedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuotationShareLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Booking" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "bookingNumber" TEXT NOT NULL,
    "bookingDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "customerId" TEXT NOT NULL,
    "quotationId" TEXT,
    "contractId" TEXT,
    "rateCardId" TEXT,
    "customerPoNumber" TEXT,
    "transportMode" TEXT NOT NULL DEFAULT 'ROAD',
    "serviceCategory" TEXT NOT NULL,
    "loadType" TEXT NOT NULL,
    "pickupAddress" TEXT NOT NULL,
    "pickupCity" TEXT NOT NULL,
    "pickupState" TEXT,
    "pickupPinCode" TEXT,
    "pickupContactName" TEXT,
    "pickupContactPhone" TEXT,
    "deliveryAddress" TEXT NOT NULL,
    "deliveryCity" TEXT NOT NULL,
    "deliveryState" TEXT,
    "deliveryPinCode" TEXT,
    "deliveryContactName" TEXT,
    "deliveryContactPhone" TEXT,
    "requestedVehicleType" TEXT,
    "scheduledPickupDate" TIMESTAMP(3),
    "expectedDeliveryDate" TIMESTAMP(3),
    "totalPackages" INTEGER NOT NULL DEFAULT 1,
    "actualWeight" DECIMAL(12,3) NOT NULL,
    "chargeableWeight" DECIMAL(12,3) NOT NULL,
    "baseFreight" DECIMAL(16,2) NOT NULL,
    "additionalChargesTotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "discountAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "totalFreight" DECIMAL(16,2) NOT NULL,
    "paymentTerms" TEXT,
    "specialInstructions" TEXT,
    "creditCheckStatus" TEXT NOT NULL DEFAULT 'NOT_APPLICABLE',
    "creditWarningNote" TEXT,
    "customerSnapshot" JSONB NOT NULL DEFAULT '{}',
    "rateSnapshot" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "readyForDispatch" BOOLEAN NOT NULL DEFAULT false,
    "holdReason" TEXT,
    "cancellationReason" TEXT,
    "amendmentCount" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "confirmedById" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Booking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingCharge" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "chargeType" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "isTaxable" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "BookingCharge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Consignment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "consignmentNumber" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "consignorName" TEXT NOT NULL,
    "consignorPhone" TEXT,
    "consignorGstin" TEXT,
    "consignorAddress" TEXT NOT NULL,
    "consigneeName" TEXT NOT NULL,
    "consigneePhone" TEXT,
    "consigneeGstin" TEXT,
    "consigneeAddress" TEXT NOT NULL,
    "originCity" TEXT NOT NULL,
    "originAddress" TEXT NOT NULL,
    "destinationCity" TEXT NOT NULL,
    "destinationAddress" TEXT NOT NULL,
    "goodsDescription" TEXT NOT NULL,
    "packagingType" TEXT,
    "packageCount" INTEGER NOT NULL DEFAULT 1,
    "actualWeight" DECIMAL(12,3) NOT NULL,
    "chargeableWeight" DECIMAL(12,3) NOT NULL,
    "declaredValue" DECIMAL(16,2),
    "customerInvoiceNumber" TEXT,
    "customerInvoiceDate" TIMESTAMP(3),
    "ewayBillNumber" TEXT,
    "ewayBillExpiry" TIMESTAMP(3),
    "freightPaymentMode" TEXT NOT NULL,
    "freightAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "handlingInstructions" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "tripId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Consignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsignmentItem" (
    "id" TEXT NOT NULL,
    "consignmentId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "goodsCategory" TEXT,
    "packagingType" TEXT,
    "packageCount" INTEGER NOT NULL DEFAULT 1,
    "actualWeight" DECIMAL(12,3) NOT NULL,
    "chargeableWeight" DECIMAL(12,3) NOT NULL,
    "declaredValue" DECIMAL(16,2),
    "invoiceNumber" TEXT,
    "ewayBillNumber" TEXT,

    CONSTRAINT "ConsignmentItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LorryReceipt" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "lrNumber" TEXT NOT NULL,
    "terminology" TEXT NOT NULL DEFAULT 'LR',
    "lrDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consignmentId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "freightPaymentMode" TEXT NOT NULL,
    "vehicleNumber" TEXT,
    "driverName" TEXT,
    "driverPhone" TEXT,
    "documentSnapshot" JSONB NOT NULL DEFAULT '{}',
    "copyTypes" TEXT[] DEFAULT ARRAY['CONSIGNOR', 'CONSIGNEE', 'TRANSPORTER', 'DRIVER']::TEXT[],
    "amendmentReason" TEXT,
    "cancellationReason" TEXT,
    "issuedById" TEXT,
    "issuedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LorryReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LorryReceiptVersion" (
    "id" TEXT NOT NULL,
    "lorryReceiptId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LorryReceiptVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecordActivity" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT,
    "note" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "actorId" TEXT,
    "actorName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecordActivity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DocumentSequence_companyId_docType_active_idx" ON "DocumentSequence"("companyId", "docType", "active");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentSequence_companyId_branchKey_docType_financialYear_key" ON "DocumentSequence"("companyId", "branchKey", "docType", "financialYear");

-- CreateIndex
CREATE INDEX "Enquiry_companyId_branchId_status_idx" ON "Enquiry"("companyId", "branchId", "status");

-- CreateIndex
CREATE INDEX "Enquiry_companyId_enquiryDate_idx" ON "Enquiry"("companyId", "enquiryDate");

-- CreateIndex
CREATE INDEX "Enquiry_companyId_followUpDate_idx" ON "Enquiry"("companyId", "followUpDate");

-- CreateIndex
CREATE UNIQUE INDEX "Enquiry_companyId_enquiryNumber_key" ON "Enquiry"("companyId", "enquiryNumber");

-- CreateIndex
CREATE INDEX "FreightRateCard_companyId_side_active_idx" ON "FreightRateCard"("companyId", "side", "active");

-- CreateIndex
CREATE INDEX "FreightRateCard_companyId_originCity_destinationCity_idx" ON "FreightRateCard"("companyId", "originCity", "destinationCity");

-- CreateIndex
CREATE UNIQUE INDEX "FreightRateCard_companyId_code_key" ON "FreightRateCard"("companyId", "code");

-- CreateIndex
CREATE INDEX "FreightRateRule_rateCardId_sortOrder_idx" ON "FreightRateRule"("rateCardId", "sortOrder");

-- CreateIndex
CREATE INDEX "FreightContract_companyId_side_active_idx" ON "FreightContract"("companyId", "side", "active");

-- CreateIndex
CREATE UNIQUE INDEX "FreightContract_companyId_contractNumber_key" ON "FreightContract"("companyId", "contractNumber");

-- CreateIndex
CREATE UNIQUE INDEX "FreightContractVersion_contractId_versionNumber_key" ON "FreightContractVersion"("contractId", "versionNumber");

-- CreateIndex
CREATE INDEX "Quotation_companyId_branchId_status_idx" ON "Quotation"("companyId", "branchId", "status");

-- CreateIndex
CREATE INDEX "Quotation_companyId_customerId_idx" ON "Quotation"("companyId", "customerId");

-- CreateIndex
CREATE UNIQUE INDEX "Quotation_companyId_quotationNumber_key" ON "Quotation"("companyId", "quotationNumber");

-- CreateIndex
CREATE UNIQUE INDEX "QuotationVersion_quotationId_versionNumber_key" ON "QuotationVersion"("quotationId", "versionNumber");

-- CreateIndex
CREATE INDEX "QuotationShareLog_quotationId_sharedAt_idx" ON "QuotationShareLog"("quotationId", "sharedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Booking_quotationId_key" ON "Booking"("quotationId");

-- CreateIndex
CREATE INDEX "Booking_companyId_branchId_status_idx" ON "Booking"("companyId", "branchId", "status");

-- CreateIndex
CREATE INDEX "Booking_companyId_readyForDispatch_idx" ON "Booking"("companyId", "readyForDispatch");

-- CreateIndex
CREATE UNIQUE INDEX "Booking_companyId_bookingNumber_key" ON "Booking"("companyId", "bookingNumber");

-- CreateIndex
CREATE INDEX "Consignment_companyId_branchId_status_idx" ON "Consignment"("companyId", "branchId", "status");

-- CreateIndex
CREATE INDEX "Consignment_companyId_bookingId_idx" ON "Consignment"("companyId", "bookingId");

-- CreateIndex
CREATE INDEX "Consignment_companyId_customerId_idx" ON "Consignment"("companyId", "customerId");

-- CreateIndex
CREATE UNIQUE INDEX "Consignment_companyId_consignmentNumber_key" ON "Consignment"("companyId", "consignmentNumber");

-- CreateIndex
CREATE INDEX "LorryReceipt_companyId_branchId_status_idx" ON "LorryReceipt"("companyId", "branchId", "status");

-- CreateIndex
CREATE INDEX "LorryReceipt_companyId_consignmentId_idx" ON "LorryReceipt"("companyId", "consignmentId");

-- CreateIndex
CREATE UNIQUE INDEX "LorryReceipt_companyId_lrNumber_key" ON "LorryReceipt"("companyId", "lrNumber");

-- CreateIndex
CREATE UNIQUE INDEX "LorryReceiptVersion_lorryReceiptId_versionNumber_key" ON "LorryReceiptVersion"("lorryReceiptId", "versionNumber");

-- CreateIndex
CREATE INDEX "RecordActivity_companyId_entityType_entityId_createdAt_idx" ON "RecordActivity"("companyId", "entityType", "entityId", "createdAt");

-- AddForeignKey
ALTER TABLE "DocumentSequence" ADD CONSTRAINT "DocumentSequence_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentSequence" ADD CONSTRAINT "DocumentSequence_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enquiry" ADD CONSTRAINT "Enquiry_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enquiry" ADD CONSTRAINT "Enquiry_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enquiry" ADD CONSTRAINT "Enquiry_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enquiry" ADD CONSTRAINT "Enquiry_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnquiryItem" ADD CONSTRAINT "EnquiryItem_enquiryId_fkey" FOREIGN KEY ("enquiryId") REFERENCES "Enquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightRateCard" ADD CONSTRAINT "FreightRateCard_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightRateCard" ADD CONSTRAINT "FreightRateCard_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightRateCard" ADD CONSTRAINT "FreightRateCard_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightRateCard" ADD CONSTRAINT "FreightRateCard_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "Transporter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightRateRule" ADD CONSTRAINT "FreightRateRule_rateCardId_fkey" FOREIGN KEY ("rateCardId") REFERENCES "FreightRateCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightContract" ADD CONSTRAINT "FreightContract_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightContract" ADD CONSTRAINT "FreightContract_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightContract" ADD CONSTRAINT "FreightContract_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightContract" ADD CONSTRAINT "FreightContract_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "Transporter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightContractVersion" ADD CONSTRAINT "FreightContractVersion_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "FreightContract"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_enquiryId_fkey" FOREIGN KEY ("enquiryId") REFERENCES "Enquiry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quotation" ADD CONSTRAINT "Quotation_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "FreightContract"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationItem" ADD CONSTRAINT "QuotationItem_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationVersion" ADD CONSTRAINT "QuotationVersion_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationShareLog" ADD CONSTRAINT "QuotationShareLog_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "FreightContract"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingCharge" ADD CONSTRAINT "BookingCharge_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Consignment" ADD CONSTRAINT "Consignment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Consignment" ADD CONSTRAINT "Consignment_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Consignment" ADD CONSTRAINT "Consignment_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Consignment" ADD CONSTRAINT "Consignment_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsignmentItem" ADD CONSTRAINT "ConsignmentItem_consignmentId_fkey" FOREIGN KEY ("consignmentId") REFERENCES "Consignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LorryReceipt" ADD CONSTRAINT "LorryReceipt_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LorryReceipt" ADD CONSTRAINT "LorryReceipt_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LorryReceipt" ADD CONSTRAINT "LorryReceipt_consignmentId_fkey" FOREIGN KEY ("consignmentId") REFERENCES "Consignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LorryReceipt" ADD CONSTRAINT "LorryReceipt_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LorryReceiptVersion" ADD CONSTRAINT "LorryReceiptVersion_lorryReceiptId_fkey" FOREIGN KEY ("lorryReceiptId") REFERENCES "LorryReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecordActivity" ADD CONSTRAINT "RecordActivity_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
