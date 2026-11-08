-- service-kit: transactional outbox + idempotent-consumer tables.
-- Paste into the service's init migration (runs as the <svc>_owner role), replacing:
--   __SCHEMA__    the service's Postgres schema (auth, catalog, reservation, payment, notification)
--   __APP_ROLE__  the runtime role (auth_app, catalog_app, ...)
-- `outboxSql({schema, appRole})` from '@rd/service-kit' returns this text with the placeholders filled in.
-- Neither table has RLS: they hold no tenant-readable business data and are written by the relay/consumer without a
-- tenant context.

CREATE TABLE "__SCHEMA__".outbox (
  id           uuid PRIMARY KEY,                 -- = event id (envelope.id)
  routing_key  text        NOT NULL,             -- = event type
  payload      jsonb       NOT NULL,             -- the full event envelope
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts     integer     NOT NULL DEFAULT 0,
  last_error   text
);

CREATE INDEX outbox_unpublished_idx ON "__SCHEMA__".outbox (created_at, id) WHERE published_at IS NULL;
CREATE INDEX outbox_published_idx ON "__SCHEMA__".outbox (published_at) WHERE published_at IS NOT NULL;

CREATE TABLE "__SCHEMA__".processed_message (
  message_id   uuid PRIMARY KEY,
  type         text        NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON "__SCHEMA__".outbox TO "__APP_ROLE__";
GRANT SELECT, INSERT, DELETE ON "__SCHEMA__".processed_message TO "__APP_ROLE__";
