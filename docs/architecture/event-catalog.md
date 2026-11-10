# Event catalog

Source of truth: `packages/contracts/src/index.ts` (zod). Every JSON example below is parsed by
`packages/contracts/src/contracts.spec.ts`, so this file cannot drift from the schemas.

All events go through exchange `reservation.events` (topic, durable) with the event `type` as routing key. Publishers
write them to their outbox in the same transaction as the state change; consumers process them with the idempotent
consumer (`processed_message`). Delivery is at-least-once and may be out of order.

## Envelope

| Field | Type | Notes |
|---|---|---|
| `id` | uuid | Also the AMQP `messageId`; the idempotency key of consumers. |
| `type` | string | One of the 9 routing keys below. |
| `version` | int >= 1 | Payload schema version. Only `1` exists. |
| `occurredAt` | ISO-8601 datetime | When the state change happened. |
| `correlationId` | uuid | Carried from the originating HTTP request (`x-correlation-id`). |
| `tenantId` | string | The providerId for tenant events. **`""` for non-tenant events** (`account.onboarded`). |
| `payload` | object | Per type, below. |

Money fields are decimal strings with 2 decimals (`"1500.00"`). Currency is `EUR` or `MKD`. Instants are ISO-8601
with offset.

## Bindings

| Consumer queue | Bound routing keys |
|---|---|
| `reservation.events` | `payment.succeeded`, `payment.failed` |
| `payment.events` | `reservation.held`, `reservation.expired`, `reservation.cancelled`, `payment.refund_requested` |
| `notification.events` | `#` |
| `catalog.events` | none |

Consumers ack and ignore event types they have no handler for.

## account.onboarded

Published by **auth** when an account chose its role. Consumers: notification. `tenantId` is `""`.

| Field | Type |
|---|---|
| `userId` | string |
| `role` | `PROVIDER` \| `CONSUMER` |
| `name` | string |
| `email` | string |

```json
{
  "id": "5b7f3c2e-0d1a-4c55-9a52-0c8a1c3f6a01",
  "type": "account.onboarded",
  "version": 1,
  "occurredAt": "2026-12-10T09:00:00.000Z",
  "correlationId": "0e2a6a4c-3a43-4f0e-8d57-1d6b4c8a9b10",
  "tenantId": "",
  "payload": {"userId": "usr_123", "role": "PROVIDER", "name": "Ana Salon", "email": "ana@example.com"}
}
```

## reservation.held

Published by **reservation** when a `PAY_UPFRONT` reservation is `PENDING`; pay before `expiresAt`. Consumers:
payment, notification. `feeAmount` is the platform fee snapshot (`0.00` by default).

| Field | Type |
|---|---|
| `reservationId`, `providerId`, `consumerId` | string |
| `amount` | decimal string |
| `currency` | `EUR` \| `MKD` |
| `feeId` | string |
| `feeAmount` | decimal string |
| `startAt`, `expiresAt` | ISO-8601 datetime |

```json
{
  "id": "7c1d9b3e-6f1a-4a77-b1d4-2f0b9d2e5c02",
  "type": "reservation.held",
  "version": 1,
  "occurredAt": "2026-12-10T09:00:01.000Z",
  "correlationId": "0e2a6a4c-3a43-4f0e-8d57-1d6b4c8a9b10",
  "tenantId": "prov_1",
  "payload": {
    "reservationId": "a3f6c0de-1b2c-4d3e-8f40-5a6b7c8d9e01",
    "providerId": "prov_1",
    "consumerId": "cons_1",
    "amount": "1500.00",
    "currency": "MKD",
    "feeId": "f1e2d3c4-b5a6-4978-8a9b-0c1d2e3f4a5b",
    "feeAmount": "0.00",
    "startAt": "2026-12-12T10:00:00.000Z",
    "expiresAt": "2026-12-10T09:15:01.000Z"
  }
}
```

## reservation.confirmed

Published by **reservation** when a reservation becomes `CONFIRMED` (any payment mode). Consumers: notification.

| Field | Type |
|---|---|
| `reservationId`, `providerId`, `consumerId` | string |
| `startAt`, `endAt` | ISO-8601 datetime |
| `paymentMode` | `FREE` \| `PAY_ON_SITE` \| `PAY_UPFRONT` |

```json
{
  "id": "8d2e0c4f-7a2b-4b88-a2e5-3a1c0e3f6d03",
  "type": "reservation.confirmed",
  "version": 1,
  "occurredAt": "2026-12-10T09:02:00.000Z",
  "correlationId": "0e2a6a4c-3a43-4f0e-8d57-1d6b4c8a9b10",
  "tenantId": "prov_1",
  "payload": {
    "reservationId": "a3f6c0de-1b2c-4d3e-8f40-5a6b7c8d9e01",
    "providerId": "prov_1",
    "consumerId": "cons_1",
    "startAt": "2026-12-12T10:00:00.000Z",
    "endAt": "2026-12-12T11:00:00.000Z",
    "paymentMode": "PAY_UPFRONT"
  }
}
```

## reservation.expired

Published by **reservation** (sweeper) when a `PENDING` hold ran out. Consumers: payment (cancels the open checkout),
notification.

| Field | Type |
|---|---|
| `reservationId`, `providerId` | string |

```json
{
  "id": "9e3f1d5a-8b3c-4c99-93f6-4b2d1f4a7e04",
  "type": "reservation.expired",
  "version": 1,
  "occurredAt": "2026-12-10T09:15:02.000Z",
  "correlationId": "1f3b7b5d-4b54-4a1f-9e68-2e7c5d9bac21",
  "tenantId": "prov_1",
  "payload": {"reservationId": "a3f6c0de-1b2c-4d3e-8f40-5a6b7c8d9e01", "providerId": "prov_1"}
}
```

## reservation.cancelled

Published by **reservation** on cancel (consumer, provider, admin) or when a failed payment cancels the hold
(`SYSTEM`). Consumers: payment (refunds a paid booking: D7a), notification.

| Field | Type |
|---|---|
| `reservationId`, `providerId`, `consumerId` | string |
| `cancelledBy` | `CONSUMER` \| `PROVIDER` \| `ADMIN` \| `SYSTEM` |
| `paymentMode` | `FREE` \| `PAY_ON_SITE` \| `PAY_UPFRONT` |

```json
{
  "id": "ae4a2e6b-9c4d-4daa-a4a7-5c3e2a5b8f05",
  "type": "reservation.cancelled",
  "version": 1,
  "occurredAt": "2026-12-11T08:00:00.000Z",
  "correlationId": "2a4c8c6e-5c65-4b20-8f79-3f8d6eacbd32",
  "tenantId": "prov_1",
  "payload": {
    "reservationId": "a3f6c0de-1b2c-4d3e-8f40-5a6b7c8d9e01",
    "providerId": "prov_1",
    "consumerId": "cons_1",
    "cancelledBy": "CONSUMER",
    "paymentMode": "PAY_UPFRONT"
  }
}
```

## payment.succeeded

Published by **payment** when money is captured. Consumers: reservation (`PENDING -> CONFIRMED`, or a refund request
if it already expired), notification.

| Field | Type |
|---|---|
| `paymentId`, `reservationId` | string |
| `amount` | decimal string |
| `currency` | `EUR` \| `MKD` |

```json
{
  "id": "bf5b3f7c-ad5e-4ebb-95b8-6d4f3b6c9a06",
  "type": "payment.succeeded",
  "version": 1,
  "occurredAt": "2026-12-10T09:05:00.000Z",
  "correlationId": "0e2a6a4c-3a43-4f0e-8d57-1d6b4c8a9b10",
  "tenantId": "prov_1",
  "payload": {
    "paymentId": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
    "reservationId": "a3f6c0de-1b2c-4d3e-8f40-5a6b7c8d9e01",
    "amount": "1500.00",
    "currency": "MKD"
  }
}
```

## payment.failed

Published by **payment** when the checkout was declined. Consumers: reservation (`PENDING -> CANCELLED`, slot freed).

| Field | Type |
|---|---|
| `paymentId`, `reservationId` | string |
| `reason` | string |

```json
{
  "id": "c06c4a8d-be6f-4fcc-a6c9-7e5a4c7dab07",
  "type": "payment.failed",
  "version": 1,
  "occurredAt": "2026-12-10T09:05:00.000Z",
  "correlationId": "0e2a6a4c-3a43-4f0e-8d57-1d6b4c8a9b10",
  "tenantId": "prov_1",
  "payload": {
    "paymentId": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
    "reservationId": "a3f6c0de-1b2c-4d3e-8f40-5a6b7c8d9e01",
    "reason": "DECLINED"
  }
}
```

## payment.refund_requested

Published by **reservation** when a payment succeeded for a reservation that is already `EXPIRED` or `CANCELLED`.
Consumers: payment (`SUCCEEDED -> REFUNDED`).

| Field | Type |
|---|---|
| `reservationId`, `paymentId` | string |
| `reason` | `LATE_PAYMENT` |

```json
{
  "id": "d17d5b9e-cf70-40dd-b7da-8f6b5d8ebc08",
  "type": "payment.refund_requested",
  "version": 1,
  "occurredAt": "2026-12-10T09:16:00.000Z",
  "correlationId": "0e2a6a4c-3a43-4f0e-8d57-1d6b4c8a9b10",
  "tenantId": "prov_1",
  "payload": {
    "reservationId": "a3f6c0de-1b2c-4d3e-8f40-5a6b7c8d9e01",
    "paymentId": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
    "reason": "LATE_PAYMENT"
  }
}
```

## payment.refunded

Published by **payment** when a refund was written to the ledger. Consumers: notification.

| Field | Type |
|---|---|
| `paymentId`, `reservationId` | string |
| `amount` | decimal string |
| `currency` | `EUR` \| `MKD` |
| `reason` | `LATE_PAYMENT` \| `CANCELLED` |

```json
{
  "id": "e28e6caf-d081-41ee-88eb-9a7c6e9fcd09",
  "type": "payment.refunded",
  "version": 1,
  "occurredAt": "2026-12-10T09:16:01.000Z",
  "correlationId": "0e2a6a4c-3a43-4f0e-8d57-1d6b4c8a9b10",
  "tenantId": "prov_1",
  "payload": {
    "paymentId": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
    "reservationId": "a3f6c0de-1b2c-4d3e-8f40-5a6b7c8d9e01",
    "amount": "1500.00",
    "currency": "MKD",
    "reason": "LATE_PAYMENT"
  }
}
```

## Provider webhooks (external, not on RabbitMQ)

These are **not** events of this system. They are HTTP calls from the payment provider (MockPay, later Stripe) to
`POST /webhooks/:provider` on the `payment` service. They never touch the `reservation.events` exchange, have no
envelope, no outbox and no `processed_message` row; `payment` makes them idempotent with `payment.webhook_event`
(`event_id`) and turns them into the real events above (`payment.succeeded`, `payment.failed`, `payment.refunded`).
Delivery is at-least-once with retries (MockPay: 2, 5, 10, 30, 60, 60... s for up to 15 minutes, same `id` every
time) and may be out of order.

Signature header: `MockPay-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`, tolerance
300 s. Body: `{id, type, createdAt, data}`.

| Webhook `type` | Direction | Transport | Normalized in `payment` | Resulting internal event |
|---|---|---|---|---|
| `checkout.succeeded` | MockPay → `payment` | HTTP, external | `succeeded` (`providerPaymentId = data.paymentId`) | `payment.succeeded` (or ledger `SUCCEEDED` + `REFUNDED` and `payment.refunded` if the payment is already `CANCELLED`) |
| `checkout.failed` | MockPay → `payment` | HTTP, external | `failed` (`data.failureCode`: `card_declined`, `insufficient_funds`) | `payment.failed` (ignored when the payment is already `SUCCEEDED`) |
| `checkout.expired` | MockPay → `payment` | HTTP, external | `failed` | `payment.failed` (`DECLINED`); MockPay sends it only after an explicit expire call, which `payment` does not make for MockPay |
| `refund.succeeded` | MockPay → `payment` | HTTP, external | `refunded` | none; closes the `provider_refund` row (`SUBMITTED` → `SUCCEEDED`) |

Responses: `200 {"status":"ok","result":"applied"|"duplicate"|"ignored"}` after the transaction committed, `401` bad
or missing signature, `404` unknown or inactive provider name, `422` amount or currency mismatch.
