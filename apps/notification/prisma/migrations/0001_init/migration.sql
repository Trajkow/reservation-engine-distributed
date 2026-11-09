CREATE SCHEMA IF NOT EXISTS notification;
GRANT USAGE ON SCHEMA notification TO notification_app;

-- One row per "sent" notification (the log line is the delivery; there is no email provider).
-- Recipient = ids only: no personal data is stored here.
CREATE TABLE notification.notification (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type           text        NOT NULL,                -- event type that caused it
  reservation_id text,
  provider_id    text,
  recipient_hint text        NOT NULL,                -- e.g. "consumer:<id>", "provider:<id>", "user:<id>"
  body           text        NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notification_reservation_idx ON notification.notification (reservation_id);
CREATE INDEX notification_created_idx ON notification.notification (created_at DESC);

-- Idempotent-consumer table (same shape as service-kit's outbox.sql; this service publishes nothing, so no outbox).
CREATE TABLE notification.processed_message (
  message_id   uuid PRIMARY KEY,
  type         text        NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT ON notification.notification TO notification_app;
GRANT SELECT, INSERT, DELETE ON notification.processed_message TO notification_app;
