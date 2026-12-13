ALTER TABLE "CashierShift" ADD COLUMN "registerShift" TEXT UNIQUE;
ALTER TABLE "Order" ADD COLUMN "manualLines" JSONB, ADD COLUMN "manualPaidAt" TIMESTAMP(3),
  ADD COLUMN "manualFiscalKey" TEXT UNIQUE, ADD COLUMN "manualFiscalSign" TEXT;
CREATE UNIQUE INDEX "manual_one_pending" ON "Order" ("shiftId")
 WHERE "manualLines" IS NOT NULL AND "status" = 'AWAITING_PAYMENT';
