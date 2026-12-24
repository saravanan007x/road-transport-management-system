-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "customerRejectionReason" TEXT,
ADD COLUMN     "customerRequestStatus" TEXT,
ADD COLUMN     "submittedByCustomerUserId" TEXT;

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "portalEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "portalVisibilityPolicy" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "Quotation" ADD COLUMN     "customerAcceptanceNote" TEXT,
ADD COLUMN     "customerAcceptedAt" TIMESTAMP(3),
ADD COLUMN     "customerAcceptedById" TEXT,
ADD COLUMN     "customerAcceptedVersion" INTEGER,
ADD COLUMN     "customerClarificationNotes" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "customerId" TEXT,
ADD COLUMN     "customerLocationIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "mfaEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mfaSecretEncrypted" TEXT;

-- CreateTable
CREATE TABLE "CustomerSavedAddress" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "addressType" TEXT NOT NULL DEFAULT 'BOTH',
    "line1" TEXT NOT NULL,
    "line2" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "pinCode" TEXT NOT NULL,
    "contactName" TEXT,
    "contactPhone" TEXT,
    "gstin" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerSavedAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerShipmentTemplate" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "serviceType" TEXT NOT NULL,
    "loadType" TEXT NOT NULL,
    "pickupAddress" TEXT NOT NULL,
    "pickupCity" TEXT NOT NULL,
    "deliveryAddress" TEXT NOT NULL,
    "deliveryCity" TEXT NOT NULL,
    "requiredVehicleType" TEXT,
    "goodsCategory" TEXT,
    "cargoDescription" TEXT,
    "defaultPackageCount" INTEGER NOT NULL DEFAULT 1,
    "defaultWeight" DECIMAL(12,3),
    "specialInstructions" TEXT,
    "itemsJson" JSONB NOT NULL DEFAULT '[]',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerShipmentTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerBookingChangeRequest" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "requestType" TEXT NOT NULL,
    "requestedChanges" JSONB NOT NULL DEFAULT '{}',
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "requestedByUserId" TEXT NOT NULL,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerBookingChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerPaymentReport" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "invoiceId" TEXT,
    "amount" DECIMAL(16,2) NOT NULL,
    "paymentDate" TIMESTAMP(3) NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "paymentReference" TEXT NOT NULL,
    "bankOrUpiInfo" TEXT,
    "notes" TEXT,
    "documentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "submittedByUserId" TEXT NOT NULL,
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "verificationNotes" TEXT,
    "paymentTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerPaymentReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSupportTicket" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT,
    "customerId" TEXT NOT NULL,
    "ticketNumber" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "bookingId" TEXT,
    "consignmentId" TEXT,
    "quotationId" TEXT,
    "invoiceId" TEXT,
    "deliveryId" TEXT,
    "incidentId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "assignedToUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerSupportTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSupportMessage" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "senderUserId" TEXT NOT NULL,
    "senderType" TEXT NOT NULL,
    "isInternalNote" BOOLEAN NOT NULL DEFAULT false,
    "body" TEXT NOT NULL,
    "documentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerSupportMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerProfileCorrectionRequest" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "requestedByUserId" TEXT NOT NULL,
    "fieldName" TEXT NOT NULL,
    "currentValue" TEXT,
    "requestedValue" TEXT NOT NULL,
    "reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerProfileCorrectionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicTrackingLink" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "consignmentId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "lastAccessedAt" TIMESTAMP(3),
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublicTrackingLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CustomerSavedAddress_companyId_customerId_active_idx" ON "CustomerSavedAddress"("companyId", "customerId", "active");

-- CreateIndex
CREATE INDEX "CustomerShipmentTemplate_companyId_customerId_active_idx" ON "CustomerShipmentTemplate"("companyId", "customerId", "active");

-- CreateIndex
CREATE INDEX "CustomerBookingChangeRequest_companyId_customerId_status_idx" ON "CustomerBookingChangeRequest"("companyId", "customerId", "status");

-- CreateIndex
CREATE INDEX "CustomerBookingChangeRequest_companyId_bookingId_status_idx" ON "CustomerBookingChangeRequest"("companyId", "bookingId", "status");

-- CreateIndex
CREATE INDEX "CustomerPaymentReport_companyId_customerId_status_idx" ON "CustomerPaymentReport"("companyId", "customerId", "status");

-- CreateIndex
CREATE INDEX "CustomerPaymentReport_companyId_status_createdAt_idx" ON "CustomerPaymentReport"("companyId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerPaymentReport_companyId_customerId_paymentReference_key" ON "CustomerPaymentReport"("companyId", "customerId", "paymentReference");

-- CreateIndex
CREATE INDEX "CustomerSupportTicket_companyId_customerId_status_idx" ON "CustomerSupportTicket"("companyId", "customerId", "status");

-- CreateIndex
CREATE INDEX "CustomerSupportTicket_companyId_status_priority_idx" ON "CustomerSupportTicket"("companyId", "status", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerSupportTicket_companyId_ticketNumber_key" ON "CustomerSupportTicket"("companyId", "ticketNumber");

-- CreateIndex
CREATE INDEX "CustomerSupportMessage_ticketId_createdAt_idx" ON "CustomerSupportMessage"("ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "CustomerProfileCorrectionRequest_companyId_customerId_statu_idx" ON "CustomerProfileCorrectionRequest"("companyId", "customerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PublicTrackingLink_tokenHash_key" ON "PublicTrackingLink"("tokenHash");

-- CreateIndex
CREATE INDEX "PublicTrackingLink_companyId_consignmentId_revokedAt_idx" ON "PublicTrackingLink"("companyId", "consignmentId", "revokedAt");

-- CreateIndex
CREATE INDEX "PublicTrackingLink_companyId_customerId_expiresAt_idx" ON "PublicTrackingLink"("companyId", "customerId", "expiresAt");

-- CreateIndex
CREATE INDEX "User_companyId_customerId_active_idx" ON "User"("companyId", "customerId", "active");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSavedAddress" ADD CONSTRAINT "CustomerSavedAddress_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSavedAddress" ADD CONSTRAINT "CustomerSavedAddress_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerShipmentTemplate" ADD CONSTRAINT "CustomerShipmentTemplate_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerShipmentTemplate" ADD CONSTRAINT "CustomerShipmentTemplate_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerBookingChangeRequest" ADD CONSTRAINT "CustomerBookingChangeRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerBookingChangeRequest" ADD CONSTRAINT "CustomerBookingChangeRequest_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerBookingChangeRequest" ADD CONSTRAINT "CustomerBookingChangeRequest_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerPaymentReport" ADD CONSTRAINT "CustomerPaymentReport_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerPaymentReport" ADD CONSTRAINT "CustomerPaymentReport_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerPaymentReport" ADD CONSTRAINT "CustomerPaymentReport_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "FreightInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSupportTicket" ADD CONSTRAINT "CustomerSupportTicket_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSupportTicket" ADD CONSTRAINT "CustomerSupportTicket_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSupportMessage" ADD CONSTRAINT "CustomerSupportMessage_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "CustomerSupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerProfileCorrectionRequest" ADD CONSTRAINT "CustomerProfileCorrectionRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerProfileCorrectionRequest" ADD CONSTRAINT "CustomerProfileCorrectionRequest_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicTrackingLink" ADD CONSTRAINT "PublicTrackingLink_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicTrackingLink" ADD CONSTRAINT "PublicTrackingLink_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicTrackingLink" ADD CONSTRAINT "PublicTrackingLink_consignmentId_fkey" FOREIGN KEY ("consignmentId") REFERENCES "Consignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

