---
marp: true
theme: default
paginate: true
lang: mk
title: Дистрибуиран систем за онлајн резервации на термини
---

<!--
Слајдови на македонски (Marp: `npx @marp-team/marp-cli docs/presentation/slides.md --pdf`, или VS Code додаток
„Marp for VS Code“; може и како обичен Markdown). Секој слајд ја поврзува тврдњата со код, тест или скрипта.
Белешките на говорникот се во HTML коментарите под секој слајд. Сценарио за демото: demo-runbook.md.
-->

# Дистрибуиран систем за онлајн резервации на термини

Предмет: Дистрибуирани системи · Фаза 2: архитектура на системот

Студент: **Глигорчо Трајков**

Код: `reservation-engine-distributed` (таг `v1.1-mockpay`) · Документ: `docs/architecture/arhitektura.md`

<!-- Една реченица: монолит за резервации, разделен на седум сервиси (плус MockPay како надворешен провајдер) со асинхрони настани, saga и доказани отказни сценарија. -->

---

## 1. Проблем

- Давател нуди услуги и термини, клиент резервира и **плаќа однапред**.
- Проблеми што постојат само во дистрибуиран систем:
  - двајца истовремено за ист термин;
  - плаќањето е надворешно и бавно: задржување на термин додека не се плати, истекување, задоцнето плаќање;
  - плаќање и резервација се во различни бази: нема една трансакција;
  - сервис може да падне во средина на операција.
- Почетна точка: работен **монолит** (NestJS + Prisma + Next.js) со ист API и Playwright тестови.

<!-- Монолитот не го решава плаќањето како saga низ повеќе сервиси; тоа е новото во овој проект. Види 1 во документот. -->

---

## 2. Архитектура

```text
 Прелистувач ──► web :3001 ──► gateway :3000 ──gRPC──► auth        :50051  ─┐
                                   │                    catalog     :50052   │ посебна
                                   │                    reservation :50053 x2│ база и
                                   └────────────────►   payment     :50054   │ DB улога
                                                         notification :3050  ─┘ по сервис
   reservation ──gRPC GetBookingContext──► catalog
   auth ──gRPC CreateProvider──► catalog
   auth / reservation / payment ──outbox──► RabbitMQ (reservation.events) ──► потрошувачи
   payment ──HTTP──► MockPay :3060 ──потпишан webhook──► payment
```

- Единствен влез: `gateway` (REST како монолитот → gRPC).
- PostgreSQL 16, **една база и една улога по сервис**; нема споделени табели, туѓи податоци = id + snapshot.
- Сè се стартува со `pnpm stack:up` (Docker Compose, профил `app`).

<!-- Дијаграми: документ 3.2 (C4), 5 (податоци), 11.2 (распоредување). -->

---

## 3. Сервиси и сопственост на податоци

| Сервис | Одговорност | База |
|---|---|---|
| `gateway` | сесија, REST → gRPC, rate limit | нема |
| `auth` | Better Auth, улоги, onboarding | `auth_db` |
| `catalog` | даватели, услуги, распоред, провизија | `catalog_db` |
| `reservation` | слотови, резервации, sweeper, оценки | `reservation_db` |
| `payment` | плаќање, адаптер кон провајдер, ledger само за додавање, outbox за враќања | `payment_db` |
| `mockpay` | надворешен платежен провајдер (симулиран, во меморија) | нема |
| `notification` | известувања (чист потрошувач) | `notification_db` |

- RLS по `provider_id` (fail-closed), `NOSUPERUSER`/`NOBYPASSRLS` улоги за работа.
- Код: `apps/*`, шеми `apps/*/prisma/schema.prisma`.

<!-- Зошто микросервиси и кога не би биле оправдани: документ 3.3. -->

---

## 4. Комуникација

| | Синхроно | Асинхроно |
|---|---|---|
| Технологија | **gRPC + Protobuf** (36 RPC) | **RabbitMQ + JSON** (9 настани) |
| Кога | прашање што бара одговор | факт што се случил |
| Грешка | рок 2 s, `503`/`504` | трајна опашка, retry, DLQ |

- Дозволени синхрони зависности: `gateway → сите`, `reservation → catalog`, `auth → catalog`.
- Метаподатоци на секој повик: `x-correlation-id`, `x-request-id`, `x-actor-*`, `x-tenant-id`.
- Контракти: `packages/proto` (`.proto`), `packages/contracts` (zod шеми на настаните).

<!-- RabbitMQ наспроти Kafka: документ 12.2. Топологија: 6.2, `infra/rabbitmq/definitions.json`. -->

---

## 5. Saga за резервација со плаќање (хореографија)

```text
 Клиент ─► reservation: PENDING (hold, expires_at) ──reservation.held──► payment: PENDING ─(работник)─► MockPay: сесија
 Клиент ─► MockPay (:3060): картичка 4242… ─webhook (потпис, повторни обиди)─► payment: SUCCEEDED ──payment.succeeded──► reservation: CONFIRMED
                картичка 4000…0002 ─► payment.failed ───────────────────────► reservation: CANCELLED
                 нема плаќање ─► sweeper ─► EXPIRED ──reservation.expired──► payment: CANCELLED
```

- Нема централен координатор: секој сервис реагира на настани и објавува свои.
- Компензации: откажување, истекување, **враќање на пари** (3 патеки: задоцнето плаќање во два редоследи + откажување на платена).
- MockPay е надворешен систем: webhook-от се повторува додека `payment` не одговори 2xx, а дупликат и застарен настан се одбиваат (`webhook-retry.sh`, `webhook-duplicate.sh`). Враќањата одат преку outbox (`provider_refund`).
- Доказ: `scripts/demo/happy-path.sh`, `expire.sh`, `late-payment.sh`, `webhook-*.sh`; дијаграми 7.3 до 7.7.

<!-- Хореографија наспроти оркестрација: 7.2. -->

---

## 6. Сигурност на пораки

- **Transactional outbox:** настанот се запишува во иста трансакција со податокот; релеј објавува со потврда (`FOR UPDATE SKIP LOCKED`).
- **Идемпотентен потрошувач:** `processed_message` во иста трансакција со handler-от.
- **Retry и DLQ:** 4 доставувања (паузи 1 s, 5 s, 25 s), потоа `<svc>.events.dlq`; невалиден envelope директно во DLQ.
- **Неподреден редослед:** `reservation_closure` во `payment`.
- Алатки: `scripts/dlq.sh list|replay|purge`.
- Код/тестови: `packages/service-kit`, `dlq.int-spec.ts`, `scripts/demo/duplicate-message.sh`, `poison.sh`.

<!-- At-least-once + идемпотентност = ефективно exactly-once. Документ 8. -->

---

## 7. Конкурентност и отпорност

- **Двојна резервација:** exclusion constraint врз `tstzrange` + advisory lock по давател → `race.sh`: **1 x 201, 9 x 409**.
- **Две реплики** на `reservation`: gRPC `round_robin`, relay `SKIP LOCKED`, sweeper под `pg_try_advisory_xact_lock`.
- **Падови (демонстрирани со скрипти):**

| Пад | Однесување |
|---|---|
| `payment` | настаните чекаат во опашка; по рестарт saga продолжува |
| `catalog` | `503` веднаш (виси: `504` по 2 s); читање на резервации работи |
| дупликат порака | еден ефект |
| отровна порака | DLQ по една достава |

<!-- Табела на отказни сценарија: документ 13 и 7.11. -->

---

## 8. План за демо (≈ 12 минути)

1. `pnpm stack:up`, `docker compose ps` (две реплики), RabbitMQ UI.
2. `happy-path.sh`: saga + ист `correlationId` во настани и известувања.
3. `race.sh`: 10 паралелни, 1 победник.
4. `payment-down.sh`, `catalog-down.sh`: падови.
5. `duplicate-message.sh`, `poison.sh` + `dlq.sh list`.
6. Резултати од `expire.sh` и `late-payment.sh` (пуштени однапред).

Точни команди и резерва: `docs/presentation/demo-runbook.md`.

---

## 9. Резултати: JSON наспроти Protobuf

| | JSON | Protobuf |
|---|---:|---:|
| `reservation.held` (бајти) | 575 | **337** (41% помал) |
| `BookingContext` (бајти) | 1206 | **460** (62% помал) |
| кодирање `reservation.held` (µs) | **0.86** | 1.97 |
| декодирање `reservation.held` (µs) | **0.86** | 1.02 |
| кодирање / декодирање `BookingContext` (µs) | **2.30** / **3.05** | 5.07 / 3.42 |

- Protobuf е помал, но во Node **не е побрз** (вградениот JSON е оптимизиран; protobufjs работи со рефлексија).
- Разликите се микросекунди: изборот не е по брзина, туку по **контракт** (gRPC) и **читливост** (настани во JSON).
- `pnpm bench` · `scripts/bench/serialization.ts`

<!-- Метод: `pnpm bench`, 100.000 повторувања x 5 рунди, медијана. Документ 6.4. -->

---

## 10. Резултати: латенција низ gateway

| Барање (100 повици) | p50 | p95 |
|---|---:|---:|
| слотови | **12.4 ms** | 15.4 ms |
| резервација | **22.7 ms** | 28.9 ms |
| повик до `catalog` (директно) | 3.9 ms | 5.1 ms |

- Повикот до `catalog` е **31%** од слотовите и **17%** од резервацијата (медијана).
- Мерено со rate limit вклучен: слотови 1 на 1,1 s, резервации 1 на 6,2 s (лимит 60/мин и 10/мин), ~12 минути.
- `pnpm bench:latency` · `scripts/bench/latency.ts`

<!-- Метод: `pnpm bench:latency`; документ 6.5. -->

---

## 11. Имплементирано наспроти планирано

- Имплементирано: сите 6 сервиси, saga, outbox, DLQ + алатки, refund (3 патеки), реплики, `notification`, MockPay како посебен провајдер, 10 демо-скрипти, Playwright паритет (29 поминати).
- Не е имплементирано: read model на `catalog` во `reservation`, Consul, Stripe test режим, Debezium/CDC, Kafka.
- Ограничувања: еден хост, една PostgreSQL инстанца, доверба во метаподатоци (без mTLS), лимити во меморија.

Табела со отстапувања: документ 14.1. Идна работа: 15.2.

---

## 12. Лекции

- Распределената сложеност е во **редоследот и дупликатите**, не во повиците: секој handler мора да е точен за кој било редослед.
- Базата останува последна линија на одбрана (exclusion constraint, RLS, тригери), дури и со сервиси над неа.
- Тестирај отказите, не само среќната патека: интеграцијата и `smoke.sh` најдоа грешки што unit тестовите не ги најдоа (кеш на сесии за сметка без улога, `owner` RLS политики, заглавување без advisory lock).
- Мерењето ги менува очекувањата: Protobuf е помал, но не побрз во Node; цената на повикот до `catalog` е мерлива.

---

## Прашања

Код и документација: `reservation-engine-distributed`, таг `v1.1-mockpay`

`docs/architecture/arhitektura.md` · `docs/presentation/demo-runbook.md` · `scripts/demo/README.md`
