-- AlterTable
ALTER TABLE "DeliveryRecord" ADD COLUMN     "captureLatitude" DECIMAL(10,7),
ADD COLUMN     "captureLongitude" DECIMAL(10,7),
ADD COLUMN     "deviceCapturedAt" TIMESTAMP(3),
ADD COLUMN     "signatureData" TEXT,
ADD COLUMN     "submittedViaMobile" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "TrackingEvent" ADD COLUMN     "accuracyMeters" DECIMAL(8,2),
ADD COLUMN     "driverId" TEXT,
ADD COLUMN     "headingDeg" DECIMAL(6,2),
ADD COLUMN     "speedKmh" DECIMAL(6,2);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "driverId" TEXT,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "preferredLanguage" TEXT NOT NULL DEFAULT 'en';

-- CreateTable
CREATE TABLE "MobileDeviceSession" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "deviceName" TEXT,
    "platform" TEXT NOT NULL DEFAULT 'android',
    "appVersion" TEXT,
    "pushToken" TEXT,
    "pushProvider" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSyncAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MobileDeviceSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TripAssignmentAcknowledgement" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "respondedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deviceTimestamp" TIMESTAMP(3),
    "clientOperationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TripAssignmentAcknowledgement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DriverLocationObservation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "vehicleId" TEXT,
    "clientEventId" TEXT NOT NULL,
    "latitude" DECIMAL(10,7) NOT NULL,
    "longitude" DECIMAL(10,7) NOT NULL,
    "accuracyMeters" DECIMAL(8,2),
    "speedKmh" DECIMAL(6,2),
    "headingDeg" DECIMAL(6,2),
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isOfflineBuffered" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL DEFAULT 'DRIVER_APP_GPS',

    CONSTRAINT "DriverLocationObservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DriverProfileCorrectionRequest" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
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

    CONSTRAINT "DriverProfileCorrectionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MobileSyncReceipt" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "clientOperationId" TEXT NOT NULL,
    "operationType" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "status" TEXT NOT NULL,
    "httpStatus" INTEGER NOT NULL DEFAULT 200,
    "message" TEXT,
    "responsePayload" JSONB NOT NULL DEFAULT '{}',
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MobileSyncReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MobileDeviceSession_sessionId_key" ON "MobileDeviceSession"("sessionId");

-- CreateIndex
CREATE INDEX "MobileDeviceSession_companyId_driverId_revokedAt_idx" ON "MobileDeviceSession"("companyId", "driverId", "revokedAt");

-- CreateIndex
CREATE INDEX "MobileDeviceSession_companyId_deviceId_idx" ON "MobileDeviceSession"("companyId", "deviceId");

-- CreateIndex
CREATE INDEX "TripAssignmentAcknowledgement_companyId_tripId_respondedAt_idx" ON "TripAssignmentAcknowledgement"("companyId", "tripId", "respondedAt");

-- CreateIndex
CREATE INDEX "TripAssignmentAcknowledgement_companyId_driverId_respondedA_idx" ON "TripAssignmentAcknowledgement"("companyId", "driverId", "respondedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TripAssignmentAcknowledgement_companyId_clientOperationId_key" ON "TripAssignmentAcknowledgement"("companyId", "clientOperationId");

-- CreateIndex
CREATE INDEX "DriverLocationObservation_companyId_tripId_recordedAt_idx" ON "DriverLocationObservation"("companyId", "tripId", "recordedAt");

-- CreateIndex
CREATE INDEX "DriverLocationObservation_companyId_driverId_recordedAt_idx" ON "DriverLocationObservation"("companyId", "driverId", "recordedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DriverLocationObservation_companyId_driverId_clientEventId_key" ON "DriverLocationObservation"("companyId", "driverId", "clientEventId");

-- CreateIndex
CREATE INDEX "DriverProfileCorrectionRequest_companyId_driverId_status_idx" ON "DriverProfileCorrectionRequest"("companyId", "driverId", "status");

-- CreateIndex
CREATE INDEX "MobileSyncReceipt_companyId_driverId_processedAt_idx" ON "MobileSyncReceipt"("companyId", "driverId", "processedAt");

-- CreateIndex
CREATE UNIQUE INDEX "MobileSyncReceipt_companyId_driverId_clientOperationId_key" ON "MobileSyncReceipt"("companyId", "driverId", "clientOperationId");

-- CreateIndex
CREATE UNIQUE INDEX "User_driverId_key" ON "User"("driverId");

-- CreateIndex
CREATE INDEX "User_companyId_phone_idx" ON "User"("companyId", "phone");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MobileDeviceSession" ADD CONSTRAINT "MobileDeviceSession_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MobileDeviceSession" ADD CONSTRAINT "MobileDeviceSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MobileDeviceSession" ADD CONSTRAINT "MobileDeviceSession_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MobileDeviceSession" ADD CONSTRAINT "MobileDeviceSession_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripAssignmentAcknowledgement" ADD CONSTRAINT "TripAssignmentAcknowledgement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripAssignmentAcknowledgement" ADD CONSTRAINT "TripAssignmentAcknowledgement_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripAssignmentAcknowledgement" ADD CONSTRAINT "TripAssignmentAcknowledgement_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverLocationObservation" ADD CONSTRAINT "DriverLocationObservation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverLocationObservation" ADD CONSTRAINT "DriverLocationObservation_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverLocationObservation" ADD CONSTRAINT "DriverLocationObservation_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverProfileCorrectionRequest" ADD CONSTRAINT "DriverProfileCorrectionRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverProfileCorrectionRequest" ADD CONSTRAINT "DriverProfileCorrectionRequest_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MobileSyncReceipt" ADD CONSTRAINT "MobileSyncReceipt_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MobileSyncReceipt" ADD CONSTRAINT "MobileSyncReceipt_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

