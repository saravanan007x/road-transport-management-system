-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "category" TEXT,
ADD COLUMN     "consignmentId" TEXT,
ADD COLUMN     "deliveryId" TEXT,
ADD COLUMN     "incidentId" TEXT,
ADD COLUMN     "scanStatus" TEXT NOT NULL DEFAULT 'NOT_SCANNED',
ADD COLUMN     "tripId" TEXT;

-- CreateTable
CREATE TABLE "Trip" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "tripNumber" TEXT NOT NULL,
    "tripType" TEXT NOT NULL DEFAULT 'FTL',
    "serviceMode" TEXT NOT NULL DEFAULT 'OWNED',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "vehicleId" TEXT,
    "driverId" TEXT,
    "transporterId" TEXT,
    "hiredRateCardId" TEXT,
    "hiredContractId" TEXT,
    "agreedHireFreight" DECIMAL(16,2),
    "originCity" TEXT NOT NULL,
    "originAddress" TEXT NOT NULL,
    "destinationCity" TEXT NOT NULL,
    "destinationAddress" TEXT NOT NULL,
    "plannedDepartureAt" TIMESTAMP(3) NOT NULL,
    "plannedArrivalAt" TIMESTAMP(3) NOT NULL,
    "actualDepartureAt" TIMESTAMP(3),
    "actualArrivalAt" TIMESTAMP(3),
    "estimatedDistanceKm" DECIMAL(10,2),
    "vehicleCapacityKg" DECIMAL(12,3),
    "plannedWeightKg" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "loadedWeightKg" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "operationalInstructions" TEXT,
    "loadingDate" TIMESTAMP(3),
    "loadingSupervisor" TEXT,
    "sealNumber" TEXT,
    "vehicleInspectionPassed" BOOLEAN NOT NULL DEFAULT false,
    "vehicleInspectionNotes" TEXT,
    "checklist" JSONB NOT NULL DEFAULT '[]',
    "checklistCompleted" BOOLEAN NOT NULL DEFAULT false,
    "dispatchOdometer" INTEGER,
    "dispatchedById" TEXT,
    "dispatchRemarks" TEXT,
    "lastReportedLocation" TEXT,
    "lastReportedAt" TIMESTAMP(3),
    "lastLatitude" DECIMAL(10,7),
    "lastLongitude" DECIMAL(10,7),
    "lastLocationSource" TEXT,
    "reportedEta" TIMESTAMP(3),
    "isDelayed" BOOLEAN NOT NULL DEFAULT false,
    "delayReason" TEXT,
    "completedAt" TIMESTAMP(3),
    "completedById" TEXT,
    "cancellationType" TEXT,
    "cancellationReason" TEXT,
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "financialSettlementStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Trip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TripStop" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "sequenceOrder" INTEGER NOT NULL,
    "stopType" TEXT NOT NULL,
    "locationName" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "contactName" TEXT,
    "contactPhone" TEXT,
    "plannedArrivalAt" TIMESTAMP(3),
    "plannedDepartureAt" TIMESTAMP(3),
    "actualArrivalAt" TIMESTAMP(3),
    "actualDepartureAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "remarks" TEXT,

    CONSTRAINT "TripStop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TripConsignment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "consignmentId" TEXT NOT NULL,
    "legNumber" INTEGER NOT NULL DEFAULT 1,
    "pickupStopId" TEXT,
    "deliveryStopId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "plannedPackages" INTEGER NOT NULL DEFAULT 1,
    "plannedWeightKg" DECIMAL(12,3) NOT NULL,
    "loadedPackages" INTEGER,
    "loadedWeightKg" DECIMAL(12,3),
    "shortagePackages" INTEGER NOT NULL DEFAULT 0,
    "damagedPackages" INTEGER NOT NULL DEFAULT 0,
    "loadingRemarks" TEXT,
    "loadedAt" TIMESTAMP(3),
    "loadedBy" TEXT,
    "sealNumber" TEXT,
    "transferredFromLegId" TEXT,
    "transferReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TripConsignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TripVehicleAssignment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "transporterId" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "reason" TEXT,
    "assignedById" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "TripVehicleAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TripDriverAssignment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "reason" TEXT,
    "assignedById" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "TripDriverAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TripChallan" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "documentNumber" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedById" TEXT,
    "snapshot" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "remarks" TEXT,

    CONSTRAINT "TripChallan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrackingEvent" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "consignmentId" TEXT,
    "tripStopId" TEXT,
    "reportedAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "location" TEXT NOT NULL,
    "latitude" DECIMAL(10,7),
    "longitude" DECIMAL(10,7),
    "status" TEXT NOT NULL,
    "remarks" TEXT,
    "source" TEXT NOT NULL,
    "isGpsVerified" BOOLEAN NOT NULL DEFAULT false,
    "externalEventId" TEXT,
    "eta" TIMESTAMP(3),
    "recordedById" TEXT,
    "recordedByName" TEXT,

    CONSTRAINT "TrackingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrackingIntegration" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrackingIntegration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryRecord" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "deliveryNumber" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "consignmentId" TEXT NOT NULL,
    "tripConsignmentId" TEXT NOT NULL,
    "tripStopId" TEXT,
    "attemptNumber" INTEGER NOT NULL DEFAULT 1,
    "arrivalAt" TIMESTAMP(3) NOT NULL,
    "unloadingAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "recipientName" TEXT NOT NULL,
    "recipientPhone" TEXT,
    "recipientAcknowledgement" TEXT,
    "remarks" TEXT,
    "attemptedPackages" INTEGER NOT NULL,
    "acceptedPackages" INTEGER NOT NULL,
    "damagedPackages" INTEGER NOT NULL DEFAULT 0,
    "shortagePackages" INTEGER NOT NULL DEFAULT 0,
    "remainingPackages" INTEGER NOT NULL DEFAULT 0,
    "deliveredWeightKg" DECIMAL(12,3) NOT NULL,
    "outcome" TEXT NOT NULL,
    "podStatus" TEXT NOT NULL DEFAULT 'PENDING_UPLOAD',
    "podReviewedById" TEXT,
    "podReviewedAt" TIMESTAMP(3),
    "podReviewNotes" TEXT,
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OperationalIncident" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "incidentNumber" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "tripId" TEXT,
    "vehicleId" TEXT,
    "driverId" TEXT,
    "transporterId" TEXT,
    "consignmentId" TEXT,
    "bookingId" TEXT,
    "tripStopId" TEXT,
    "assignedToId" TEXT,
    "incidentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "location" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "resolutionActions" TEXT,
    "followUpNotes" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OperationalIncident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnMovement" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "returnNumber" TEXT NOT NULL,
    "returnType" TEXT NOT NULL,
    "originalConsignmentId" TEXT NOT NULL,
    "originalBookingId" TEXT NOT NULL,
    "originalTripId" TEXT,
    "returnTripId" TEXT,
    "incidentId" TEXT,
    "returnPackages" INTEGER NOT NULL,
    "returnWeightKg" DECIMAL(12,3) NOT NULL,
    "destinationCity" TEXT NOT NULL,
    "destinationAddress" TEXT NOT NULL,
    "consigneeName" TEXT NOT NULL,
    "consigneePhone" TEXT,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "remarks" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyKey" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "responseStatus" INTEGER NOT NULL,
    "responseBody" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyKey_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Trip_companyId_branchId_status_idx" ON "Trip"("companyId", "branchId", "status");

-- CreateIndex
CREATE INDEX "Trip_companyId_vehicleId_status_idx" ON "Trip"("companyId", "vehicleId", "status");

-- CreateIndex
CREATE INDEX "Trip_companyId_driverId_status_idx" ON "Trip"("companyId", "driverId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Trip_companyId_tripNumber_key" ON "Trip"("companyId", "tripNumber");

-- CreateIndex
CREATE INDEX "TripStop_tripId_status_idx" ON "TripStop"("tripId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TripStop_tripId_sequenceOrder_key" ON "TripStop"("tripId", "sequenceOrder");

-- CreateIndex
CREATE INDEX "TripConsignment_companyId_consignmentId_status_idx" ON "TripConsignment"("companyId", "consignmentId", "status");

-- CreateIndex
CREATE INDEX "TripConsignment_companyId_tripId_status_idx" ON "TripConsignment"("companyId", "tripId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TripConsignment_tripId_consignmentId_legNumber_key" ON "TripConsignment"("tripId", "consignmentId", "legNumber");

-- CreateIndex
CREATE INDEX "TripVehicleAssignment_companyId_vehicleId_isActive_idx" ON "TripVehicleAssignment"("companyId", "vehicleId", "isActive");

-- CreateIndex
CREATE INDEX "TripVehicleAssignment_tripId_assignedAt_idx" ON "TripVehicleAssignment"("tripId", "assignedAt");

-- CreateIndex
CREATE INDEX "TripDriverAssignment_companyId_driverId_isActive_idx" ON "TripDriverAssignment"("companyId", "driverId", "isActive");

-- CreateIndex
CREATE INDEX "TripDriverAssignment_tripId_assignedAt_idx" ON "TripDriverAssignment"("tripId", "assignedAt");

-- CreateIndex
CREATE INDEX "TripChallan_companyId_tripId_idx" ON "TripChallan"("companyId", "tripId");

-- CreateIndex
CREATE UNIQUE INDEX "TripChallan_companyId_documentNumber_key" ON "TripChallan"("companyId", "documentNumber");

-- CreateIndex
CREATE INDEX "TrackingEvent_companyId_tripId_reportedAt_idx" ON "TrackingEvent"("companyId", "tripId", "reportedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TrackingEvent_companyId_tripId_externalEventId_key" ON "TrackingEvent"("companyId", "tripId", "externalEventId");

-- CreateIndex
CREATE UNIQUE INDEX "TrackingIntegration_companyId_provider_key" ON "TrackingIntegration"("companyId", "provider");

-- CreateIndex
CREATE INDEX "DeliveryRecord_companyId_branchId_outcome_idx" ON "DeliveryRecord"("companyId", "branchId", "outcome");

-- CreateIndex
CREATE INDEX "DeliveryRecord_companyId_podStatus_idx" ON "DeliveryRecord"("companyId", "podStatus");

-- CreateIndex
CREATE INDEX "DeliveryRecord_consignmentId_attemptNumber_idx" ON "DeliveryRecord"("consignmentId", "attemptNumber");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryRecord_companyId_deliveryNumber_key" ON "DeliveryRecord"("companyId", "deliveryNumber");

-- CreateIndex
CREATE INDEX "OperationalIncident_companyId_branchId_status_idx" ON "OperationalIncident"("companyId", "branchId", "status");

-- CreateIndex
CREATE INDEX "OperationalIncident_companyId_tripId_idx" ON "OperationalIncident"("companyId", "tripId");

-- CreateIndex
CREATE UNIQUE INDEX "OperationalIncident_companyId_incidentNumber_key" ON "OperationalIncident"("companyId", "incidentNumber");

-- CreateIndex
CREATE INDEX "ReturnMovement_companyId_branchId_status_idx" ON "ReturnMovement"("companyId", "branchId", "status");

-- CreateIndex
CREATE INDEX "ReturnMovement_originalConsignmentId_idx" ON "ReturnMovement"("originalConsignmentId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnMovement_companyId_returnNumber_key" ON "ReturnMovement"("companyId", "returnNumber");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyKey_companyId_operation_key_key" ON "IdempotencyKey"("companyId", "operation", "key");

-- CreateIndex
CREATE INDEX "Document_companyId_deliveryId_idx" ON "Document"("companyId", "deliveryId");

-- CreateIndex
CREATE INDEX "Document_companyId_tripId_idx" ON "Document"("companyId", "tripId");

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_consignmentId_fkey" FOREIGN KEY ("consignmentId") REFERENCES "Consignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "DeliveryRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "OperationalIncident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "Transporter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripStop" ADD CONSTRAINT "TripStop_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripConsignment" ADD CONSTRAINT "TripConsignment_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripConsignment" ADD CONSTRAINT "TripConsignment_consignmentId_fkey" FOREIGN KEY ("consignmentId") REFERENCES "Consignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripVehicleAssignment" ADD CONSTRAINT "TripVehicleAssignment_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripVehicleAssignment" ADD CONSTRAINT "TripVehicleAssignment_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripDriverAssignment" ADD CONSTRAINT "TripDriverAssignment_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripDriverAssignment" ADD CONSTRAINT "TripDriverAssignment_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripChallan" ADD CONSTRAINT "TripChallan_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripChallan" ADD CONSTRAINT "TripChallan_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackingEvent" ADD CONSTRAINT "TrackingEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackingEvent" ADD CONSTRAINT "TrackingEvent_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackingIntegration" ADD CONSTRAINT "TrackingIntegration_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryRecord" ADD CONSTRAINT "DeliveryRecord_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryRecord" ADD CONSTRAINT "DeliveryRecord_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryRecord" ADD CONSTRAINT "DeliveryRecord_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryRecord" ADD CONSTRAINT "DeliveryRecord_consignmentId_fkey" FOREIGN KEY ("consignmentId") REFERENCES "Consignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryRecord" ADD CONSTRAINT "DeliveryRecord_tripConsignmentId_fkey" FOREIGN KEY ("tripConsignmentId") REFERENCES "TripConsignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryRecord" ADD CONSTRAINT "DeliveryRecord_tripStopId_fkey" FOREIGN KEY ("tripStopId") REFERENCES "TripStop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationalIncident" ADD CONSTRAINT "OperationalIncident_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationalIncident" ADD CONSTRAINT "OperationalIncident_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationalIncident" ADD CONSTRAINT "OperationalIncident_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationalIncident" ADD CONSTRAINT "OperationalIncident_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationalIncident" ADD CONSTRAINT "OperationalIncident_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationalIncident" ADD CONSTRAINT "OperationalIncident_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "Transporter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationalIncident" ADD CONSTRAINT "OperationalIncident_consignmentId_fkey" FOREIGN KEY ("consignmentId") REFERENCES "Consignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationalIncident" ADD CONSTRAINT "OperationalIncident_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationalIncident" ADD CONSTRAINT "OperationalIncident_tripStopId_fkey" FOREIGN KEY ("tripStopId") REFERENCES "TripStop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnMovement" ADD CONSTRAINT "ReturnMovement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnMovement" ADD CONSTRAINT "ReturnMovement_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnMovement" ADD CONSTRAINT "ReturnMovement_originalConsignmentId_fkey" FOREIGN KEY ("originalConsignmentId") REFERENCES "Consignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnMovement" ADD CONSTRAINT "ReturnMovement_originalBookingId_fkey" FOREIGN KEY ("originalBookingId") REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnMovement" ADD CONSTRAINT "ReturnMovement_returnTripId_fkey" FOREIGN KEY ("returnTripId") REFERENCES "Trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyKey" ADD CONSTRAINT "IdempotencyKey_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

