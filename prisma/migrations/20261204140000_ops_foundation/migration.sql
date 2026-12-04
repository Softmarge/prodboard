-- ProdBoard Ops foundation: platform-owner auth, recovery codes, audit log.
-- All tables sit outside tenant scope (no organizationId). Additive only.

CREATE TABLE "PlatformOwner" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT,
    "totpSecretEnc" TEXT,
    "totpEnrolledAt" TIMESTAMP(3),
    "totpLastStep" INTEGER,
    "lockedUntil" TIMESTAMP(3),
    "setupTokenHash" TEXT,
    "setupTokenExpiresAt" TIMESTAMP(3),
    "lastSignInAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PlatformOwner_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PlatformOwner_email_key" ON "PlatformOwner"("email");

CREATE TABLE "OwnerRecoveryCode" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OwnerRecoveryCode_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OwnerRecoveryCode_ownerId_idx" ON "OwnerRecoveryCode"("ownerId");

CREATE TABLE "OpsAuditLog" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT,
    "targetId" TEXT,
    "reason" TEXT,
    "country" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OpsAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OpsAuditLog_createdAt_idx" ON "OpsAuditLog"("createdAt");
CREATE INDEX "OpsAuditLog_ownerId_idx" ON "OpsAuditLog"("ownerId");

ALTER TABLE "OwnerRecoveryCode" ADD CONSTRAINT "OwnerRecoveryCode_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "PlatformOwner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OpsAuditLog" ADD CONSTRAINT "OpsAuditLog_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "PlatformOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;
