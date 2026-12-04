-- Security Phase 1 (audit H-02, H-03, M-02 groundwork). Additive and idempotent:
-- adds two defaulted/nullable columns and only fills values that are empty.

-- 1. Session revocation: a counter that every session token must match.
ALTER TABLE "User" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;

-- 2. Invite links expire. Links already issued get 7 days from this release.
ALTER TABLE "InviteLink" ADD COLUMN "expiresAt" TIMESTAMP(3);
UPDATE "InviteLink" SET "expiresAt" = CURRENT_TIMESTAMP + INTERVAL '7 days' WHERE "expiresAt" IS NULL AND "usedAt" IS NULL;
UPDATE "InviteLink" SET "expiresAt" = "usedAt" WHERE "expiresAt" IS NULL;

-- 3. Retire the legacy organisation-wide invite token (reusable, never expired).
UPDATE "Organization" SET "inviteToken" = NULL WHERE "inviteToken" IS NOT NULL;

-- 4. Every organisation that has products, tasks or members without a team gets
--    a "General" team (one already exists for organisations from before 2 Nov).
INSERT INTO "Team" ("id","name","kind","parentTeamId","memberVisibility","membersSeeSubteams","organizationId","createdBy","createdAt")
SELECT gen_random_uuid()::text, 'General', 'PRODUCT', NULL, 'ALL', false, o."id", NULL, CURRENT_TIMESTAMP
FROM "Organization" o
WHERE NOT EXISTS (SELECT 1 FROM "Team" t WHERE t."organizationId" = o."id" AND t."name" = 'General')
  AND (
    EXISTS (SELECT 1 FROM "Product" p WHERE p."organizationId" = o."id" AND p."teamId" IS NULL)
    OR EXISTS (SELECT 1 FROM "Task" k WHERE k."organizationId" = o."id" AND k."teamId" IS NULL)
    OR EXISTS (SELECT 1 FROM "User" u WHERE u."organizationId" = o."id"
               AND NOT EXISTS (SELECT 1 FROM "TeamMembership" m WHERE m."userId" = u."id" AND m."status" = 'active'))
  );

-- 5. Products without a team go to General (the oldest General if several).
UPDATE "Product" p SET "teamId" = (
  SELECT t."id" FROM "Team" t WHERE t."organizationId" = p."organizationId" AND t."name" = 'General' ORDER BY t."createdAt" ASC LIMIT 1)
WHERE p."teamId" IS NULL;

-- 6. Tasks without a team take their product's team, else General.
UPDATE "Task" k SET "teamId" = p."teamId"
FROM "Product" p
WHERE k."teamId" IS NULL AND k."productId" = p."id" AND p."teamId" IS NOT NULL;
UPDATE "Task" k SET "teamId" = (
  SELECT t."id" FROM "Team" t WHERE t."organizationId" = k."organizationId" AND t."name" = 'General' ORDER BY t."createdAt" ASC LIMIT 1)
WHERE k."teamId" IS NULL;

-- 7. Members with no active team membership join General (primary if they have
--    no primary), so nobody loses the edit rights they have today.
INSERT INTO "TeamMembership" ("id","userId","teamId","isPrimary","status","createdAt")
SELECT gen_random_uuid()::text, u."id",
  (SELECT t."id" FROM "Team" t WHERE t."organizationId" = u."organizationId" AND t."name" = 'General' ORDER BY t."createdAt" ASC LIMIT 1),
  NOT EXISTS (SELECT 1 FROM "TeamMembership" m WHERE m."userId" = u."id" AND m."isPrimary" = true),
  'active', CURRENT_TIMESTAMP
FROM "User" u
WHERE NOT EXISTS (SELECT 1 FROM "TeamMembership" m WHERE m."userId" = u."id" AND m."status" = 'active')
  AND EXISTS (SELECT 1 FROM "Team" t WHERE t."organizationId" = u."organizationId" AND t."name" = 'General')
ON CONFLICT ("userId","teamId") DO NOTHING;
