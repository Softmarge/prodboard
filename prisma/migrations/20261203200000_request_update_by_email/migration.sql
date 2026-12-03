-- Request Update: org switch for emailing owners who have no ProdBoard account
-- (the requester types their email). Off by default. Additive only.
ALTER TABLE "Organization" ADD COLUMN "requestUpdateByEmail" BOOLEAN NOT NULL DEFAULT false;
