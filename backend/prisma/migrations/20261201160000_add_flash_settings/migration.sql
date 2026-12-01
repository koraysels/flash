-- Strobe settings managed from the web app. Single row (id = 1); no row = defaults.
CREATE TABLE "FlashSettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "flashSpeed" INTEGER NOT NULL,
    "flashLevel" INTEGER NOT NULL,
    "flashDuration" DOUBLE PRECISION NOT NULL,
    "cooldown" DOUBLE PRECISION NOT NULL,
    "dedupWindow" DOUBLE PRECISION NOT NULL,
    "hlsLatency" DOUBLE PRECISION NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FlashSettings_pkey" PRIMARY KEY ("id")
);
