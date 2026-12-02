-- Request Update feature (F-TASK-10): org email classification, update
-- requests, and saved emails for owners without an account. Additive only.

ALTER TABLE "Organization" ADD COLUMN "emailClassification" TEXT NOT NULL DEFAULT 'Internal';

CREATE TABLE "UpdateRequest" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "requestedById" TEXT,
    "requestedByName" TEXT NOT NULL,
    "recipientUserId" TEXT,
    "recipientName" TEXT NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "message" TEXT,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "supersededAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),
    "responseType" TEXT,
    "responseNote" TEXT,
    "onboardedUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UpdateRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UpdateRequest_tokenHash_key" ON "UpdateRequest"("tokenHash");
CREATE INDEX "UpdateRequest_organizationId_idx" ON "UpdateRequest"("organizationId");
CREATE INDEX "UpdateRequest_taskId_createdAt_idx" ON "UpdateRequest"("taskId", "createdAt");

ALTER TABLE "UpdateRequest" ADD CONSTRAINT "UpdateRequest_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UpdateRequest" ADD CONSTRAINT "UpdateRequest_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "OwnerContact" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "addedBy" TEXT,
    "onboardDeclinedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OwnerContact_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OwnerContact_organizationId_nameKey_key" ON "OwnerContact"("organizationId", "nameKey");

ALTER TABLE "OwnerContact" ADD CONSTRAINT "OwnerContact_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
