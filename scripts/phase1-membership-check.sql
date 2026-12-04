-- Security Phase 1: pre-release check. Read-only; run in the Neon SQL editor
-- against PRODUCTION before promoting Phase 1. It shows who will be able to
-- change what once writes are limited to each person's own teams.

-- 1. Every person, their active teams and the teams they lead.
--    "(no team)" people will be added to General by the migration.
SELECT u."name", u."role"::text AS role,
       COALESCE(string_agg(DISTINCT t."name", ', ') FILTER (WHERE m."status" = 'active'), '(no team: joins General)') AS member_of,
       COALESCE(string_agg(DISTINCT lt."name", ', '), '') AS leads
FROM "User" u
LEFT JOIN "TeamMembership" m ON m."userId" = u."id"
LEFT JOIN "Team" t ON t."id" = m."teamId"
LEFT JOIN "TeamLead" l ON l."userId" = u."id"
LEFT JOIN "Team" lt ON lt."id" = l."teamId"
GROUP BY u."id", u."name", u."role"
ORDER BY u."name";

-- 2. Products per team. "(no team)" products will move to General.
SELECT COALESCE(t."name", '(no team: goes to General)') AS team,
       count(*) AS products,
       string_agg(p."name", ', ' ORDER BY p."name") AS product_names
FROM "Product" p
LEFT JOIN "Team" t ON t."id" = p."teamId"
GROUP BY t."name"
ORDER BY 1;

-- 3. Non-admins who changed tasks outside their own teams in the last 30 days.
--    These people lose edit rights there unless an admin adds them to that team.
--    (Approximate: matched by display name; lead rights over sub-teams not counted.)
SELECT a."author" AS person, COALESCE(tt."name", '(no team: General)') AS task_team, count(*) AS actions_last_30_days
FROM "Activity" a
JOIN "Task" k ON k."id" = a."taskId"
LEFT JOIN "Product" p ON p."id" = k."productId"
LEFT JOIN "Team" tt ON tt."id" = COALESCE(k."teamId", p."teamId")
JOIN "User" u ON u."name" = a."author" AND u."organizationId" = a."organizationId"
WHERE a."ts" > now() - interval '30 days'
  AND u."role" <> 'ADMIN'
  AND NOT EXISTS (
    SELECT 1 FROM "TeamMembership" m
    WHERE m."userId" = u."id" AND m."teamId" = tt."id" AND m."status" = 'active')
GROUP BY a."author", tt."name"
ORDER BY 3 DESC;
