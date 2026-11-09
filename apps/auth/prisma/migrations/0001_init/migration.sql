-- auth service: squashed init migration (runs as auth_owner).
-- Better Auth tables are the monolith's final auth.* state; consumer/admin moved here from the monolith's
-- reservation schema; account_role is new (provider rows live in catalog, so this is how auth knows the role).
CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO auth_app;

-- ============================================================================
-- Better Auth
-- ============================================================================
CREATE TABLE "auth"."user"
(
    "id"            TEXT         NOT NULL,
    "name"          TEXT         NOT NULL,
    "email"         TEXT         NOT NULL,
    "emailVerified" BOOLEAN      NOT NULL DEFAULT false,
    "image"         TEXT,
    "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "auth"."session"
(
    "id"        TEXT         NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "token"     TEXT         NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId"    TEXT         NOT NULL,

    CONSTRAINT "session_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "auth"."account"
(
    "id"                    TEXT         NOT NULL,
    "accountId"             TEXT         NOT NULL,
    "providerId"            TEXT         NOT NULL,
    "userId"                TEXT         NOT NULL,
    "accessToken"           TEXT,
    "refreshToken"          TEXT,
    "idToken"               TEXT,
    "accessTokenExpiresAt"  TIMESTAMP(3),
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "scope"                 TEXT,
    "password"              TEXT,
    "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "auth"."verification"
(
    "id"         TEXT         NOT NULL,
    "identifier" TEXT         NOT NULL,
    "value"      TEXT         NOT NULL,
    "expiresAt"  TIMESTAMP(3) NOT NULL,
    "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_email_key" ON "auth"."user" ("email");
CREATE INDEX "session_userId_idx" ON "auth"."session" ("userId");
CREATE UNIQUE INDEX "session_token_key" ON "auth"."session" ("token");
CREATE INDEX "account_userId_idx" ON "auth"."account" ("userId");
CREATE INDEX "verification_identifier_idx" ON "auth"."verification" ("identifier");

ALTER TABLE "auth"."session"
    ADD CONSTRAINT "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "auth"."user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "auth"."account"
    ADD CONSTRAINT "account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "auth"."user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================
-- Accounts
-- ============================================================================
CREATE TABLE "auth"."admin"
(
    "id"         TEXT         NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "auth"."consumer"
(
    "id"            TEXT         NOT NULL,
    "date_of_birth" TIMESTAMP(3),
    "created_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consumer_pkey" PRIMARY KEY ("id")
);

-- One role per account (the primary key), written once and never changed (no UPDATE/DELETE grant for auth_app).
CREATE TABLE "auth"."account_role"
(
    "user_id"    TEXT        NOT NULL,
    "role"       TEXT        NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT "account_role_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "account_role_role_check" CHECK ("role" IN ('PROVIDER', 'CONSUMER', 'ADMIN'))
);

ALTER TABLE "auth"."admin"
    ADD CONSTRAINT "admin_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "auth"."consumer"
    ADD CONSTRAINT "consumer_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "auth"."account_role"
    ADD CONSTRAINT "account_role_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."user" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================
-- Grants for auth_app (no RLS in this schema: no tenant data)
-- ============================================================================
-- Better Auth writes its tables through the app connection.
GRANT SELECT, INSERT, UPDATE, DELETE ON "auth"."user", "auth"."session", "auth"."account", "auth"."verification" TO auth_app;
-- Consumer: created at onboarding, profile edited later; never deleted by the service.
GRANT SELECT, INSERT, UPDATE ON "auth"."consumer" TO auth_app;
-- Admin rows come from scripts/make-admin.sql (owner role); the app only reads them.
GRANT SELECT ON "auth"."admin" TO auth_app;
-- Role is immutable once set.
GRANT SELECT, INSERT ON "auth"."account_role" TO auth_app;

-- ============================================================================
-- service-kit: outbox + processed_message (outboxSql({schema: 'auth', appRole: 'auth_app'}))
-- ============================================================================
CREATE TABLE "auth".outbox (
  id           uuid PRIMARY KEY,                 -- = event id (envelope.id)
  routing_key  text        NOT NULL,             -- = event type
  payload      jsonb       NOT NULL,             -- the full event envelope
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts     integer     NOT NULL DEFAULT 0,
  last_error   text
);

CREATE INDEX outbox_unpublished_idx ON "auth".outbox (created_at, id) WHERE published_at IS NULL;
CREATE INDEX outbox_published_idx ON "auth".outbox (published_at) WHERE published_at IS NOT NULL;

CREATE TABLE "auth".processed_message (
  message_id   uuid PRIMARY KEY,
  type         text        NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON "auth".outbox TO "auth_app";
GRANT SELECT, INSERT, DELETE ON "auth".processed_message TO "auth_app";
