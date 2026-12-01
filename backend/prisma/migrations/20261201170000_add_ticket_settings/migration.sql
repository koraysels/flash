-- Paper tickets (flash-ticket-printer on PI-02), switched from the web app.
-- Off by default: the crop costs ~20-40 kB on every speed event.
ALTER TABLE "FlashSettings" ADD COLUMN "ticketsEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "FlashSettings" ADD COLUMN "ticketMinOver" INTEGER NOT NULL DEFAULT 0;
