-- CreateIndex
CREATE INDEX "Booking_companyId_bookingDate_idx" ON "Booking"("companyId", "bookingDate");

-- CreateIndex
CREATE INDEX "Booking_companyId_customerId_status_idx" ON "Booking"("companyId", "customerId", "status");

-- CreateIndex
CREATE INDEX "DeliveryRecord_companyId_arrivalAt_idx" ON "DeliveryRecord"("companyId", "arrivalAt");

-- CreateIndex
CREATE INDEX "FreightInvoice_companyId_invoiceDate_status_idx" ON "FreightInvoice"("companyId", "invoiceDate", "status");

-- CreateIndex
CREATE INDEX "JournalLine_journalEntryId_ledgerAccountId_idx" ON "JournalLine"("journalEntryId", "ledgerAccountId");

-- CreateIndex
CREATE INDEX "OperationalIncident_companyId_incidentAt_idx" ON "OperationalIncident"("companyId", "incidentAt");

-- CreateIndex
CREATE INDEX "PaymentTransaction_companyId_paymentDate_direction_idx" ON "PaymentTransaction"("companyId", "paymentDate", "direction");

-- CreateIndex
CREATE INDEX "Trip_companyId_plannedDepartureAt_idx" ON "Trip"("companyId", "plannedDepartureAt");

-- CreateIndex
CREATE INDEX "Trip_companyId_actualDepartureAt_idx" ON "Trip"("companyId", "actualDepartureAt");

-- CreateIndex
CREATE INDEX "Trip_companyId_financialSettlementStatus_idx" ON "Trip"("companyId", "financialSettlementStatus");

-- CreateIndex
CREATE INDEX "TripExpense_companyId_expenseDate_status_idx" ON "TripExpense"("companyId", "expenseDate", "status");

-- CreateIndex
CREATE INDEX "VendorBill_companyId_billDate_status_idx" ON "VendorBill"("companyId", "billDate", "status");
