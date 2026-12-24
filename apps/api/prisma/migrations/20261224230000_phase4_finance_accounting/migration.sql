-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "expenseId" TEXT,
ADD COLUMN     "vendorBillId" TEXT;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "financialClosedAt" TIMESTAMP(3),
ADD COLUMN     "financialClosedById" TEXT,
ADD COLUMN     "financialClosureNotes" TEXT,
ADD COLUMN     "ptlAllocationMethod" TEXT NOT NULL DEFAULT 'WEIGHT';

-- CreateTable
CREATE TABLE "CashBankAccount" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountType" TEXT NOT NULL,
    "bankName" TEXT,
    "accountNumber" TEXT,
    "ifscCode" TEXT,
    "ledgerAccountCode" TEXT NOT NULL DEFAULT '1100',
    "openingBalance" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "currentBalance" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CashBankAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerAccount" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountType" TEXT NOT NULL,
    "externalMappingCode" TEXT,
    "system" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LedgerAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialPeriod" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "lockedById" TEXT,
    "lockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancialPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalEntry" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "entryNumber" TEXT NOT NULL,
    "entryDate" TIMESTAMP(3) NOT NULL,
    "periodId" TEXT,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "postingKey" TEXT NOT NULL,
    "narration" TEXT NOT NULL,
    "totalDebit" DECIMAL(16,2) NOT NULL,
    "totalCredit" DECIMAL(16,2) NOT NULL,
    "isReversal" BOOLEAN NOT NULL DEFAULT false,
    "reversesEntryId" TEXT,
    "postedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JournalEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalLine" (
    "id" TEXT NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "ledgerAccountId" TEXT NOT NULL,
    "branchId" TEXT,
    "tripId" TEXT,
    "partyType" TEXT,
    "partyId" TEXT,
    "debit" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "description" TEXT,

    CONSTRAINT "JournalLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TripExpense" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "expenseNumber" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "vehicleId" TEXT,
    "driverId" TEXT,
    "transporterId" TEXT,
    "consignmentId" TEXT,
    "category" TEXT NOT NULL,
    "isFuel" BOOLEAN NOT NULL DEFAULT false,
    "isEstimate" BOOLEAN NOT NULL DEFAULT false,
    "expenseDate" TIMESTAMP(3) NOT NULL,
    "paidBy" TEXT NOT NULL,
    "cashBankAccountId" TEXT,
    "paymentMethod" TEXT NOT NULL DEFAULT 'CASH',
    "quantity" DECIMAL(12,3),
    "unit" TEXT,
    "unitPrice" DECIMAL(14,4),
    "taxAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL(16,2) NOT NULL,
    "supplierName" TEXT,
    "fuelStation" TEXT,
    "odometerReading" INTEGER,
    "receiptRef" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "reversalReason" TEXT,
    "reversesExpenseId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TripExpense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DriverAdvance" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "advanceNumber" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "requestedAmount" DECIMAL(16,2) NOT NULL,
    "approvedAmount" DECIMAL(16,2),
    "disbursedAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "paymentMethod" TEXT NOT NULL DEFAULT 'CASH',
    "cashBankAccountId" TEXT,
    "paymentDate" TIMESTAMP(3),
    "paymentRef" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "createdById" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "disbursedById" TEXT,
    "disbursedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "reversalReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriverAdvance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DriverSettlement" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "settlementNumber" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "totalAdvancesDisbursed" DECIMAL(16,2) NOT NULL,
    "totalApprovedExpenses" DECIMAL(16,2) NOT NULL,
    "netBalance" DECIMAL(16,2) NOT NULL,
    "settledAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "outstandingBalance" DECIMAL(16,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "disputeNotes" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriverSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DriverSettlementTransaction" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "transactionType" TEXT NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "cashBankAccountId" TEXT,
    "paymentRef" TEXT,
    "transactionDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DriverSettlementTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VehicleHireAgreement" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "agreementNumber" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "transporterId" TEXT NOT NULL,
    "vehicleId" TEXT,
    "rateCardId" TEXT,
    "contractId" TEXT,
    "pricingMethod" TEXT NOT NULL DEFAULT 'FIXED_TRIP',
    "baseHireAmount" DECIMAL(16,2) NOT NULL,
    "additionalCharges" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "detentionAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "extraCharges" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "discountAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "deductionAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "deductionReason" TEXT,
    "agreedTotal" DECIMAL(16,2) NOT NULL,
    "paymentTerms" TEXT,
    "rateSnapshot" JSONB NOT NULL DEFAULT '{}',
    "amendments" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VehicleHireAgreement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VendorBill" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "billNumber" TEXT NOT NULL,
    "vendorInvoiceNumber" TEXT NOT NULL,
    "transporterId" TEXT NOT NULL,
    "billDate" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "subtotalAmount" DECIMAL(16,2) NOT NULL,
    "taxRatePct" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "tdsRatePct" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "tdsAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "netPayable" DECIMAL(16,2) NOT NULL,
    "paidAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "balanceAmount" DECIMAL(16,2) NOT NULL,
    "paymentTerms" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "disputeReason" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VendorBill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VendorBillLine" (
    "id" TEXT NOT NULL,
    "vendorBillId" TEXT NOT NULL,
    "tripId" TEXT,
    "hireAgreementId" TEXT,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,

    CONSTRAINT "VendorBillLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FreightInvoice" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "invoiceType" TEXT NOT NULL DEFAULT 'TAX_INVOICE',
    "billingScope" TEXT NOT NULL DEFAULT 'BOOKING',
    "customerId" TEXT NOT NULL,
    "originalInvoiceId" TEXT,
    "invoiceDate" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "freightPaymentMode" TEXT,
    "taxProfileCode" TEXT,
    "taxTreatment" TEXT NOT NULL DEFAULT 'FORWARD_CHARGE',
    "taxRatePct" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "sacCode" TEXT,
    "placeOfSupply" TEXT,
    "supplierGstin" TEXT,
    "customerGstin" TEXT,
    "subtotalAmount" DECIMAL(16,2) NOT NULL,
    "discountAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "taxableAmount" DECIMAL(16,2) NOT NULL,
    "taxAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "advanceApplied" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL(16,2) NOT NULL,
    "paidAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "balanceAmount" DECIMAL(16,2) NOT NULL,
    "taxSnapshot" JSONB NOT NULL DEFAULT '{}',
    "customerSnapshot" JSONB NOT NULL DEFAULT '{}',
    "bankDetailsSnapshot" JSONB NOT NULL DEFAULT '{}',
    "eInvoiceStatus" TEXT NOT NULL DEFAULT 'NOT_APPLICABLE',
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "cancellationReason" TEXT,
    "createdById" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "finalizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FreightInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FreightInvoiceLine" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "bookingId" TEXT,
    "consignmentId" TEXT,
    "tripId" TEXT,
    "lrNumber" TEXT,
    "description" TEXT NOT NULL,
    "baseFreight" DECIMAL(16,2) NOT NULL,
    "additionalCharges" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "discountAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "lineTotal" DECIMAL(16,2) NOT NULL,

    CONSTRAINT "FreightInvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentTransaction" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "voucherNumber" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "partyType" TEXT NOT NULL,
    "customerId" TEXT,
    "transporterId" TEXT,
    "driverId" TEXT,
    "cashBankAccountId" TEXT NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "paymentDate" TIMESTAMP(3) NOT NULL,
    "referenceNumber" TEXT,
    "amount" DECIMAL(16,2) NOT NULL,
    "allocatedAmount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "unappliedAmount" DECIMAL(16,2) NOT NULL,
    "clearanceStatus" TEXT NOT NULL DEFAULT 'RECORDED',
    "externalExecutionStatus" TEXT NOT NULL DEFAULT 'MANUAL_RECORDED',
    "approvalStatus" TEXT NOT NULL DEFAULT 'APPROVED',
    "notes" TEXT,
    "createdById" TEXT,
    "approvedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentAllocation" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "invoiceId" TEXT,
    "vendorBillId" TEXT,
    "amount" DECIMAL(16,2) NOT NULL,
    "allocatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CashBankAccount_companyId_active_idx" ON "CashBankAccount"("companyId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "CashBankAccount_companyId_code_key" ON "CashBankAccount"("companyId", "code");

-- CreateIndex
CREATE INDEX "LedgerAccount_companyId_accountType_idx" ON "LedgerAccount"("companyId", "accountType");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerAccount_companyId_code_key" ON "LedgerAccount"("companyId", "code");

-- CreateIndex
CREATE INDEX "FinancialPeriod_companyId_startDate_endDate_idx" ON "FinancialPeriod"("companyId", "startDate", "endDate");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialPeriod_companyId_name_key" ON "FinancialPeriod"("companyId", "name");

-- CreateIndex
CREATE INDEX "JournalEntry_companyId_entryDate_idx" ON "JournalEntry"("companyId", "entryDate");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_companyId_entryNumber_key" ON "JournalEntry"("companyId", "entryNumber");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_companyId_sourceType_sourceId_postingKey_key" ON "JournalEntry"("companyId", "sourceType", "sourceId", "postingKey");

-- CreateIndex
CREATE INDEX "JournalLine_ledgerAccountId_idx" ON "JournalLine"("ledgerAccountId");

-- CreateIndex
CREATE INDEX "JournalLine_tripId_idx" ON "JournalLine"("tripId");

-- CreateIndex
CREATE INDEX "TripExpense_companyId_tripId_status_idx" ON "TripExpense"("companyId", "tripId", "status");

-- CreateIndex
CREATE INDEX "TripExpense_companyId_isFuel_vehicleId_idx" ON "TripExpense"("companyId", "isFuel", "vehicleId");

-- CreateIndex
CREATE UNIQUE INDEX "TripExpense_companyId_expenseNumber_key" ON "TripExpense"("companyId", "expenseNumber");

-- CreateIndex
CREATE INDEX "DriverAdvance_companyId_tripId_driverId_idx" ON "DriverAdvance"("companyId", "tripId", "driverId");

-- CreateIndex
CREATE INDEX "DriverAdvance_companyId_status_idx" ON "DriverAdvance"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DriverAdvance_companyId_advanceNumber_key" ON "DriverAdvance"("companyId", "advanceNumber");

-- CreateIndex
CREATE INDEX "DriverSettlement_companyId_driverId_status_idx" ON "DriverSettlement"("companyId", "driverId", "status");

-- CreateIndex
CREATE INDEX "DriverSettlement_companyId_tripId_idx" ON "DriverSettlement"("companyId", "tripId");

-- CreateIndex
CREATE UNIQUE INDEX "DriverSettlement_companyId_settlementNumber_key" ON "DriverSettlement"("companyId", "settlementNumber");

-- CreateIndex
CREATE UNIQUE INDEX "VehicleHireAgreement_tripId_key" ON "VehicleHireAgreement"("tripId");

-- CreateIndex
CREATE INDEX "VehicleHireAgreement_companyId_transporterId_status_idx" ON "VehicleHireAgreement"("companyId", "transporterId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "VehicleHireAgreement_companyId_agreementNumber_key" ON "VehicleHireAgreement"("companyId", "agreementNumber");

-- CreateIndex
CREATE INDEX "VendorBill_companyId_transporterId_status_idx" ON "VendorBill"("companyId", "transporterId", "status");

-- CreateIndex
CREATE INDEX "VendorBill_companyId_dueDate_idx" ON "VendorBill"("companyId", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "VendorBill_companyId_billNumber_key" ON "VendorBill"("companyId", "billNumber");

-- CreateIndex
CREATE UNIQUE INDEX "VendorBill_companyId_transporterId_vendorInvoiceNumber_key" ON "VendorBill"("companyId", "transporterId", "vendorInvoiceNumber");

-- CreateIndex
CREATE INDEX "VendorBillLine_hireAgreementId_idx" ON "VendorBillLine"("hireAgreementId");

-- CreateIndex
CREATE INDEX "VendorBillLine_tripId_idx" ON "VendorBillLine"("tripId");

-- CreateIndex
CREATE INDEX "FreightInvoice_companyId_customerId_status_idx" ON "FreightInvoice"("companyId", "customerId", "status");

-- CreateIndex
CREATE INDEX "FreightInvoice_companyId_dueDate_idx" ON "FreightInvoice"("companyId", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "FreightInvoice_companyId_invoiceNumber_key" ON "FreightInvoice"("companyId", "invoiceNumber");

-- CreateIndex
CREATE INDEX "FreightInvoiceLine_bookingId_idx" ON "FreightInvoiceLine"("bookingId");

-- CreateIndex
CREATE INDEX "FreightInvoiceLine_consignmentId_idx" ON "FreightInvoiceLine"("consignmentId");

-- CreateIndex
CREATE INDEX "FreightInvoiceLine_tripId_idx" ON "FreightInvoiceLine"("tripId");

-- CreateIndex
CREATE INDEX "PaymentTransaction_companyId_direction_partyType_idx" ON "PaymentTransaction"("companyId", "direction", "partyType");

-- CreateIndex
CREATE INDEX "PaymentTransaction_companyId_customerId_idx" ON "PaymentTransaction"("companyId", "customerId");

-- CreateIndex
CREATE INDEX "PaymentTransaction_companyId_transporterId_idx" ON "PaymentTransaction"("companyId", "transporterId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentTransaction_companyId_voucherNumber_key" ON "PaymentTransaction"("companyId", "voucherNumber");

-- CreateIndex
CREATE INDEX "PaymentAllocation_invoiceId_idx" ON "PaymentAllocation"("invoiceId");

-- CreateIndex
CREATE INDEX "PaymentAllocation_vendorBillId_idx" ON "PaymentAllocation"("vendorBillId");

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "TripExpense"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_vendorBillId_fkey" FOREIGN KEY ("vendorBillId") REFERENCES "VendorBill"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashBankAccount" ADD CONSTRAINT "CashBankAccount_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashBankAccount" ADD CONSTRAINT "CashBankAccount_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerAccount" ADD CONSTRAINT "LedgerAccount_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialPeriod" ADD CONSTRAINT "FinancialPeriod_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "FinancialPeriod"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_ledgerAccountId_fkey" FOREIGN KEY ("ledgerAccountId") REFERENCES "LedgerAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripExpense" ADD CONSTRAINT "TripExpense_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripExpense" ADD CONSTRAINT "TripExpense_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripExpense" ADD CONSTRAINT "TripExpense_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripExpense" ADD CONSTRAINT "TripExpense_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripExpense" ADD CONSTRAINT "TripExpense_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripExpense" ADD CONSTRAINT "TripExpense_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "Transporter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripExpense" ADD CONSTRAINT "TripExpense_cashBankAccountId_fkey" FOREIGN KEY ("cashBankAccountId") REFERENCES "CashBankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverAdvance" ADD CONSTRAINT "DriverAdvance_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverAdvance" ADD CONSTRAINT "DriverAdvance_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverAdvance" ADD CONSTRAINT "DriverAdvance_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverAdvance" ADD CONSTRAINT "DriverAdvance_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverAdvance" ADD CONSTRAINT "DriverAdvance_cashBankAccountId_fkey" FOREIGN KEY ("cashBankAccountId") REFERENCES "CashBankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverSettlement" ADD CONSTRAINT "DriverSettlement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverSettlement" ADD CONSTRAINT "DriverSettlement_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverSettlement" ADD CONSTRAINT "DriverSettlement_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverSettlement" ADD CONSTRAINT "DriverSettlement_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverSettlementTransaction" ADD CONSTRAINT "DriverSettlementTransaction_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "DriverSettlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehicleHireAgreement" ADD CONSTRAINT "VehicleHireAgreement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehicleHireAgreement" ADD CONSTRAINT "VehicleHireAgreement_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehicleHireAgreement" ADD CONSTRAINT "VehicleHireAgreement_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "Transporter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehicleHireAgreement" ADD CONSTRAINT "VehicleHireAgreement_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorBill" ADD CONSTRAINT "VendorBill_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorBill" ADD CONSTRAINT "VendorBill_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorBill" ADD CONSTRAINT "VendorBill_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "Transporter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorBillLine" ADD CONSTRAINT "VendorBillLine_vendorBillId_fkey" FOREIGN KEY ("vendorBillId") REFERENCES "VendorBill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorBillLine" ADD CONSTRAINT "VendorBillLine_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorBillLine" ADD CONSTRAINT "VendorBillLine_hireAgreementId_fkey" FOREIGN KEY ("hireAgreementId") REFERENCES "VehicleHireAgreement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightInvoice" ADD CONSTRAINT "FreightInvoice_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightInvoice" ADD CONSTRAINT "FreightInvoice_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightInvoice" ADD CONSTRAINT "FreightInvoice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightInvoiceLine" ADD CONSTRAINT "FreightInvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "FreightInvoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FreightInvoiceLine" ADD CONSTRAINT "FreightInvoiceLine_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "Transporter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_cashBankAccountId_fkey" FOREIGN KEY ("cashBankAccountId") REFERENCES "CashBankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PaymentTransaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "FreightInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_vendorBillId_fkey" FOREIGN KEY ("vendorBillId") REFERENCES "VendorBill"("id") ON DELETE SET NULL ON UPDATE CASCADE;

