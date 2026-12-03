-- Every speeder's ticket (photo + data), shown live on the Tickets page.
-- Kept in the database so it survives redeploys; pruned to the newest rows.
CREATE TABLE "Ticket" (
    "id" SERIAL NOT NULL,
    "cameraId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "data" JSONB NOT NULL,
    "jpeg" BYTEA NOT NULL,

    CONSTRAINT "Ticket_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Ticket_createdAt_idx" ON "Ticket"("createdAt");
