# Прилог: `.proto` датотеки

Целите датотеки од `packages/proto/proto/`, копирани без измени. Правило за развој: само додавање (нови полиња со нови
броеви, нови RPC и пораки; никогаш преименување, преброување или бришење). Главниот документ: [arhitektura.md](arhitektura.md), дел 6.1.

## `common.proto`

```proto
syntax = "proto3";

package rd.common.v1;

import "google/protobuf/timestamp.proto";

// Conventions (apply to every .proto in this package family):
//  - Ids are strings (uuid, or the auth user id for providers/consumers).
//  - Decimals are strings with 2 decimals ("1500.00"); never float.
//  - Instants are google.protobuf.Timestamp (UTC). Local dates ("2026-12-10") and times of day ("09:30") are strings.
//  - Nullable scalars are `optional`. Absent = null in the monolith's JSON.
//  - The caller identity is NOT in request bodies: it travels in gRPC metadata (x-actor-id, x-actor-role, x-tenant-id,
//    x-correlation-id, x-request-id). Ids in request bodies that duplicate it are validated against it.
//  - Errors: gRPC status + trailers x-error-code / x-http-status (see @rd/service-kit).
//  - Evolution is add-only: new fields with new numbers, new RPCs, new messages. Never rename, renumber or remove.

enum Role {
  ROLE_UNSPECIFIED = 0;
  PROVIDER = 1;
  CONSUMER = 2;
  ADMIN = 3;
}

enum Currency {
  CURRENCY_UNSPECIFIED = 0;
  EUR = 1;
  MKD = 2;
}

// Per-service payment mode (also the reservation's snapshot).
enum PaymentMode {
  PAYMENT_MODE_UNSPECIFIED = 0;
  FREE = 1;
  PAY_ON_SITE = 2;
  PAY_UPFRONT = 3;
}

message Money {
  string amount = 1;  // decimal string, 2 decimals
  Currency currency = 2;
}

// Resolved caller (monolith `Actor`).
message Actor {
  string user_id = 1;
  optional Role role = 2;           // unset = signed in but not onboarded
  optional string provider_id = 3;  // = user_id when role is PROVIDER
  optional string consumer_id = 4;  // = user_id when role is CONSUMER
}

message PageRequest {
  int32 page = 1;       // 1-based; 0 = default (1)
  int32 page_size = 2;  // 0 = default (20), max 50
}

message PageInfo {
  int32 page = 1;
  int32 page_size = 2;
  int32 total = 3;
}

// Half-open instant range [start_at, end_at).
message TimeRange {
  google.protobuf.Timestamp start_at = 1;
  google.protobuf.Timestamp end_at = 2;
}

message Empty {}
```

## `auth.proto`

```proto
syntax = "proto3";

package rd.auth.v1;

import "common.proto";
import "google/protobuf/timestamp.proto";

// auth service (gRPC 50051). Better Auth itself is served over HTTP (3010).
service AuthService {
  // Cookie header of the browser request -> session + role. Invalid/expired -> UNAUTHENTICATED.
  rpc ValidateSession(ValidateSessionRequest) returns (Session);
  // POST /api/accounts/onboarding. Provider onboarding calls Catalog.CreateProvider first. Errors: ROLE_ALREADY_SET,
  // SLUG_TAKEN, VALIDATION_FAILED, UPSTREAM_UNAVAILABLE.
  rpc Onboard(OnboardRequest) returns (rd.common.v1.Actor);
  // GET /api/accounts/me (the provider part {slug,timeZone} is composed by the gateway from Catalog.GetProvider).
  rpc GetAccount(GetAccountRequest) returns (Account);
  // PATCH /api/accounts/me (Consumer only).
  rpc UpdateProfile(UpdateProfileRequest) returns (Account);
  // Display names/emails for provider-facing lists (GET /api/provider/reservations). Unknown ids are omitted.
  rpc GetConsumerNames(GetConsumerNamesRequest) returns (GetConsumerNamesResponse);
}

message ValidateSessionRequest {
  string cookie_header = 1;  // raw `Cookie` header
}

message Session {
  string user_id = 1;
  string name = 2;
  string email = 3;
  optional rd.common.v1.Role role = 4;  // unset = not onboarded yet
  optional string provider_id = 5;
  optional string consumer_id = 6;
  optional google.protobuf.Timestamp expires_at = 7;
}

message OnboardRequest {
  string user_id = 1;
  rd.common.v1.Role role = 2;     // PROVIDER or CONSUMER
  optional string slug = 3;       // required for PROVIDER
  optional string time_zone = 4;  // required for PROVIDER (IANA)
}

message GetAccountRequest {
  string user_id = 1;
}

message ConsumerProfile {
  optional string date_of_birth = 1;  // "YYYY-MM-DD"
}

message Account {
  string user_id = 1;
  string name = 2;
  string email = 3;
  optional rd.common.v1.Role role = 4;
  optional string provider_id = 5;
  optional ConsumerProfile consumer = 6;  // set when role = CONSUMER
}

message UpdateProfileRequest {
  string user_id = 1;
  optional string name = 2;
  optional string date_of_birth = 3;  // "YYYY-MM-DD"
  bool clear_date_of_birth = 4;       // monolith `dateOfBirth: null`
}

message GetConsumerNamesRequest {
  repeated string ids = 1;
}

message GetConsumerNamesResponse {
  map<string, string> names = 1;   // consumer id -> display name
  map<string, string> emails = 2;  // consumer id -> email
}
```

## `catalog.proto`

```proto
syntax = "proto3";

package rd.catalog.v1;

import "common.proto";
import "google/protobuf/timestamp.proto";

// catalog service (gRPC 50052): providers, fee, services, schedule, exceptions, booking context.
// Provider-management RPCs (GetSettings .. DeleteException) require x-actor-role = PROVIDER and
// provider_id == x-actor-id, else FORBIDDEN. Public RPCs need no actor.
service CatalogService {
  // Called by auth on provider onboarding. Idempotent on provider_id; also creates the default fee (0).
  // Another id owning the slug -> SLUG_TAKEN.
  rpc CreateProvider(CreateProviderRequest) returns (Provider);
  rpc GetProvider(GetProviderRequest) returns (Provider);
  rpc GetProviderBySlug(GetProviderBySlugRequest) returns (Provider);
  // GET /api/providers/:slug (public profile + non-archived services).
  rpc GetPublicProvider(GetProviderBySlugRequest) returns (PublicProvider);
  // GET /api/providers
  rpc ListProviders(ListProvidersRequest) returns (ListProvidersResponse);

  rpc GetSettings(GetSettingsRequest) returns (Settings);
  rpc UpdateSettings(UpdateSettingsRequest) returns (Settings);

  rpc ListServices(ListServicesRequest) returns (ListServicesResponse);
  rpc CreateService(CreateServiceRequest) returns (Service);
  rpc UpdateService(UpdateServiceRequest) returns (Service);
  rpc ArchiveService(ArchiveServiceRequest) returns (Service);

  rpc GetSchedule(GetScheduleRequest) returns (Schedule);
  rpc ReplaceSchedule(ReplaceScheduleRequest) returns (Schedule);

  rpc ListExceptions(ListExceptionsRequest) returns (ListExceptionsResponse);
  rpc CreateException(CreateExceptionRequest) returns (ProviderException);
  rpc DeleteException(DeleteExceptionRequest) returns (rd.common.v1.Empty);

  rpc GetFee(GetFeeRequest) returns (Fee);

  // Used by reservation (slots, create). Same rules as the monolith's getBookingContext: unknown/archived service ->
  // SERVICE_NOT_BOOKABLE, mixed currencies -> MIXED_CURRENCY, unknown provider -> NOT_FOUND.
  rpc GetBookingContext(GetBookingContextRequest) returns (BookingContext);
}

// ---- provider

// Monolith `GET/PATCH /api/provider/settings` body.
message Settings {
  string slug = 1;
  optional string bio = 2;
  string time_zone = 3;
  int32 cancellation_cutoff_minutes = 4;
  int32 min_notice_minutes = 5;
  int32 max_advance_days = 6;
  int32 pending_hold_minutes = 7;
  bool auto_confirm = 8;
}

message Provider {
  string id = 1;            // = auth user id
  string display_name = 2;  // copy of the account name
  Settings settings = 3;
}

message CreateProviderRequest {
  string provider_id = 1;
  string slug = 2;
  string time_zone = 3;
  string display_name = 4;
}

message GetProviderRequest {
  string provider_id = 1;
}

message GetProviderBySlugRequest {
  string slug = 1;
}

message PublicProvider {
  string slug = 1;
  string name = 2;
  optional string bio = 3;
  string time_zone = 4;
  repeated Service services = 5;  // non-archived, oldest first
  string id = 6;                  // extra (not in the monolith JSON)
}

message ListProvidersRequest {
  optional string query = 1;
  rd.common.v1.PageRequest page = 2;
}

message DirectoryEntry {
  string slug = 1;
  string name = 2;
  optional string bio = 3;
}

message ListProvidersResponse {
  repeated DirectoryEntry items = 1;
  rd.common.v1.PageInfo page = 2;
}

message GetSettingsRequest {
  string provider_id = 1;
}

// Partial update: unset field = unchanged.
message UpdateSettingsRequest {
  string provider_id = 1;
  optional string slug = 2;
  optional string bio = 3;
  bool clear_bio = 4;  // monolith `bio: null`
  optional string time_zone = 5;
  optional int32 cancellation_cutoff_minutes = 6;
  optional int32 min_notice_minutes = 7;
  optional int32 max_advance_days = 8;
  optional int32 pending_hold_minutes = 9;
  optional bool auto_confirm = 10;
}

// ---- services

message Service {
  string id = 1;
  string title = 2;
  string price = 3;  // "1500.00"
  rd.common.v1.Currency currency = 4;
  int32 duration = 5;  // minutes
  int32 buffer_minutes = 6;
  rd.common.v1.PaymentMode payment_mode = 7;
  optional google.protobuf.Timestamp archived_at = 8;
}

message ListServicesRequest {
  string provider_id = 1;
  bool include_archived = 2;
}

message ListServicesResponse {
  repeated Service items = 1;
}

message CreateServiceRequest {
  string provider_id = 1;
  string title = 2;
  string price = 3;
  optional rd.common.v1.Currency currency = 4;         // default EUR
  int32 duration = 5;
  optional int32 buffer_minutes = 6;                   // default 0
  optional rd.common.v1.PaymentMode payment_mode = 7;  // default FREE
}

message UpdateServiceRequest {
  string provider_id = 1;
  string id = 2;
  optional string title = 3;
  optional string price = 4;
  optional rd.common.v1.Currency currency = 5;
  optional int32 duration = 6;
  optional int32 buffer_minutes = 7;
  optional rd.common.v1.PaymentMode payment_mode = 8;
}

message ArchiveServiceRequest {
  string provider_id = 1;
  string id = 2;
}

// ---- schedule

message ScheduleInterval {
  int32 day_of_week = 1;  // 0..6
  string start = 2;       // "HH:mm" in the provider's time zone
  string end = 3;
}

message Schedule {
  repeated ScheduleInterval intervals = 1;
}

message GetScheduleRequest {
  string provider_id = 1;
}

message ReplaceScheduleRequest {
  string provider_id = 1;
  repeated ScheduleInterval intervals = 2;
}

// ---- exceptions

message ProviderException {
  string id = 1;
  google.protobuf.Timestamp start_at = 2;
  google.protobuf.Timestamp end_at = 3;
  optional string reason = 4;
}

message ListExceptionsRequest {
  string provider_id = 1;
  optional google.protobuf.Timestamp from = 2;  // default now
  optional google.protobuf.Timestamp to = 3;    // default from + 90 days
}

message ListExceptionsResponse {
  repeated ProviderException items = 1;
}

message CreateExceptionRequest {
  string provider_id = 1;
  google.protobuf.Timestamp start_at = 2;
  google.protobuf.Timestamp end_at = 3;
  optional string reason = 4;
}

message DeleteExceptionRequest {
  string provider_id = 1;
  string id = 2;
}

// ---- fee (platform fee charged to the provider; fixed amount, default 0)

message Fee {
  string id = 1;
  string provider_id = 2;
  string amount = 3;  // "0.00"
  optional string description = 4;
}

message GetFeeRequest {
  string provider_id = 1;
}

// ---- booking context (monolith `BookingContext` + slug, name, fee)

message GetBookingContextRequest {
  string provider_id = 1;
  repeated string service_ids = 2;
}

message BookingProvider {
  string id = 1;
  string slug = 2;
  string name = 3;
  string time_zone = 4;
  int32 cancellation_cutoff_minutes = 5;
  int32 min_notice_minutes = 6;
  int32 max_advance_days = 7;
  int32 pending_hold_minutes = 8;
  bool auto_confirm = 9;
}

message BookingService {
  string id = 1;
  string title = 2;
  string price = 3;
  rd.common.v1.Currency currency = 4;
  int32 duration = 5;
  int32 buffer_minutes = 6;
  rd.common.v1.PaymentMode payment_mode = 7;
}

message BookingFee {
  string id = 1;
  string amount = 2;
}

message BookingContext {
  BookingProvider provider = 1;
  repeated BookingService services = 2;  // in the order of service_ids
  repeated ScheduleInterval schedule = 3;
  repeated rd.common.v1.TimeRange exceptions = 4;  // only exceptions ending after now()
  BookingFee fee = 5;
}
```

## `reservation.proto`

```proto
syntax = "proto3";

package rd.reservation.v1;

import "common.proto";
import "google/protobuf/timestamp.proto";

// reservation service (gRPC 50053). Actor comes from metadata. Mutations that the monolith protected with
// `Idempotency-Key` carry it as a field (1-100 chars, else IDEMPOTENCY_KEY_REQUIRED).
service ReservationService {
  // GET /api/providers/:slug/slots (gateway resolves the slug via Catalog first).
  rpc GetSlots(GetSlotsRequest) returns (SlotsResponse);
  // POST /api/providers/:slug/reservations (Consumer)
  rpc CreateReservation(CreateReservationRequest) returns (ReservationResult);
  // POST /api/reservations/:id/cancel (Consumer or Provider)
  rpc CancelReservation(CancelReservationRequest) returns (ReservationResult);
  // POST /api/reservations/:id/reschedule (Consumer)
  rpc RescheduleReservation(RescheduleReservationRequest) returns (RescheduleResult);
  // POST /api/provider/reservations/:id/confirm (Provider). PAY_UPFRONT + PENDING -> PAYMENT_REQUIRED.
  rpc ConfirmReservation(ProviderReservationActionRequest) returns (Reservation);
  // POST /api/provider/reservations/:id/no-show (Provider)
  rpc MarkNoShow(ProviderReservationActionRequest) returns (Reservation);
  // GET /api/provider/reservations (Provider)
  rpc ListProviderReservations(ListProviderReservationsRequest) returns (ListProviderReservationsResponse);
  // GET /api/me/reservations (Consumer)
  rpc ListConsumerReservations(ListConsumerReservationsRequest) returns (ListConsumerReservationsResponse);
  // Access: the reservation's consumer, its provider, or ADMIN; else NOT_FOUND. Used by the payment route.
  rpc GetReservation(GetReservationRequest) returns (Reservation);
  // POST /api/reservations/:id/rating (Consumer)
  rpc RateReservation(RateReservationRequest) returns (Rating);
  // GET /api/providers/:slug/ratings (public)
  rpc ListRatings(ListRatingsRequest) returns (ListRatingsResponse);
}

enum ReservationStatus {
  RESERVATION_STATUS_UNSPECIFIED = 0;
  PENDING = 1;
  CONFIRMED = 2;
  COMPLETED = 3;
  CANCELLED = 4;
  EXPIRED = 5;
  NO_SHOW = 6;
}

message ReservationServiceRef {
  string id = 1;
  string title = 2;
}

// Monolith `ReservationResponse` (id, providerSlug, status, startAt, endAt, expiresAt, price, currency, services)
// plus fields the saga and the payment route need. The gateway returns only the monolith fields.
message Reservation {
  string id = 1;
  string provider_slug = 2;
  ReservationStatus status = 3;
  google.protobuf.Timestamp start_at = 4;
  google.protobuf.Timestamp end_at = 5;  // excludes the buffer
  optional google.protobuf.Timestamp expires_at = 6;
  string price = 7;
  rd.common.v1.Currency currency = 8;
  repeated ReservationServiceRef services = 9;
  // extras
  string provider_id = 10;
  string consumer_id = 11;
  rd.common.v1.PaymentMode payment_mode = 12;
  string fee_amount = 13;
}

// `http_status` is what the monolith returned (201 for create/reschedule, 200 for cancel; replays return the stored
// status).
message ReservationResult {
  int32 http_status = 1;
  Reservation reservation = 2;
}

message RescheduleResult {
  int32 http_status = 1;
  Reservation cancelled = 2;
  Reservation created = 3;
}

// ---- slots

message GetSlotsRequest {
  string provider_id = 1;
  repeated string service_ids = 2;
  string from = 3;         // local date YYYY-MM-DD in `tz`, inclusive
  string to = 4;           // inclusive, at most 31 days after `from` (RANGE_TOO_LARGE)
  optional string tz = 5;  // default: provider's time zone
}

// Rendered in `tz` with offset, exactly as the monolith's JSON (e.g. "2026-12-10T09:00:00+01:00").
message Slot {
  string start_at = 1;
  string end_at = 2;
}

message SlotsResponse {
  string provider_tz = 1;
  string tz = 2;
  int32 duration_min = 3;
  int32 buffer_min = 4;
  repeated Slot slots = 5;
}

// ---- lifecycle

message CreateReservationRequest {
  string provider_id = 1;
  string consumer_id = 2;  // must equal x-actor-id
  repeated string service_ids = 3;
  google.protobuf.Timestamp start_at = 4;
  string idempotency_key = 5;
}

message CancelReservationRequest {
  string reservation_id = 1;
  string idempotency_key = 2;
  optional string reason = 3;
}

message RescheduleReservationRequest {
  string reservation_id = 1;
  repeated string service_ids = 2;  // empty = same services as the reservation being rescheduled
  google.protobuf.Timestamp start_at = 3;
  string idempotency_key = 4;
}

message ProviderReservationActionRequest {
  string provider_id = 1;  // must equal x-actor-id
  string reservation_id = 2;
}

message GetReservationRequest {
  string reservation_id = 1;
}

// ---- lists

message ListProviderReservationsRequest {
  string provider_id = 1;
  optional google.protobuf.Timestamp from = 2;  // default now
  optional google.protobuf.Timestamp to = 3;    // default from + 30 days; max span 93 days
  repeated ReservationStatus statuses = 4;
}

// Monolith provider list item. `consumer` {name,email} is filled by the gateway from Auth.GetConsumerNames.
message ProviderReservationItem {
  string id = 1;
  ReservationStatus status = 2;
  google.protobuf.Timestamp start_at = 3;
  google.protobuf.Timestamp end_at = 4;
  optional google.protobuf.Timestamp expires_at = 5;
  string price = 6;
  rd.common.v1.Currency currency = 7;
  repeated ReservationServiceRef services = 8;
  string consumer_id = 9;
  rd.common.v1.PaymentMode payment_mode = 10;
}

message ListProviderReservationsResponse {
  repeated ProviderReservationItem items = 1;
}

message ListConsumerReservationsRequest {
  string consumer_id = 1;                       // must equal x-actor-id
  optional google.protobuf.Timestamp from = 2;  // default now - 30 days
  optional google.protobuf.Timestamp to = 3;    // default now + 365 days; max span 400 days
  repeated ReservationStatus statuses = 4;
}

message ProviderRef {
  string slug = 1;
  string name = 2;
}

message ConsumerReservationItem {
  string id = 1;
  ProviderRef provider = 2;
  ReservationStatus status = 3;
  google.protobuf.Timestamp start_at = 4;
  google.protobuf.Timestamp end_at = 5;
  optional google.protobuf.Timestamp expires_at = 6;
  string price = 7;
  rd.common.v1.Currency currency = 8;
  repeated ReservationServiceRef services = 9;
  bool rated = 10;
  // extras
  string provider_id = 11;
  rd.common.v1.PaymentMode payment_mode = 12;
}

message ListConsumerReservationsResponse {
  repeated ConsumerReservationItem items = 1;
}

// ---- ratings

message RateReservationRequest {
  string reservation_id = 1;
  string consumer_id = 2;  // must equal x-actor-id
  int32 score = 3;         // 1..5
  optional string comment = 4;
}

message Rating {
  string reservation_id = 1;
  int32 score = 2;
  optional string comment = 3;
  google.protobuf.Timestamp created_at = 4;
}

message ListRatingsRequest {
  string provider_id = 1;
  rd.common.v1.PageRequest page = 2;
}

message RatingItem {
  int32 score = 1;
  optional string comment = 2;
  google.protobuf.Timestamp created_at = 3;
}

message ListRatingsResponse {
  optional double average = 1;     // unset when there are no ratings; rounded to 2 decimals
  int32 count = 2;
  rd.common.v1.PageInfo page = 3;  // page.total is unused (see count)
  repeated RatingItem items = 4;
}
```

## `payment.proto`

```proto
syntax = "proto3";

package rd.payment.v1;

import "common.proto";
import "google/protobuf/timestamp.proto";

// payment service (gRPC 50054). The MockPay checkout page and the webhook are HTTP on 3040, not gRPC.
// Payment rows are RLS-protected: callers set x-tenant-id = the reservation's provider id.
service PaymentService {
  // GET /api/reservations/:id/payment. Access: the reservation's consumer or provider (x-actor-*); the gateway has
  // already checked via Reservation.GetReservation. No payment yet -> NOT_FOUND (gateway: 404 PAYMENT_NOT_READY).
  rpc GetPaymentForReservation(GetPaymentForReservationRequest) returns (Payment);
  // Provider-facing ledger (optional UI). provider_id must equal x-actor-id.
  rpc ListLedger(ListLedgerRequest) returns (ListLedgerResponse);
}

enum PaymentStatus {
  PAYMENT_STATUS_UNSPECIFIED = 0;
  PENDING = 1;
  SUCCEEDED = 2;
  FAILED = 3;
  CANCELLED = 4;
  REFUNDED = 5;
}

// Values carry a LEDGER_ prefix (proto enum values are package-scoped); strip it for the DB/JSON name.
enum LedgerStatus {
  LEDGER_STATUS_UNSPECIFIED = 0;
  LEDGER_PENDING = 1;
  LEDGER_SUCCEEDED = 2;
  LEDGER_COMPLETED = 3;
  LEDGER_FAILED = 4;
  LEDGER_REFUNDED = 5;
}

message Payment {
  string id = 1;
  string reservation_id = 2;
  PaymentStatus status = 3;
  string amount = 4;
  rd.common.v1.Currency currency = 5;
  optional string checkout_url = 6;  // set while PENDING
  google.protobuf.Timestamp created_at = 7;
  google.protobuf.Timestamp updated_at = 8;
  // extras
  string provider_id = 9;
  string consumer_id = 10;
  string fee_amount = 11;
  optional google.protobuf.Timestamp expires_at = 12;
}

message GetPaymentForReservationRequest {
  string reservation_id = 1;
}

message LedgerEntry {
  string id = 1;
  string payment_id = 2;
  string reservation_id = 3;
  LedgerStatus status = 4;
  string amount = 5;  // gross
  string platform_fee = 6;
  string service_cost = 7;  // amount - platform_fee
  rd.common.v1.Currency currency = 8;
  google.protobuf.Timestamp created_at = 9;
}

message ListLedgerRequest {
  string provider_id = 1;
  rd.common.v1.PageRequest page = 2;
}

message ListLedgerResponse {
  repeated LedgerEntry items = 1;
  rd.common.v1.PageInfo page = 2;
}
```

## `health.proto`

```proto
syntax = "proto3";

// Standard gRPC health checking protocol (https://github.com/grpc/grpc/blob/master/doc/health-checking.md).
package grpc.health.v1;

message HealthCheckRequest {
  string service = 1;
}

message HealthCheckResponse {
  enum ServingStatus {
    UNKNOWN = 0;
    SERVING = 1;
    NOT_SERVING = 2;
    SERVICE_UNKNOWN = 3;
  }
  ServingStatus status = 1;
}

service Health {
  rpc Check(HealthCheckRequest) returns (HealthCheckResponse);
  rpc Watch(HealthCheckRequest) returns (stream HealthCheckResponse);
}
```
