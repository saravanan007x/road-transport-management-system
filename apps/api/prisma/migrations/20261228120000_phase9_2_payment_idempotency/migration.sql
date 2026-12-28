-- Additive only: existing idempotency rows keep a NULL hash and are still replayed.
ALTER TABLE "IdempotencyKey" ADD COLUMN "requestHash" TEXT;

-- One posted payment can verify at most one customer payment report.
CREATE UNIQUE INDEX "CustomerPaymentReport_paymentTransactionId_key" ON "CustomerPaymentReport"("paymentTransactionId");
