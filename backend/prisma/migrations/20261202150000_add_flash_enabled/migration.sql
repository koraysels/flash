-- Strobe on/off from the web app. On by default: existing behaviour.
ALTER TABLE "FlashSettings" ADD COLUMN "flashEnabled" BOOLEAN NOT NULL DEFAULT true;
