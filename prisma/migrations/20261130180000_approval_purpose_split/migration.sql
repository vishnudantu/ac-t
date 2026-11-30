ALTER TABLE "RequestItem" ADD COLUMN "approvedComplimentaryQuantity" INTEGER
  CHECK ("approvedComplimentaryQuantity" BETWEEN 0 AND "approvedQuantity");
ALTER TABLE "AllocationItem" ADD COLUMN "ticketPurpose" TEXT
  CHECK ("ticketPurpose" IN ('COMPLIMENTARY', 'PURCHASE'));
