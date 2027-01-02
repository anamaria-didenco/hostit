-- Two-step sign-in: an authenticator app code after the password.
-- One row per person who signs in: the venue owner or an extra login
-- ("user", users.id) or a team access link ("team", team_members.id).
-- The app's secret is sealed (server/nbi/secretBox.ts); backup codes are
-- kept only as keyed hashes. "sessionsValidAfter" ends every session signed
-- before it (sign out everywhere, or a two-step reset).
CREATE TABLE IF NOT EXISTS "mfa_factors" (
  "id" serial PRIMARY KEY NOT NULL,
  "subjectType" varchar(10) NOT NULL,
  "subjectId" integer NOT NULL,
  "ownerId" integer NOT NULL,
  "secretEnc" text,
  "confirmedAt" timestamp,
  "lastUsedStep" bigint,
  "backupCodes" jsonb,
  "pendingSecretEnc" text,
  "pendingCreatedAt" timestamp,
  "failedCount" integer DEFAULT 0 NOT NULL,
  "lockedUntil" timestamp,
  "createdAt" timestamp DEFAULT now() NOT NULL,
  "updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mfa_factors_subject_uq" ON "mfa_factors" ("subjectType", "subjectId");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mfa_factors_owner_idx" ON "mfa_factors" ("ownerId");
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sessionsValidAfter" timestamp;
--> statement-breakpoint
ALTER TABLE "team_members" ADD COLUMN IF NOT EXISTS "sessions_valid_after" timestamp;
