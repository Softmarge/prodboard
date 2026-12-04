-- Delete organisation (FRD: Delete Organisation, Org Settings).
-- Additive only: new nullable/defaulted columns on Organization and three new
-- tables. Every existing organisation becomes ACTIVE through the default.

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN "deletionRequestedAt" TIMESTAMP(3),
ADD COLUMN "deletionScheduledFor" TIMESTAMP(3),
ADD COLUMN "deletionRequestedById" TEXT;

-- CreateTable
CREATE TABLE "PendingOrgDeletion" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PendingOrgDeletion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrgDeletionRecord" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "organizationName" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "requestedByName" TEXT NOT NULL,
    "requestedByRole" TEXT NOT NULL,
    "requestedByEmailHash" TEXT NOT NULL,
    "reason" TEXT,
    "operatorInstruction" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByName" TEXT,
    "completedAt" TIMESTAMP(3),
    "rowsDeleted" JSONB,
    "verifiedClean" BOOLEAN,
    "confirmationSentAt" TIMESTAMP(3),
    "confirmationFailed" BOOLEAN NOT NULL DEFAULT false,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "lastFailureAt" TIMESTAMP(3),
    "exportsTaken" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrgDeletionRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrgExportRecord" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "organizationName" TEXT NOT NULL,
    "byName" TEXT NOT NULL,
    "byEmailHash" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrgExportRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Organization_status_deletionScheduledFor_idx" ON "Organization"("status", "deletionScheduledFor");

-- CreateIndex
CREATE UNIQUE INDEX "PendingOrgDeletion_organizationId_key" ON "PendingOrgDeletion"("organizationId");

-- CreateIndex
CREATE INDEX "OrgDeletionRecord_organizationId_idx" ON "OrgDeletionRecord"("organizationId");

-- CreateIndex
CREATE INDEX "OrgDeletionRecord_createdAt_idx" ON "OrgDeletionRecord"("createdAt");

-- CreateIndex
CREATE INDEX "OrgExportRecord_organizationId_idx" ON "OrgExportRecord"("organizationId");

-- CreateIndex
CREATE INDEX "OrgExportRecord_createdAt_idx" ON "OrgExportRecord"("createdAt");

-- AddForeignKey
ALTER TABLE "PendingOrgDeletion" ADD CONSTRAINT "PendingOrgDeletion_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
