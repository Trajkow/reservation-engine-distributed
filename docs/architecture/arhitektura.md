# Дистрибуиран систем за онлајн резервации на термини: архитектура

*Студент: [Име Презиме, индекс] · Предмет: Дистрибуирани системи · Фаза 2: архитектура · Верзија: нацрт (D1a)*

> **Статус на документот.** Ова е нацрт заснован на планот (`docs/plan.md`, `docs/plans/`). Делот со `.proto`
> извадоци е илустративен и означен со `// нацрт`. Конечната верзија (D1b) ги усогласува извадоците, шемите и
> топологијата со вистинскиот код и ги додава доказите за инсталација.

Дијаграмите се во **Mermaid** (се прикажуваат директно на GitHub); копии како посебни датотеки има во
`docs/architecture/diagrams/*.mmd`. Технички идентификатори (имиња на сервиси, routing keys, табели, RPC) се
пишуваат на англиски во `code` фонт.

## Содржина

1. Вовед и проблем
2. Функционални и нефункционални барања
3. Архитектура на високо ниво
4. Компоненти
5. Податоци
6. Комуникација
7. Saga за резервација со плаќање
8. Сигурност на пораки
9. Конкурентност и конзистентност
10. Безбедност
11. Откривање на сервиси и распоредување
12. Технологии и готови решенија
13. Отказ и отпорност
14. План за имплементација
15. Ризици и ограничувања
16. Речник

---

## 1. Вовед и проблем

### 1.1 Проблем

Малите даватели на услуги (салони, ординации, студија, тренери) сè уште примаат термини по телефон или преку
социјални мрежи. Резултатот се двојни резервации, заборавени термини и неплатени закажувања. Потребен е систем во
кој давателот објавува услуги и работно време, а клиентот гледа слободни термини, резервира и плаќа однапред, без
двајца клиенти да го добијат истиот термин.

### 1.2 Корисници (улоги)

| Улога | Во кодот | Што прави |
|---|---|---|
| Давател | `Provider` (истовремено *tenant*) | Објавува услуги, неделен распоред и исклучоци, ги потврдува резервациите, ги означува `NO_SHOW` |
| Клиент | `Consumer` | Пребарува даватели, гледа слободни термини, резервира, плаќа, откажува, оценува |
| Администратор на платформата | `Admin` | Управува со платформата (во овој проект само улога, без посебен UI) |

Една сметка има точно една улога, која се доделува еднаш при „onboarding“ и потоа не се менува.

### 1.3 Од монолит кон дистрибуиран систем

Основата е завршена апликација, **модуларен монолит** (`reservation-engine`: NestJS + Prisma + PostgreSQL +
Next.js). Таа веќе има: најава и сесии (Better Auth), даватели со услуги и распоред, пресметка на слободни слотови,
резервации со статуси, идемпотентни клучеви, *sweeper* за истекување, правила во базата (exclusion constraint,
тригери, Row Level Security) и комплетен Next.js фронтенд со Playwright тестови. Плаќање постои само како празни
табели (`payment`, `ledger`); барањата за `PAY_UPFRONT` се одбиваат со 422.

Монолитот се распаѓа на независни сервиси, а селидбата се користи за да се изгради главната функција што во
монолитот недостасува: **плаќање однапред како saga низ повеќе сервиси**.

### 1.4 Зошто ова е проблем на дистрибуирани системи

| Проблем | Каде се јавува во системот |
|---|---|
| Конкурентен пристап до ист ресурс | Двајца клиенти истовремено го бараат истиот термин |
| Трансакција низ повеќе бази | Резервацијата (сервис `reservation`) и плаќањето (сервис `payment`) имаат посебни бази, па не постои една SQL трансакција |
| Делумен отказ | `payment` е паднат додека клиентот резервира |
| Повторени и неподредени пораки | Брокерот може да достави иста порака двапати; плаќање може да стигне по истекот на задржувањето |
| Конзистентност на податоци меѓу сервиси | Цена, траење и име на давател се копираат (snapshot), не се споделуваат |
| Набљудливост | Едно барање поминува низ 4 сервиси; потребен е `correlationId` |

---

## 2. Функционални и нефункционални барања

### 2.1 Функционални барања

| # | Барање | Улога |
|---|---|---|
| F1 | Регистрација, најава, одјава, избор на улога (onboarding) | сите |
| F2 | Јавен именик на даватели и профил на давател по `slug` | јавно |
| F3 | Давателот управува со услуги (цена, валута, траење, `buffer`, `payment_mode`), неделен распоред и исклучоци (празници, отсуство) | Давател |
| F4 | Давателот поставува правила: часовна зона, рок за откажување, минимално известување, максимален хоризонт, траење на задржување, автоматска потврда | Давател |
| F5 | Клиентот гледа слободни термини за избрани услуги | Клиент |
| F6 | Клиентот резервира еден или повеќе услуги во еден термин (со `Idempotency-Key`) | Клиент |
| F7 | **Плаќање однапред** (`PAY_UPFRONT`): термин се задржува, се плаќа, па се потврдува; неплатено задржување истекува | Клиент |
| F8 | Откажување (клиент, давател), преместување (откажување + нова резервација) | Клиент, Давател |
| F9 | Давателот потврдува (`PENDING → CONFIRMED`) и означува `NO_SHOW`; завршените резервации стануваат `COMPLETED` | Давател |
| F10 | Оценки (1 до 5, еднаш по `COMPLETED`) и јавен список на оценки | Клиент |
| F11 | Враќање на пари (refund) при задоцнето плаќање и при откажување на платена резервација | систем |
| F12 | Известувања за настаните од saga-та (опционален сервис) | систем |

### 2.2 Нефункционални барања

| # | Барање | Како се обезбедува |
|---|---|---|
| N1 | Нема двојна резервација на ист термин | `EXCLUDE USING gist` на `tstzrange` во `reservation_db` |
| N2 | Нема изгубени ниту удвоени ефекти | transactional outbox + идемпотентен потрошувач + retry/DLQ |
| N3 | Сервис може да падне среде резервација, а процесот продолжува по рестарт | трајни (durable) queues, persistent пораки, ручно `ack` |
| N4 | Изолација на tenant-и | Row Level Security по `app.provider_id`, посебни DB улоги без суперкорисник |
| N5 | Предвидливо време на одговор | рок (deadline) од **2 s** на секој gRPC повик; јасна грешка наместо чекање |
| N6 | Следливост | `x-correlation-id` и `x-request-id` во секој повик, настан и лог |
| N7 | Потполна компатибилност со постојниот фронтенд | gateway го чува REST API-то на монолитот 1:1 (`/api/*`, исто тело на грешка `{error, message}`) |
| N8 | Едноставно покренување | цел систем со една Compose команда |

---

## 3. Архитектура на високо ниво

### 3.1 C4 ниво 1: контекст

```mermaid
%% name: c4-context
flowchart LR
  provider["Давател<br/>(Provider)"]
  consumer["Клиент<br/>(Consumer)"]
  admin["Администратор<br/>(Admin)"]
  system["Систем за резервации<br/>(дистрибуиран)"]
  mockpay["MockPay<br/>симулиран платежен провајдер"]
  provider -->|"управува со услуги и распоред"| system
  consumer -->|"резервира и плаќа"| system
  admin -->|"администрација"| system
  system -->|"checkout"| mockpay
  mockpay -->|"webhook (HMAC)"| system
```

`MockPay` е надворешна компанија во улога на платежен провајдер; во проектот е симулиран внатре во сервисот
`payment` (види 4.5). Преку истиот интерфејс (checkout + потпишан webhook) може подоцна да се замени со Stripe test
режим.

### 3.2 C4 ниво 2: контејнери

```mermaid
%% name: c4-container
flowchart TB
  browser["Прелистувач"]
  subgraph entry["Влез"]
    web["web<br/>Next.js :3001"]
    gateway["gateway<br/>NestJS :3000<br/>REST во gRPC"]
  end
  subgraph svc["Сервиси (NestJS)"]
    auth["auth<br/>HTTP :3010, gRPC :50051"]
    catalog["catalog<br/>HTTP :3020, gRPC :50052"]
    reservation["reservation<br/>HTTP :3030, gRPC :50053"]
    payment["payment<br/>HTTP :3040, gRPC :50054<br/>+ MockPay"]
    notification["notification<br/>HTTP :3050<br/>(опционален)"]
  end
  mq[("RabbitMQ<br/>exchange reservation.events")]
  subgraph pg["PostgreSQL 16 (една инстанца, :5433 на хост)"]
    authdb[("auth_db")]
    catdb[("catalog_db")]
    resdb[("reservation_db")]
    paydb[("payment_db")]
    notdb[("notification_db")]
  end
  browser -->|"HTTP"| web
  web -->|"REST /api/*"| gateway
  gateway -->|"HTTP proxy /api/auth/*"| auth
  gateway -->|"gRPC"| auth
  gateway -->|"gRPC"| catalog
  gateway -->|"gRPC"| reservation
  gateway -->|"gRPC"| payment
  reservation -->|"gRPC GetBookingContext"| catalog
  auth -->|"gRPC CreateProvider"| catalog
  auth --> authdb
  catalog --> catdb
  reservation --> resdb
  payment --> paydb
  notification --> notdb
  auth -.->|"account.onboarded"| mq
  reservation <-.->|"reservation.* / payment.*"| mq
  payment <-.->|"payment.* / reservation.*"| mq
  mq -.->|"сите настани"| notification
  browser -->|"checkout страница"| payment
```

Полни линии се синхрони повици (HTTP/gRPC), испрекинати се асинхрони настани преку RabbitMQ.

### 3.3 Зошто микросервиси (и кога не би биле оправдани)

За вистински продукт од овој размер монолитот е често подобар избор. Овде архитектурата е цел на проектот, но
границите не се произволни. Критериуми по кои се цртани:

| Критериум | Примена |
|---|---|
| **Сопственост на податоци** | секоја група табели има еден сопственик; другите сервиси не читаат туѓа база |
| **Фреквенција на промени** | `payment` (интеграција со надворешен провајдер) се менува независно од `catalog` (CRUD) |
| **Изолација на откази** | падот на `payment` не ја запира прегледот на термини; падот на `notification` не влијае на ништо |
| **Различни гаранции** | `reservation` бара строга конзистентност (exclusion constraint), `payment` бара ненадоместлив ledger |
| **Природна асинхроност** | плаќањето е бавно и надворешно, па е модел на настани, не на блокирачки повик |

Цена на раздвојувањето: нема споделена трансакција (затоа saga), податоците се копираат (snapshot), мора да се
решат повторени пораки, и дебагирањето бара `correlationId`.

### 3.4 Границите на сервисите накратко

| Сервис | Сопственик на | Зошто посебно |
|---|---|---|
| `gateway` | ништо (кеш на сесии, бројачи за rate limit) | единствен влез; без бизнис логика |
| `auth` | идентитет: корисници, сесии, улоги | Better Auth ги поседува своите табели |
| `catalog` | даватели, услуги, распоред, исклучоци, провизија | претежно читање; извор на „booking context“ |
| `reservation` | резервации, оценки, идемпотентни клучеви | јадро: слотови, конкурентност, saga од страна на резервацијата |
| `payment` | плаќања и ledger | надворешна интеграција, финансиска евиденција |
| `notification` | евиденција на испратени известувања | чист потрошувач на настани |

---

## 4. Компоненти

Заеднички правила за сите сервиси:

- Секој сервис е NestJS апликација со HTTP (`/health`) и gRPC сервер (освен `gateway`, `notification`) и ги
  регистрира стандардните `grpc.health.v1.Health` проверки.
- Метаподатоци на секој внатрешен gRPC повик: `x-correlation-id`, `x-request-id`, `x-actor-id`, `x-actor-role`
  (`PROVIDER|CONSUMER|ADMIN`), `x-tenant-id` (id на давателот кога е познат). Рок: 2 s.
- Заеднички код во три пакета: `@rd/proto` (gRPC контракти), `@rd/contracts` (настани, zod), `@rd/service-kit`
  (конфигурација, лог, грешки, outbox, идемпотентен потрошувач, health).

Табела на пристаништа:

| Сервис | HTTP | gRPC |
|---|---|---|
| `gateway` | 3000 | нема |
| `web` | 3001 | нема |
| `auth` | 3010 (Better Auth + `/health`) | 50051 |
| `catalog` | 3020 | 50052 |
| `reservation` | 3030 | 50053 |
| `payment` | 3040 (`/health`, MockPay, webhook) | 50054 |
| `notification` | 3050 | нема |
| PostgreSQL | 5433 на хост (5432 во контејнер) | нема |
| RabbitMQ | 5672 (AMQP), 15672 (UI) | нема |

### 4.1 `gateway`

**Одговорност.** Единствена влезна точка за прелистувачот. Нема бизнис логика и нема база.

- Го сервира **истото REST API како монолитот** (`/api/*`): иста патека, исто JSON тело, исти статуси и исто тело
  на грешка `{error, message}`. Затоа фронтенд и Playwright тестовите остануваат валидни и служат како краен
  прифатен тест.
- Ги проксира `/api/auth/*` до `auth` (HTTP, `http-proxy-middleware`), зачувувајќи `Cookie`/`Set-Cookie`.
- Валидира сесија за секоја рута што бара корисник преку `Auth.ValidateSession(cookie)`; позитивен резултат се
  кешира 30 s во меморија, негативен не; при одјава записот се брише.
- Го валидира обликот на барањето (zod DTO од монолитот), го преведува HTTP во gRPC и gRPC грешка назад во HTTP.
- Генерира `x-request-id` и `x-correlation-id`, ги испраќа како gRPC метаподатоци и `X-Request-Id` го враќа во
  одговорот.
- Rate limiting (`@nestjs/throttler`), CORS за `FRONTEND_ORIGIN`, безбедносни заглавија, ограничување на големина
  на тело.
- Рути со `slug` (`/api/providers/:slug/...`): прво `Catalog.GetProviderBySlug`, потоа повик до сервисот-сопственик
  со `provider_id` и `x-tenant-id`.
- Композиции: `GET /api/accounts/me` = `Auth.GetAccount` + (за Давател) `Catalog.GetProvider`.

**HTTP рути (од мапата на API-то на монолитот):**

| Рута | Улога | Повикува |
|---|---|---|
| `GET /api/health`, `GET /api/health/ready` | — | локално; ready = gRPC health на четирите сервиси |
| `POST /api/accounts/onboarding` | најавен без улога | `Auth.Onboard` |
| `GET /api/accounts/me`, `PATCH /api/accounts/me` | најавен; `PATCH` само Клиент | `Auth.GetAccount` (+ `Catalog.GetProvider`), `Auth.UpdateProfile` |
| `GET/PATCH /api/provider/settings` | Давател | `Catalog.GetSettings/UpdateSettings` |
| `GET/POST /api/provider/services`, `PATCH /api/provider/services/:id`, `POST .../:id/archive` | Давател | `Catalog.ListServices/CreateService/UpdateService/ArchiveService` |
| `GET/PUT /api/provider/schedule` | Давател | `Catalog.GetSchedule/ReplaceSchedule` |
| `GET/POST /api/provider/exceptions`, `DELETE /api/provider/exceptions/:id` | Давател | `Catalog.ListExceptions/CreateException/DeleteException` |
| `GET /api/providers`, `GET /api/providers/:slug` | јавно | `Catalog.ListProviders`, `Catalog.GetProviderBySlug` |
| `GET /api/providers/:slug/slots` | јавно | `Catalog.GetProviderBySlug`, `Reservation.GetSlots` |
| `POST /api/providers/:slug/reservations` (`Idempotency-Key`) | Клиент | `Catalog.GetProviderBySlug`, `Reservation.CreateReservation` |
| `POST /api/reservations/:id/cancel` (`Idempotency-Key`) | Клиент, Давател | `Reservation.CancelReservation` |
| `POST /api/reservations/:id/reschedule` (`Idempotency-Key`) | Клиент | `Reservation.RescheduleReservation` |
| `POST /api/reservations/:id/rating`, `GET /api/providers/:slug/ratings` | Клиент; јавно | `Reservation.RateReservation/ListRatings` |
| `GET /api/provider/reservations` | Давател | `Reservation.ListProviderReservations` |
| `POST /api/provider/reservations/:id/confirm`, `.../no-show` | Давател | `Reservation.ConfirmReservation/MarkNoShow` |
| `GET /api/me/reservations` | Клиент | `Reservation.ListConsumerReservations` |
| **`GET /api/reservations/:id/payment`** (нова) | Клиент-сопственик, Давател | `Payment.GetPaymentForReservation` |

Превод на грешки: `AppError(code, message)` во сервисот → gRPC статус + trailers `x-error-code`, `x-http-status`
→ `gateway` враќа HTTP со истиот статус што го враќал монолитот. `UNAVAILABLE` → 503 `UPSTREAM_UNAVAILABLE`,
`DEADLINE_EXCEEDED` → 504 `UPSTREAM_TIMEOUT`, непозната грешка → 500 `INTERNAL`.

**Скалирање.** Без состојба освен кешот на сесии и бројачите; може да има повеќе реплики (кешот и лимитите се по
инстанца, види ризици).

### 4.2 `auth`

**Одговорност.** Идентитет: Better Auth (регистрација, најава, сесии) и модулот `accounts` од монолитот
(onboarding, улоги, профил).

- **Податоци:** `auth.user`, `auth.session`, `auth.account`, `auth.verification`, `auth.consumer`, `auth.admin`,
  `auth.account_role`, `outbox`, `processed_message`.
- **HTTP:** Better Auth на `:3010/api/auth/*` (преку `gateway`), `/health`. `BETTER_AUTH_URL` е јавниот origin што
  го гледа прелистувачот.
- **gRPC (`rd.auth.v1.AuthService`):** `ValidateSession(cookie_header)`, `Onboard(user_id, role, slug?, time_zone?)`,
  `GetAccount(user_id)`, `UpdateProfile(user_id, name?, date_of_birth?)`, `GetConsumerNames(ids[])`.
- **Објавува:** `account.onboarded`. **Потрошува:** ништо.
- **Синхрона зависност:** `catalog` (`CreateProvider` при onboarding на Давател).
- **Onboarding како мини-saga** (дијаграм во 7.9): `CreateProvider` се повикува **пред** да се запише улогата, за
  зафатен `slug` да се одбие веднаш. Ако записот на улогата потоа не успее, редот во `catalog` е безопасен, а
  повторниот обид е идемпотентен.
- Улогата се запишува еднаш и не се менува.

### 4.3 `catalog`

**Одговорност.** Модулот `providers` од монолитот плус провизијата (`Fee`) на платформата. Извор на „booking
context“ за `reservation`.

- **Податоци:** `catalog.provider`, `catalog.fee`, `catalog.service`, `catalog.provider_schedule`,
  `catalog.provider_exception`, `outbox`, `processed_message`. Шемата се вика `catalog` (во монолитот
  `reservation.*`), па SQL се пренесува речиси дословно.
- **gRPC (`rd.catalog.v1.CatalogService`):** `CreateProvider` (идемпотентен по `provider_id`, `SLUG_TAKEN` при
  конфликт), `GetProvider`, `GetProviderBySlug`, `ListProviders`, `GetSettings`, `UpdateSettings`, `ListServices`,
  `CreateService`, `UpdateService`, `ArchiveService`, `GetSchedule`, `ReplaceSchedule`, `ListExceptions`,
  `CreateException`, `DeleteException`, `GetFee`, **`GetBookingContext(provider_id, service_ids[])`**.
- **Објавува/потрошува:** ништо во оваа фаза (queue `catalog.events` е создадена, но без binding).
- **Синхрони зависности:** нема (листен сервис).
- Улогата `PROVIDER` е потребна за рутите за управување; `x-actor-id` е id на давателот, а несовпаѓање дава
  `FORBIDDEN`.
- `PAY_UPFRONT` е сега **дозволен** (одбивањето со 422 од монолитот се отстранува).
- При креирање на давател се создава и стандардна провизија со `amount = 0`.

### 4.4 `reservation`

**Одговорност.** Јадрото: слотови, резервации и нивниот животен циклус, идемпотентност, *sweeper*, оценки и
страната на saga-та што му припаѓа на резервацијата.

- **Податоци:** `reservation.reservation`, `reservation.reservation_service`, `reservation.rating`,
  `reservation.idempotency_key`, `outbox`, `processed_message`. Нема табели за давател, клиент, услуга или провизија.
- **gRPC (`rd.reservation.v1.ReservationService`):** `GetSlots`, `CreateReservation`, `CancelReservation`,
  `RescheduleReservation`, `ConfirmReservation`, `MarkNoShow`, `ListProviderReservations`,
  `ListConsumerReservations`, `GetReservation`, `RateReservation`, `ListRatings`.
- **Објавува:** `reservation.held`, `reservation.confirmed`, `reservation.expired`, `reservation.cancelled`,
  `payment.refund_requested`.
- **Потрошува:** `payment.succeeded`, `payment.failed`.
- **Синхрона зависност:** `catalog`. `GetBookingContext` се повикува **пред** да се отвори трансакцијата (слотови и
  креирање); `GetProvider` при откажување (за `cancellation_cutoff_minutes`). Ако `catalog` не одговара за 2 s,
  барањето завршува со `UPSTREAM_UNAVAILABLE` (503) и ништо не се запишува.
- **Правило за статус при креирање:** `PAY_UPFRONT` е секогаш `PENDING` (со `expires_at`), без оглед на
  `auto_confirm`; во останатите режими важи `auto_confirm`.
- **Sweeper** (`@nestjs/schedule`): `PENDING` со поминат `expires_at` → `EXPIRED` (+ `reservation.expired`),
  `CONFIRMED` со завршен прозорец → `COMPLETED`, дневно чистење на стари идемпотентни клучеви.
- **Скалирање.** До D7a работи една инстанца со sweeper. Подоцна: повеќе реплики, sweeper под Postgres advisory
  lock. Outbox relay е безбеден за повеќе реплики (`FOR UPDATE SKIP LOCKED`).

### 4.5 `payment`

**Одговорност.** Нов код (во монолитот постоеја само табели): плаќање и checkout кај симулиран провајдер, webhook,
ненадоместлив ledger.

- **Податоци:** `payment.payment`, `payment.ledger` (само додавање), `payment.webhook_event`, `outbox`,
  `processed_message`.
- **gRPC (`rd.payment.v1.PaymentService`):** `GetPaymentForReservation`, `ListLedger`.
- **HTTP на `:3040`:** `/health`, MockPay (`GET /mockpay/checkout/:ref`, `POST /mockpay/checkout/:ref/pay|decline`),
  `POST /webhooks/mockpay` (потпишан webhook).
- **Потрошува:** `reservation.held`, `reservation.expired`, `reservation.cancelled`, `payment.refund_requested`.
- **Објавува:** `payment.succeeded`, `payment.failed`, `payment.refunded`.
- **MockPay.** Страница со износ, валута и резервација и копчиња **Pay** / **Decline**. Копчето испраќа webhook
  `{eventId, ref, outcome, amount, currency, occurredAt}` со заглавие
  `X-MockPay-Signature: hex(hmac_sha256(MOCKPAY_WEBHOOK_SECRET, rawBody))`, па го пренасочува прелистувачот назад
  кон веб-апликацијата.
- **Webhook обработка:** потпис (константно време, инаку 401) → прво се запишува `webhook_event(event_id)`
  (дупликат = 200 без ефект) → износот и валутата мора да се совпаѓаат (инаку 422) → промена на статус + ред во
  ledger + outbox настан во **една** трансакција → 200 дури по commit.
- **Webhook без tenant:** давателот се наоѓа преку `SECURITY DEFINER` функција `lookup_provider_by_payment_ref`,
  потоа `TenantTx`.

### 4.6 `notification` (опционален)

Чист потрошувач: слуша `#` на `notification.events`, обработува `reservation.held|confirmed|expired|cancelled`,
`payment.succeeded|refunded`, `account.onboarded`, останатите ги игнорира. „Праќање“ е структуриран лог ред плус
ред во `notification` (без е-пошта). Нема gRPC, само `/health`. Првите што се отсекуваат ако се потроши времето.

---

## 5. Податоци

### 5.1 База по сервис

Една PostgreSQL 16 инстанца (за училишна демонстрација), но **посебна база и посебни DB улоги по сервис**:

| Објект | Име | Намена |
|---|---|---|
| база | `<svc>_db` | работа |
| база | `<svc>_test` | e2e тестови |
| улога | `<svc>_owner` | само миграции (`MIGRATE_DATABASE_URL`) |
| улога | `<svc>_app` (`NOSUPERUSER`, `NOBYPASSRLS`) | работа (`DATABASE_URL`) |

`<svc>` ∈ {`auth`, `catalog`, `reservation`, `payment`} (и `notification` за опционалниот сервис). Улогата
`catalog_app` не може ни да се поврзе со `auth_db`. Нема референци меѓу бази: туѓи податоци се само текстуални id
и **snapshot** копии. Секој сервис има една „squashed“ иницијална миграција напишана од конечната состојба на
монолитот.

### 5.2 Snapshot наместо споделени табели

| Податок | Сопственик | Копија во | Зошто |
|---|---|---|---|
| наслов, траење, `buffer`, цена, валута, `payment_mode` на услуга | `catalog` | `reservation.reservation_service` | резервацијата мора да ја памти цената и траењето од моментот на резервација |
| `slug`, име на давател | `catalog` | `reservation.reservation` (`provider_slug`, `provider_name`) | листата на резервации на клиентот го прикажува давателот без join |
| `payment_mode` (најстрог од избраните услуги) | `catalog` | `reservation.reservation.payment_mode` | одредува дали настанува `PENDING` задржување |
| провизија (`fee_id`, `fee_amount`) | `catalog` | `reservation.reservation`, потоа `payment.ledger.platform_fee` | пресметка `service_cost = amount - platform_fee` |
| име на корисник (`display_name`) | `auth` | `catalog.provider.display_name` | именикот пребарува по име без join со `auth` |

Копираните колони (цена, валута, `fee_amount`, `payment_mode`) не можат да се менуваат откако ќе започне
прозорецот на резервацијата (го проверува `guard_booking_window`).

### 5.3 Табели по сервис

#### `auth_db` (шема `auth`)

| Табела | Клучни колони | Забелешка |
|---|---|---|
| `user` | `id`, `name`, `email` (unique), `email_verified` | Better Auth |
| `session` | `id`, `token` (unique), `expires_at`, `user_id` | Better Auth |
| `account` | `id`, `account_id`, `provider_id`, `user_id`, `password` | Better Auth (лозинка хеширана) |
| `verification` | `id`, `identifier`, `value`, `expires_at` | Better Auth |
| `consumer` | `id` (= `user.id`), `date_of_birth` | профил на клиент |
| `admin` | `id` (= `user.id`) | |
| `account_role` | `user_id` (pk), `role`, `created_at` | нова; еднаш запишана улога |
| `outbox`, `processed_message` | види 8 | |

```mermaid
%% name: er-auth
erDiagram
  USER ||--o{ SESSION : has
  USER ||--o{ ACCOUNT : has
  USER ||--o| ACCOUNT_ROLE : "one role"
  USER ||--o| CONSUMER : "if CONSUMER"
  USER ||--o| ADMIN : "if ADMIN"
  USER {
    string id PK
    string name
    string email UK
    bool email_verified
  }
  SESSION {
    string id PK
    string token UK
    timestamptz expires_at
    string user_id FK
  }
  ACCOUNT {
    string id PK
    string user_id FK
    string password
  }
  ACCOUNT_ROLE {
    string user_id PK
    string role "PROVIDER, CONSUMER, ADMIN"
    timestamptz created_at
  }
  CONSUMER {
    string id PK
    date date_of_birth
  }
  ADMIN {
    string id PK
  }
  OUTBOX {
    uuid id PK
    string routing_key
    jsonb payload
    timestamptz published_at
  }
  PROCESSED_MESSAGE {
    uuid message_id PK
    string type
  }
```

Таблата `provider` ја нема овде: давателот живее во `catalog`, а `provider.id` е ист со id на корисникот.
`auth_app` не е предмет на RLS (нема tenant податоци), само на `GRANT`-ови.

#### `catalog_db` (шема `catalog`)

| Табела | Клучни колони |
|---|---|
| `provider` | `id` (= id на корисник), `slug` (unique), `display_name`, `bio`, `time_zone`, `cancellation_cutoff_minutes`, `min_notice_minutes`, `max_advance_days`, `pending_hold_minutes`, `auto_confirm` |
| `fee` | `id`, `provider_id`, `amount` (`numeric(12,2)`, default 0), `description` |
| `service` | `id`, `provider_id`, `title`, `price`, `currency` (`EUR`/`MKD`), `duration`, `buffer_minutes`, `payment_mode`, `archived_at` |
| `provider_schedule` | `id`, `provider_id`, `day_of_week`, `start_time`, `end_time` |
| `provider_exception` | `id`, `provider_id`, `start_time`, `end_time`, `reason` |
| `outbox`, `processed_message` | |

```mermaid
%% name: er-catalog
erDiagram
  PROVIDER ||--o{ SERVICE : offers
  PROVIDER ||--o{ FEE : "platform fee"
  PROVIDER ||--o{ PROVIDER_SCHEDULE : "weekly hours"
  PROVIDER ||--o{ PROVIDER_EXCEPTION : "blackouts"
  PROVIDER {
    string id PK "= auth user id"
    string slug UK
    string display_name
    string time_zone
    int cancellation_cutoff_minutes
    int min_notice_minutes
    int max_advance_days
    int pending_hold_minutes
    bool auto_confirm
  }
  FEE {
    uuid id PK
    string provider_id FK
    decimal amount "default 0"
    string description
  }
  SERVICE {
    uuid id PK
    string provider_id FK
    string title
    decimal price
    string currency "EUR or MKD"
    int duration
    int buffer_minutes
    string payment_mode "FREE, PAY_ON_SITE, PAY_UPFRONT"
    timestamptz archived_at
  }
  PROVIDER_SCHEDULE {
    uuid id PK
    string provider_id FK
    int day_of_week
    time start_time
    time end_time
  }
  PROVIDER_EXCEPTION {
    uuid id PK
    string provider_id FK
    timestamptz start_time
    timestamptz end_time
    string reason
  }
```

RLS (`provider_isolation`, `ENABLE` + `FORCE`) важи за `service`, `fee`, `provider_schedule`,
`provider_exception`; `provider` не е заштитена (како во монолитот). Тригерот `guard_provider_time_zone` ја
проверува часовната зона против `pg_timezone_names`.

#### `reservation_db` (шема `reservation`)

| Табела | Клучни колони |
|---|---|
| `reservation` | `id`, `provider_id`, `consumer_id`, `booking_window` (`tstzrange`), `buffer_minutes`, `price`, `currency`, `status`, `expires_at`, `payment_mode`, `fee_id`, `fee_amount`, `provider_slug`, `provider_name` |
| `reservation_service` | `id`, `provider_id`, `reservation_id`, `service_id`, `title`, `duration`, `buffer_minutes`, `price`, `currency` |
| `rating` | `id`, `provider_id`, `reservation_id` (unique), `score` (1 до 5), `comment` |
| `idempotency_key` | `provider_id`, `actor_user_id`, `operation`, `key`, `request_hash`, `reservation_id`, `response_status`, `response_body` |
| `outbox`, `processed_message` | |

```mermaid
%% name: er-reservation
erDiagram
  RESERVATION ||--|{ RESERVATION_SERVICE : "booked services (snapshot)"
  RESERVATION ||--o| RATING : "after COMPLETED"
  RESERVATION ||--o{ IDEMPOTENCY_KEY : "replay"
  RESERVATION {
    uuid id PK
    string provider_id "text id, no FK across DBs"
    string consumer_id "text id"
    tstzrange booking_window "EXCLUDE with provider_id"
    int buffer_minutes
    decimal price
    string currency
    string status "PENDING, CONFIRMED, COMPLETED, CANCELLED, EXPIRED, NO_SHOW"
    timestamptz expires_at
    string payment_mode
    string fee_id
    decimal fee_amount "default 0"
    string provider_slug
    string provider_name
  }
  RESERVATION_SERVICE {
    uuid id PK
    uuid reservation_id FK
    string service_id "text id"
    string title
    int duration
    int buffer_minutes
    decimal price
    string currency
  }
  RATING {
    uuid id PK
    uuid reservation_id FK
    int score
    string comment
  }
  IDEMPOTENCY_KEY {
    uuid id PK
    string provider_id
    string actor_user_id
    string operation "CREATE_RESERVATION, CANCEL_RESERVATION"
    string key
    string request_hash
    uuid reservation_id FK
    int response_status
    jsonb response_body
  }
```

Правила во самата база (последна линија на одбрана, независно од апликацијата):

- **Exclusion constraint:** `EXCLUDE USING gist (provider_id WITH =, booking_window WITH &&) WHERE (status IN
  ('PENDING','CONFIRMED'))`. `booking_window = [start, start + duration + buffer)`, па бафер-от е вклучен во
  заштитата. Интервалите се полуотворени: допирање не е преклопување.
- **Тригери за премини на статус** (`guard_reservation_mutation` и сродни): дозволени се само премините од
  дијаграмот во 7.10; терминалните состојби се заклучени; `CONFIRMED → COMPLETED/NO_SHOW` само откако прозорецот
  ќе започне; `PENDING → EXPIRED` само кога `expires_at <= now()`.
- `guard_booking_window`: цена, валута, `fee_amount` и `payment_mode` не се менуваат откако прозорецот ќе започне.
- `guard_rating_insert`: оценка само за `COMPLETED`. `reservation_app` има само `SELECT` и `INSERT` врз `rating`.
- **RLS** по `app.provider_id` (`ENABLE` + `FORCE`). Контекстот се поставува по трансакција:
  `SELECT set_config('app.provider_id', '<id>', true);` (`true` = важи само во трансакцијата, па не „протекува“
  низ pool). Ако не е поставен, политиката не враќа ниту еден ред (fail-closed). Во кодот: `TenantTx.run(providerId, tx => ...)`.
- `SECURITY DEFINER` функции за легитимни пристапи преку tenant-и: `consumer_reservations()`,
  `lookup_reservation_provider()`, `expire_due_holds()`, `complete_finished_reservations()`,
  `purge_idempotency_keys()`.

#### `payment_db` (шема `payment`)

| Табела | Клучни колони |
|---|---|
| `payment` | `id`, `provider_id`, `reservation_id` (unique), `consumer_id`, `amount`, `currency`, `fee_amount`, `status`, `expires_at`, `checkout_ref` (unique) |
| `ledger` | `id`, `provider_id`, `consumer_id`, `payment_id`, `amount`, `platform_fee`, `service_cost`, `status` |
| `webhook_event` | `event_id` (pk) |
| `outbox`, `processed_message` | |

```mermaid
%% name: er-payment
erDiagram
  PAYMENT ||--o{ LEDGER : "append only entries"
  PAYMENT {
    uuid id PK
    string provider_id
    string reservation_id UK "text id"
    string consumer_id
    decimal amount
    string currency
    decimal fee_amount
    string status "PENDING, SUCCEEDED, FAILED, CANCELLED, REFUNDED"
    timestamptz expires_at
    string checkout_ref UK
  }
  LEDGER {
    uuid id PK
    string provider_id
    string consumer_id
    uuid payment_id FK
    decimal amount "gross"
    decimal platform_fee
    decimal service_cost "amount minus platform_fee"
    string status "PENDING, SUCCEEDED, FAILED, REFUNDED"
  }
  WEBHOOK_EVENT {
    string event_id PK "dedupe of provider webhooks"
  }
```

- **Ledger само за додавање:** тригер `guard_ledger_immutability` забранува `UPDATE` и `DELETE`; `payment_app` нема
  такви права. Исправки се прават исклучиво со нови редови (напр. `SUCCEEDED` па `REFUNDED`).
- **Премини на `payment.status`:** `PENDING → SUCCEEDED | FAILED | CANCELLED`, `SUCCEEDED → REFUNDED`; сè друго се
  одбива (`guard_payment_status`).
- **RLS** по `provider_id` врз `payment` и `ledger`.

---

## 6. Комуникација

Два вида комуникација, по правило „синхроно кога одговорот е потребен веднаш, асинхроно за сè друго“:

| | Синхроно | Асинхроно |
|---|---|---|
| Технологија | gRPC + Protobuf | RabbitMQ + JSON |
| Кога | прашање што бара одговор (слотови, креирање, читање) | факт што се случил (задржано, платено, истечено) |
| Спрега | повикувачот чека и зависи од достапноста | издавачот не знае кој слуша |
| Грешки | рок 2 s, грешка веднаш | трајна опашка, retry, DLQ |

**Дозволени синхрони зависности (само овие):** `gateway → сите сервиси`, `reservation → catalog`,
`auth → catalog`. Сè друго е асинхроно.

### 6.1 Синхроно: gRPC + Protobuf

Контрактите (`.proto`) живеат во `packages/proto`, пакетите се викаат `rd.<service>.v1`. Типовите се генерираат со
`ts-proto`. Правила: инстанти како `google.protobuf.Timestamp`; износи и децимали како `string` (`"1500.00"`), за да
нема грешки со децимална точка/заокружување; id како `string`; локален датум (`2026-12-10`) и време (`09:30`) како
`string`; `optional` за nullable полиња. Полињата ги следат JSON облиците на монолитот (snake_case), за `gateway` да
врати идентичен одговор.

#### RPC по сервис

| Сервис | RPC |
|---|---|
| `AuthService` | `ValidateSession`, `Onboard`, `GetAccount`, `UpdateProfile`, `GetConsumerNames` |
| `CatalogService` | `CreateProvider`, `GetProvider`, `GetProviderBySlug`, `ListProviders`, `GetSettings`, `UpdateSettings`, `ListServices`, `CreateService`, `UpdateService`, `ArchiveService`, `GetSchedule`, `ReplaceSchedule`, `ListExceptions`, `CreateException`, `DeleteException`, `GetFee`, `GetBookingContext` |
| `ReservationService` | `GetSlots`, `CreateReservation`, `CancelReservation`, `RescheduleReservation`, `ConfirmReservation`, `MarkNoShow`, `ListProviderReservations`, `ListConsumerReservations`, `GetReservation`, `RateReservation`, `ListRatings` |
| `PaymentService` | `GetPaymentForReservation`, `ListLedger` |
| сите | `grpc.health.v1.Health` |

#### Метаподатоци

| Клуч | Значење |
|---|---|
| `x-correlation-id` | uuid што ја врзува целата верига (REST барање, gRPC повици, настани) |
| `x-request-id` | uuid на едно HTTP барање (прифатен од клиентот ако е валиден) |
| `x-actor-id` | id на најавениот корисник |
| `x-actor-role` | `PROVIDER`, `CONSUMER` или `ADMIN` |
| `x-tenant-id` | id на давателот (tenant) кога е познат |

Внатрешните сервиси им веруваат на овие метаподатоци: **границата на доверба е `gateway`** (види 10).

#### Рокови и грешки

- Рок **2 s** на секој повик. Ако `catalog` е недостапен, `reservation` враќа `UPSTREAM_UNAVAILABLE` (503), без да
  чека и без да запише ништо.
- Сервисите фрлаат `AppError(code, message)` (кодовите од монолитот + нови: `SLUG_TAKEN`, `PAYMENT_REQUIRED`,
  `UPSTREAM_UNAVAILABLE`, `UPSTREAM_TIMEOUT`). `@rd/service-kit` го мапира во gRPC статус со trailers
  `x-error-code` и `x-http-status`; `gateway` го враќа во HTTP `{error, message}` со истиот статус како монолитот.

| gRPC статус | HTTP | Пример |
|---|---|---|
| `NOT_FOUND` | 404 | непознат `slug` |
| `ALREADY_EXISTS` / конфликт | 409 | термин зафатен, `SLUG_TAKEN` |
| `INVALID_ARGUMENT` | 400 / 422 | невалидно тело, `MIXED_CURRENCY` |
| `PERMISSION_DENIED` | 403 | погрешна улога |
| `UNAUTHENTICATED` | 401 | невалидна сесија |
| `UNAVAILABLE` | 503 `UPSTREAM_UNAVAILABLE` | `catalog` е паднат |
| `DEADLINE_EXCEEDED` | 504 `UPSTREAM_TIMEOUT` | надминат рок од 2 s |
| друго | 500 `INTERNAL` | необработена грешка (со `requestId`) |

(Точниот HTTP статус на секој `AppError` код е еден-на-еден од монолитот; табелата покажува типични примери.)

#### Извадок од `catalog.proto` (нацрт)

```proto
// нацрт — D1b го заменува со вистинската датотека
syntax = "proto3";
package rd.catalog.v1;

service CatalogService {
  rpc CreateProvider(CreateProviderRequest) returns (Provider);
  rpc GetProviderBySlug(GetProviderBySlugRequest) returns (Provider);
  // ... останатите RPC
  rpc GetBookingContext(GetBookingContextRequest) returns (BookingContext);
}

message GetBookingContextRequest {
  string provider_id = 1;
  repeated string service_ids = 2;
}

message BookingContext {
  ProviderInfo provider = 1;          // slug, name, time_zone, правила за слотови
  repeated ServiceInfo services = 2;  // наслов, траење, buffer, цена, валута, payment_mode
  repeated ScheduleInterval schedule = 3;
  repeated ExceptionInterval exceptions = 4;
  Fee fee = 5;                        // активна провизија на платформата
}

message Fee {
  string id = 1;
  string amount = 2;                  // децимален string, на пр. "0.00"
}
```

`GetBookingContext` ги враќа правилата на `ProviderCatalogService.getBookingContext` од монолитот (непозната или
архивирана услуга = иста грешка, мешани валути = `MIXED_CURRENCY`) плус `slug`, `name` и `fee`.

### 6.2 Асинхроно: RabbitMQ

RabbitMQ е брокерот (споредба со Kafka во 12). Топологија:

- **Exchange** `reservation.events` (*topic*, durable): сите настани се објавуваат тука, routing key = тип на настан.
- **Queue по потрошувач** `<svc>.events` (durable): `catalog`, `reservation`, `payment`, `notification`.
- **Retry:** exchange `reservation.events.retry` (routing key `<svc>.retry`), queue `<svc>.events.retry` без потрошувач.
- **DLX:** exchange `reservation.events.dlx` (key `<svc>.dead`), queue `<svc>.events.dlq`.
- Корисник `rd`/`rd`, vhost `/`. Дефинициите се вчитуваат при старт од `infra/rabbitmq/definitions.json`.

#### Bindings

| Queue | Binding (routing key на `reservation.events`) | Забелешка |
|---|---|---|
| `reservation.events` | `payment.*` | прима `payment.succeeded` и `payment.failed`; останатите `payment.*` ги игнорира |
| `payment.events` | `reservation.held`, `reservation.expired`, `reservation.cancelled`, `payment.refund_requested` | |
| `notification.events` | `#` | слуша сè, обработува избрани |
| `catalog.events` | нема | резервирана за подоцнежен read model |

```mermaid
%% name: rabbitmq-topology
flowchart LR
  pubR["reservation (издавач)"]
  pubP["payment (издавач)"]
  pubA["auth (издавач)"]
  ex{{"reservation.events<br/>topic, durable"}}
  qr["reservation.events"]
  qp["payment.events"]
  qn["notification.events"]
  qc["catalog.events<br/>(без binding)"]
  pubR -->|"reservation.held, confirmed, expired, cancelled<br/>payment.refund_requested"| ex
  pubP -->|"payment.succeeded, failed, refunded"| ex
  pubA -->|"account.onboarded"| ex
  ex -->|"payment.*"| qr
  ex -->|"reservation.held, expired, cancelled<br/>payment.refund_requested"| qp
  ex -->|"#"| qn
  qr --> cr["reservation (потрошувач)"]
  qp --> cp["payment (потрошувач)"]
  qn --> cn["notification (потрошувач)"]
  qc --> cc["catalog (потрошувач, за подоцна)"]
```

#### Retry и dead-letter

Неуспешна порака не се враќа веднаш (би настанала бесконечна јамка), туку се префрла на „чекална“ опашка со TTL по
порака, па се враќа **само во опашката на сервисот што згрешил** (не кај сите претплатници).

```mermaid
%% name: retry-dlq
flowchart LR
  ex{{"reservation.events"}}
  q["svc.events"]
  h["handler"]
  rex{{"reservation.events.retry<br/>(key svc.retry)"}}
  rq["svc.events.retry<br/>TTL по порака: 1 s, 5 s, 25 s"]
  dlx{{"reservation.events.dlx<br/>(key svc.dead)"}}
  dlq["svc.events.dlq"]
  ex --> q --> h
  h -->|"грешка, обид помал од 3<br/>x-attempt + 1"| rex --> rq
  rq -->|"истече TTL: default exchange, key svc.events"| q
  h -->|"грешка по 3 обиди<br/>или невалиден envelope<br/>nack requeue=false"| dlx --> dlq
```

| Неуспех број | Чекање пред повторен обид |
|---|---|
| 1 | 1 s |
| 2 | 5 s |
| 3 | 25 s |
| по последниот дозволен обид | `nack(requeue=false)` → `<svc>.events.dlq` |

> Точниот број на обиди и чекања ги дефинира `@rd/service-kit` (D2); D1b ги усогласува со кодот.

#### Својства за сигурност

| Својство | Вредност |
|---|---|
| Exchange и queues | `durable` |
| Пораки | `persistent`, `messageId = event.id` |
| Објавување | confirm channel; `published_at` се означува дури по потврда од брокерот |
| Потврда кај потрошувач | **ручно** `ack` дури по успешен commit на обработката |
| Prefetch | 10 |
| Невалиден envelope | `nack(requeue=false)` → директно во DLQ |
| Непознат тип на настан | `ack` и игнорирање |

### 6.3 Каталог на настани

Девет настани. Сите се објавуваат **само преку outbox**, сите се консумираат **само преку идемпотентен
потрошувач**.

| Routing key | Го објавува | Го консумираат | Значење |
|---|---|---|---|
| `account.onboarded` | `auth` | `notification` | Сметка избра улога (редот во `catalog` е веќе создаден синхроно) |
| `reservation.held` | `reservation` | `payment`, `notification` | `PAY_UPFRONT` резервација е `PENDING`; плати пред `expiresAt` |
| `reservation.confirmed` | `reservation` | `notification` | Резервацијата е `CONFIRMED` (кој било режим на плаќање) |
| `reservation.expired` | `reservation` | `payment`, `notification` | Задржувањето истече; `payment` го откажува отворениот checkout |
| `reservation.cancelled` | `reservation` | `payment`, `notification` | Ако била платена, `payment` враќа пари (компензација) |
| `payment.succeeded` | `payment` | `reservation`, `notification` | Парите се наплатени |
| `payment.failed` | `payment` | `reservation` | Checkout не успеа; резервација → `CANCELLED`, термин слободен |
| `payment.refund_requested` | `reservation` | `payment` | Плаќање стигна откако резервацијата истече; врати пари |
| `payment.refunded` | `payment` | `notification` | Враќањето е запишано во ledger |

#### Полиња на payload (верзија 1; износи како децимални string)

| Настан | Payload |
|---|---|
| `account.onboarded` | `userId`, `role`, `name`, `email` |
| `reservation.held` | `reservationId`, `providerId`, `consumerId`, `amount`, `currency`, `feeId`, `feeAmount`, `startAt`, `expiresAt` |
| `reservation.confirmed` | `reservationId`, `providerId`, `consumerId`, `startAt`, `endAt`, `paymentMode` |
| `reservation.expired` | `reservationId`, `providerId` |
| `reservation.cancelled` | `reservationId`, `providerId`, `consumerId`, `cancelledBy` (`CONSUMER`/`PROVIDER`/`ADMIN`/`SYSTEM`), `paymentMode` |
| `payment.succeeded` | `paymentId`, `reservationId`, `amount`, `currency` |
| `payment.failed` | `paymentId`, `reservationId`, `reason` |
| `payment.refund_requested` | `reservationId`, `paymentId`, `reason` (`LATE_PAYMENT`) |
| `payment.refunded` | `paymentId`, `reservationId`, `amount`, `currency`, `reason` (`LATE_PAYMENT`/`CANCELLED`) |

### 6.4 Формат и серијализација

#### Envelope (ист за сите настани)

```json
{
  "id": "0b7e6c1e-5b0a-4f6e-9c43-2f3a9f1d7a10",
  "type": "reservation.held",
  "version": 1,
  "occurredAt": "2026-12-10T10:15:00Z",
  "correlationId": "7d2f4c9a-1c1e-4a0b-8a5b-6f5d2e9b3c11",
  "tenantId": "usr_provider_123",
  "payload": { }
}
```

| Поле | Намена |
|---|---|
| `id` | уникатен id на пораката; клуч за идемпотентност (`processed_message`) |
| `type` | routing key |
| `version` | верзија на шемата на `payload` |
| `occurredAt` | кога настанот се случил (ISO-8601) |
| `correlationId` | ја врзува целата saga/барање |
| `tenantId` | `providerId`; се користи за RLS при обработка кај потрошувачот |

#### Пример на `payload` по настан

(Секој пример е само `payload`; околу него стои горниот envelope.)

`reservation.held`:
```json
{ "reservationId": "r-1", "providerId": "p-1", "consumerId": "c-1", "amount": "1500.00", "currency": "MKD",
  "feeId": "f-1", "feeAmount": "0.00", "startAt": "2026-12-12T09:00:00Z", "expiresAt": "2026-12-10T10:30:00Z" }
```
`reservation.confirmed`:
```json
{ "reservationId": "r-1", "providerId": "p-1", "consumerId": "c-1",
  "startAt": "2026-12-12T09:00:00Z", "endAt": "2026-12-12T09:45:00Z", "paymentMode": "PAY_UPFRONT" }
```
`reservation.expired`:
```json
{ "reservationId": "r-1", "providerId": "p-1" }
```
`reservation.cancelled`:
```json
{ "reservationId": "r-1", "providerId": "p-1", "consumerId": "c-1", "cancelledBy": "CONSUMER", "paymentMode": "PAY_UPFRONT" }
```
`payment.succeeded`:
```json
{ "paymentId": "pay-1", "reservationId": "r-1", "amount": "1500.00", "currency": "MKD" }
```
`payment.failed`:
```json
{ "paymentId": "pay-1", "reservationId": "r-1", "reason": "DECLINED" }
```
`payment.refund_requested`:
```json
{ "reservationId": "r-1", "paymentId": "pay-1", "reason": "LATE_PAYMENT" }
```
`payment.refunded`:
```json
{ "paymentId": "pay-1", "reservationId": "r-1", "amount": "1500.00", "currency": "MKD", "reason": "CANCELLED" }
```
`account.onboarded`:
```json
{ "userId": "u-1", "role": "PROVIDER", "name": "Ана Петрова", "email": "ana@example.com" }
```

#### Зошто два формата

| | Protobuf (gRPC) | JSON (RabbitMQ) |
|---|---|---|
| Шема | строга, `.proto`, генериран код | zod шеми во `@rd/contracts`, валидација при објавување и при консумирање |
| Големина и брзина | помала и побрза | поголема |
| Читливост | бинарно | читливо во RabbitMQ management UI при дебагирање |
| Алатки | потребен генератор | без дополнителна алатка |
| Избор | синхрони повици меѓу сервиси | асинхрони настани |

Одлуката е свесен компромис: за повиците, каде латенцијата е важна и контрактот е строг, Protobuf; за настаните, каде
читливоста при дебагирање и едноставноста вреди повеќе, JSON.

#### Верзионирање

- Настани: поле `version` во envelope-от. Некомпатибилна промена = нов `version` (потрошувачот паралелно
  поддржува стара и нова). Додавање опционално поле не бара нова верзија.
- gRPC: правило **само додавање**: нови полиња со нови броеви, нови RPC и пораки; никогаш преименување,
  преброување или бришење.
- Контрактите се замрзнуваат по D2; промената оди како барање кон заедничките пакети.

#### Планирано мерење (D8)

Иста порака `reservation.held` и еден `BookingContext` ќе се кодираат како JSON и како Protobuf; се мерат бајти и
време на кодирање/декодирање (100.000 повторувања). Табела и толкување се додаваат во финалната верзија. **Резултат
досега: не е измерено.**

---

## 7. Saga за резервација со плаќање

### 7.1 Зошто saga

Резервацијата (`reservation_db`) и плаќањето (`payment_db`) се во различни бази: нема една SQL трансакција што ги
опфаќа. Saga е низа од локални трансакции; секоја објавува настан што ја активира следната, а за секој чекор што
може да пропадне постои **компензација**.

### 7.2 Хореографија наспроти оркестрација

| Критериум | Хореографија (избрана) | Оркестрација |
|---|---|---|
| Координатор | нема; секој сервис реагира на настани | централен оркестратор ја води saga-та |
| Спрега | слаба: сервисите знаат само настани | оркестраторот ги познава сите учесници |
| Единечна точка на откажување | нема нова | оркестраторот |
| Видливост на текот | распределена; се следи по `correlationId` | на едно место |
| Сложеност | расте со бројот на учесници и чекори | расте во оркестраторот |
| Додавање учесник | нов потрошувач, без промена на другите (`notification`) | промена на оркестраторот |
| Погодност тука | **два активни учесници** (`reservation`, `payment`) и 4 до 5 чекори | вреди од ~5+ учесници или сложени гранки |

**Одлука:** хореографија. Учесниците се само двајца, текот е краток, а новите потрошувачи (`notification`) се
закачуваат без промена. Цена: текот не е запишан на едно место; ја компензираме со `correlationId` во секој лог,
настан и gRPC повик, и со каталогот на сценарија подолу.

### 7.3 Среќна патека (`PAY_UPFRONT`)

```mermaid
%% name: saga-happy
sequenceDiagram
  autonumber
  actor C as Клиент
  participant GW as gateway
  participant RS as reservation
  participant CT as catalog
  participant MQ as RabbitMQ
  participant PY as payment
  participant MP as MockPay
  C->>GW: POST /api/providers/:slug/reservations (Idempotency-Key)
  GW->>CT: GetProviderBySlug(slug)
  GW->>RS: CreateReservation (gRPC, метаподатоци)
  RS->>CT: GetBookingContext(provider_id, service_ids)
  CT-->>RS: BookingContext (услуги, правила, fee)
  Note over RS: Една трансакција: ред PENDING + expires_at,<br/>exclusion constraint, outbox reservation.held
  RS-->>GW: PENDING
  GW-->>C: 201 резервација (PENDING)
  RS-)MQ: reservation.held (outbox relay)
  MQ-)PY: reservation.held
  Note over PY: payment PENDING + ledger PENDING<br/>(platform_fee = feeAmount)
  C->>GW: GET /api/reservations/:id/payment
  GW->>PY: GetPaymentForReservation
  PY-->>C: checkout_url
  C->>MP: отвора checkout, клик Pay
  MP->>PY: POST /webhooks/mockpay (HMAC)
  Note over PY: Една трансакција: payment SUCCEEDED,<br/>ledger SUCCEEDED, outbox payment.succeeded
  PY-)MQ: payment.succeeded
  MQ-)RS: payment.succeeded
  Note over RS: PENDING → CONFIRMED + outbox reservation.confirmed
  RS-)MQ: reservation.confirmed
```

Белешки:
1. Клиентот го добива одговорот по **локалната** трансакција; не чека на плаќање (евентуална конзистентност).
2. Ако настанот `reservation.held` уште не е обработен, плаќање сè уште нема; UI покажува „подготовка на плаќање“ и
   повторно прашува.
3. Додека е `PENDING`, UI го опрашува статусот на ~2 s.

### 7.4 Плаќањето не успее

```mermaid
%% name: saga-payment-failed
sequenceDiagram
  autonumber
  actor C as Клиент
  participant MP as MockPay
  participant PY as payment
  participant MQ as RabbitMQ
  participant RS as reservation
  C->>MP: клик Decline
  MP->>PY: webhook outcome=failed (HMAC)
  Note over PY: payment FAILED, ledger FAILED,<br/>outbox payment.failed
  PY-)MQ: payment.failed
  MQ-)RS: payment.failed
  Note over RS: PENDING → CANCELLED (cancelledBy SYSTEM),<br/>термин слободен, outbox reservation.cancelled
  RS-)MQ: reservation.cancelled
  MQ-)PY: reservation.cancelled
  Note over PY: payment е веќе FAILED, нема ефект
```

### 7.5 Задржувањето истече

```mermaid
%% name: saga-hold-expired
sequenceDiagram
  autonumber
  participant SW as reservation sweeper
  participant MQ as RabbitMQ
  participant PY as payment
  Note over SW: периодично: PENDING со expires_at помал или еднаков на now() → EXPIRED
  Note over SW: по ред: outbox reservation.expired
  SW-)MQ: reservation.expired
  MQ-)PY: reservation.expired
  Note over PY: payment PENDING → CANCELLED (checkout се затвора)
```

Терминот е слободен веднаш: exclusion constraint важи само за `PENDING` и `CONFIRMED`.

### 7.6 Задоцнето плаќање: враќање на пари

Клиентот плаќа во последен момент, а успешното плаќање се обработува откако резервацијата е `EXPIRED`.

```mermaid
%% name: saga-late-payment
sequenceDiagram
  autonumber
  participant PY as payment
  participant MQ as RabbitMQ
  participant RS as reservation
  Note over RS: резервација EXPIRED
  PY-)MQ: payment.succeeded
  MQ-)RS: payment.succeeded
  Note over RS: статусот е EXPIRED, нема промена,<br/>outbox payment.refund_requested (LATE_PAYMENT)
  RS-)MQ: payment.refund_requested
  MQ-)PY: payment.refund_requested
  Note over PY: SUCCEEDED → REFUNDED, ledger REFUNDED,<br/>outbox payment.refunded (LATE_PAYMENT)
  PY-)MQ: payment.refunded
```

Постои и втор пат: ако `reservation.expired` веќе го затворил checkout-от (`payment` = `CANCELLED`), а webhook со
успешна уплата сепак пристигне, `payment` сам ги запишува ledger редовите `SUCCEEDED` и веднаш `REFUNDED` и
објавува `payment.refunded` (`LATE_PAYMENT`), бидејќи `CANCELLED → SUCCEEDED` не е дозволен премин. Овој пат нема
`payment.succeeded`, па не поминува низ `reservation`. Двата пата се дел од планот; нивната поделба е означена како
отворено прашање (Plan issues во handoff на D1a).

### 7.7 Откажување на платена резервација: враќање на пари

```mermaid
%% name: saga-cancel-refund
sequenceDiagram
  autonumber
  actor C as Клиент или Давател
  participant GW as gateway
  participant RS as reservation
  participant MQ as RabbitMQ
  participant PY as payment
  C->>GW: POST /api/reservations/:id/cancel (Idempotency-Key)
  GW->>RS: CancelReservation
  Note over RS: CONFIRMED → CANCELLED (рокот важи за клиент),<br/>outbox reservation.cancelled
  RS-->>C: 200
  RS-)MQ: reservation.cancelled
  MQ-)PY: reservation.cancelled
  Note over PY: SUCCEEDED → REFUNDED, ledger REFUNDED,<br/>outbox payment.refunded (CANCELLED)
  PY-)MQ: payment.refunded
```

Враќањето е целосно (нема делумни враќања). Реализацијата е во подоцнежна фаза (D7a); дотогаш `payment` ги затвора
само `PENDING` плаќања.

### 7.8 Дупликат порака и пад на сервис

```mermaid
%% name: saga-duplicate
sequenceDiagram
  autonumber
  participant MQ as RabbitMQ
  participant RS as reservation потрошувач
  participant DB as reservation_db
  MQ-)RS: payment.succeeded (id=X)
  RS->>DB: BEGIN, INSERT processed_message X ON CONFLICT DO NOTHING
  DB-->>RS: 1 ред вметнат
  RS->>DB: handler: PENDING → CONFIRMED, outbox, COMMIT
  RS-)MQ: ack
  MQ-)RS: payment.succeeded (id=X) повторно
  RS->>DB: BEGIN, INSERT processed_message X ON CONFLICT DO NOTHING
  DB-->>RS: 0 редови, дупликат
  RS-)MQ: ack без ефект
```

```mermaid
%% name: saga-payment-down
sequenceDiagram
  autonumber
  actor C as Клиент
  participant RS as reservation
  participant MQ as RabbitMQ
  participant PY as payment
  Note over PY: сервисот е паднат
  C->>RS: резервирање (преку gateway)
  RS-)MQ: reservation.held
  Note over MQ: пораката чека во payment.events (durable)
  Note over PY: рестарт
  MQ-)PY: reservation.held
  Note over PY: payment PENDING, saga продолжува
```

Ако `payment` е долу подолго од `pending_hold_minutes`, задржувањето истекува (`EXPIRED`) и `reservation.expired`
чека во истата опашка зад `reservation.held`; редоследот го разгледува 8.5.

### 7.9 Onboarding на давател: мини-saga `auth` → `catalog`

```mermaid
%% name: onboarding-mini-saga
sequenceDiagram
  autonumber
  actor U as Корисник
  participant GW as gateway
  participant AU as auth
  participant CT as catalog
  participant MQ as RabbitMQ
  U->>GW: POST /api/accounts/onboarding (PROVIDER, slug)
  GW->>AU: Onboard(user_id, PROVIDER, slug, time_zone)
  AU->>AU: валидација, веќе има улога? ALREADY_ONBOARDED
  AU->>CT: CreateProvider(user_id, slug, time_zone, name)
  alt slug е зафатен
    CT-->>AU: SLUG_TAKEN
    AU-->>U: грешка, ништо не е запишано
  else catalog е недостапен
    CT--xAU: UNAVAILABLE
    AU-->>U: 503, без ред во account_role
  else успех
    CT-->>AU: Provider (+ стандардна провизија 0)
    Note over AU: Една трансакција: account_role,<br/>outbox account.onboarded
    AU-->>U: 200 Actor
    AU-)MQ: account.onboarded
  end
```

Редоследот е намерен: **прво** `catalog`, **потоа** улогата. Ако втората трансакција падне, редот во `catalog` е
безопасен сирак, а повторниот обид е идемпотентен (`CreateProvider` по `provider_id` враќа постоечки ред). Ова е
мала saga без компензација, затоа што побарувањето „прво каталог“ го прави ефектот безопасен.

### 7.10 Дијаграми на состојби

```mermaid
%% name: state-reservation
stateDiagram-v2
  [*] --> PENDING: create (PAY_UPFRONT секогаш, инаку ако auto_confirm=false)
  [*] --> CONFIRMED: create (auto_confirm=true и не PAY_UPFRONT)
  PENDING --> CONFIRMED: payment.succeeded или потврда од давател
  PENDING --> EXPIRED: expires_at помал или еднаков на now()
  PENDING --> CANCELLED: откажување или payment.failed
  CONFIRMED --> COMPLETED: прозорецот почнал
  CONFIRMED --> NO_SHOW: прозорецот почнал
  CONFIRMED --> CANCELLED: пред рокот за откажување
  COMPLETED --> [*]
  CANCELLED --> [*]
  EXPIRED --> [*]
  NO_SHOW --> [*]
```

`COMPLETED`, `CANCELLED`, `EXPIRED` и `NO_SHOW` се терминални. Потврда од давател на `PAY_UPFRONT` `PENDING`
резервација се одбива со `409 PAYMENT_REQUIRED`. Преместувањето е откажување + нова резервација во една трансакција.

```mermaid
%% name: state-payment
stateDiagram-v2
  [*] --> PENDING: reservation.held
  PENDING --> SUCCEEDED: webhook succeeded
  PENDING --> FAILED: webhook failed
  PENDING --> CANCELLED: reservation.expired или reservation.cancelled
  SUCCEEDED --> REFUNDED: payment.refund_requested или откажување
  FAILED --> [*]
  CANCELLED --> [*]
  REFUNDED --> [*]
```

### 7.11 Преглед на сценарија и демонстрации

| Сценарио | Очекуван исход | Механизам |
|---|---|---|
| Среќна патека | `CONFIRMED`, ledger `SUCCEEDED` | saga, outbox |
| Плаќањето пропадна | `CANCELLED`, термин слободен | `payment.failed` |
| Не се плати | `EXPIRED`, `payment` `CANCELLED` | sweeper, `reservation.expired` |
| Задоцнето плаќање | `REFUNDED` | `payment.refund_requested` |
| Откажување на платена | `REFUNDED` | `reservation.cancelled` |
| Дупликат порака | еден ефект | `processed_message` |
| `payment` е паднат | продолжува по рестарт | durable queue |
| `catalog` е паднат | 503 за ~2 s, ништо не е запишано | deadline, `UPSTREAM_UNAVAILABLE` |
| 10 истовремени за ист термин | 1 x `201`, 9 x `409` | exclusion constraint |
| Отровна порака | `<svc>.events.dlq` по повторните обиди | retry + DLX |

---

## 8. Сигурност на пораки

Брокерот и базата се два посебни системи, па „запиши во базата и испрати порака“ не е атомарно. Решение:
**at-least-once** доставување + **идемпотентна** обработка = ефективно „exactly-once“ ефект.

### 8.1 Transactional outbox

```mermaid
%% name: outbox
sequenceDiagram
  autonumber
  participant H as handler или API
  participant DB as база на сервисот
  participant R as OutboxRelay
  participant MQ as RabbitMQ
  H->>DB: BEGIN
  H->>DB: промена на податок (на пр. reservation PENDING)
  H->>DB: INSERT outbox (routing_key, payload)
  H->>DB: COMMIT
  loop на секои OUTBOX_POLL_MS (1 s)
    R->>DB: SELECT необјавени FOR UPDATE SKIP LOCKED LIMIT 50
    R->>MQ: publish (persistent, messageId, confirm)
    MQ-->>R: потврда
    R->>DB: UPDATE published_at = now()
  end
```

- Податокот и настанот се запишуваат во **иста** трансакција: или двете, или ништо.
- Релејот ги објавува непратените редови; `published_at` се означува **откако** брокерот ќе потврди. Ако релејот падне
  по објавувањето, а пред означувањето, настанот се испраќа повторно (дупликат), што го покрива 8.2.
- `FOR UPDATE SKIP LOCKED` овозможува повеќе реплики на релејот без да си пречат.
- Табела `outbox(id, routing_key, payload, created_at, published_at, attempts, last_error)`, индекс врз
  необјавени редови, дневно чистење на објавени редови постари од 7 дена. Нема RLS.

### 8.2 Идемпотентен потрошувач

Табела `processed_message(message_id, type, processed_at)`. Потрошувачот во **една** трансакција:
1. `INSERT INTO processed_message ... ON CONFLICT DO NOTHING`;
2. ако се вметнал 0 редови → дупликат → `ack` без ефект;
3. инаку го извршува handler-от (во истата трансакција, преку `TenantTx` со `tenantId` од envelope-от), прави
   commit, па `ack`.

Ако handler-от падне, целата трансакција (вклучувајќи го записот во `processed_message`) се враќа назад, па
повторниот обид не се смета за дупликат.

### 8.3 Retry и DLQ

Грешка во handler-от: пораката се објавува во retry опашка со растечка пауза (1, 5, 25 s), `x-attempt` се зголемува;
по последниот дозволен обид се прави `nack(requeue=false)` и пораката завршува во `<svc>.events.dlq`. Невалиден
envelope оди директно во DLQ. Во логот останува `correlationId`. Подоцна (D7a) скрипта овозможува преглед и повторно
пуштање (`replay`) на мртвите пораки.

### 8.4 Гаранции

| Ризик | Решение |
|---|---|
| Запис успее, објавување падне (или обратно) | outbox |
| Иста порака двапати (relay падне, брокер повторно достави) | `processed_message` |
| Порака што секогаш фрла грешка | retry, па DLQ |
| Рестарт на брокер | durable + persistent + ручно `ack` |
| Сервис падне по commit, пред `ack` | пораката се доставува пак; дупликатот се игнорира |

### 8.5 Редослед на пораки

Брокерот не гарантира редослед меѓу различни опашки, ниту по retry. Затоа handler-ите се пишуваат да
**толерираат неподреденост**:

| Ситуација | Однесување |
|---|---|
| `payment.succeeded` по `reservation.expired` | `reservation` не менува статус, објавува `payment.refund_requested` |
| `payment.succeeded` кога веќе е `CONFIRMED` | без ефект (no-op) |
| `payment.failed` кога не е `PENDING` | без ефект |
| `reservation.expired` или `reservation.cancelled` стигне во `payment` пред `reservation.held` | отворено прашање: планот не дефинира; види Plan issues |
| `reservation.cancelled` за неплатена `PENDING` | `payment` `PENDING → CANCELLED` |

Ова е изводливо затоа што секоја промена на статус е атомарен `UPDATE ... WHERE status = <очекуван>`, а тригерите во
базата остануваат последна линија на одбрана.

---

## 9. Конкурентност и конзистентност

### 9.1 Спречување на двојна резервација

1. Слотовите се **пресметуваат** (не се чуваат) од распоред, исклучоци и постоечки `PENDING`/`CONFIRMED` прозорци.
2. Пресметката е само предлог. Вистинската заштита е exclusion constraint при `INSERT`: од двајца истовремени
   барања точно едно успева, другото добива `409`.
3. Прозорецот ја вклучува и паузата (`buffer`), па constraint-от ја гарантира и неа.

### 9.2 Идемпотентност на барања

`Idempotency-Key` (1 до 100 знаци) е задолжителен при креирање и откажување на резервација. Редот со клуч се
запишува во **иста** трансакција со промената; повторен клуч враќа зачуван одговор. Ист клуч со друго барање =
`422 IDEMPOTENCY_KEY_REUSED`. Неуспешно барање не остава клуч и може да се повтори. Клучевите се чуваат 7 дена
(`IDEMPOTENCY_RETENTION_DAYS`).

### 9.3 Атомарни премини и заклучување

Премините на статус се атомарни `UPDATE ... WHERE status = <очекуван>`; ако редот веќе не е во очекуваниот статус,
влијае на 0 редови. Преместувањето е една трансакција: старата се откажува првин (за новиот прозорец да може да се
преклопи), па се креира новата; ако било кој чекор падне, двата се враќаат назад.

### 9.4 Евентуална конзистентност: што гледа корисникот

| Момент | Состојба | Што гледа корисникот |
|---|---|---|
| по `CreateReservation` | `PENDING`, плаќање уште не постои | „подготовка на плаќање“ |
| по обработка на `reservation.held` | `payment` `PENDING` | копче **Pay now** |
| по webhook, пред `payment.succeeded` да стигне до `reservation` | `payment` `SUCCEEDED`, резервација `PENDING` | UI опрашува на ~2 s, кратко уште `PENDING` |
| по `payment.succeeded` | `CONFIRMED` | потврдена |

Прозорецот на нееднаквост е типично околу `OUTBOX_POLL_MS` плус време на обработка. Ако `catalog` е недостапен,
слотовите и креирањето враќаат 503 (достапноста се жртвува за да не се користат непознати правила); читањето на веќе
направени резервации не зависи од `catalog`.

### 9.5 Компромис со зависноста `reservation → catalog`

Подесувањата на давателот се читаат малку **пред** трансакцијата (не во неа), па во редок случај резервација користи
правила кои давателот токму ги променил. Прифатливо: промената важи за следните резервации, а snapshot-от ги чува
цената и траењето од моментот на резервација. Засилување (D8, опционално): локален read model во `reservation`,
полнет од настани `catalog.*`, што ја отстранува синхроната зависност.

---

## 10. Безбедност

| Мерка | Опис |
|---|---|
| **Единствен влез** | само `gateway` (и `web`) се изложени кон прелистувачот; внатрешните сервиси не се дел од јавната површина. Исклучок: `payment` ја изложува MockPay checkout страницата и webhook-от |
| **Сесии** | Better Auth (колачиња); `gateway` ја проверува секоја сесија преку `Auth.ValidateSession`; кеш 30 s само за позитивни резултати, бришење при одјава |
| **Улоги** | `PROVIDER` / `CONSUMER` / `ADMIN`, проверка во `gateway` (како `RoleGuard` во монолитот) и повторно во сервисот сопственик |
| **Граница на доверба** | внатрешните сервиси им веруваат на метаподатоците `x-actor-*` и `x-tenant-id` затоа што ги поставува само `gateway`. Тоа е свесен компромис: без mTLS/потпишани токени внатре. Мрежата на Compose не е изложена; ризикот е запишан во 15 |
| **DB улоги** | секој сервис има `<svc>_app` (`NOSUPERUSER`, `NOBYPASSRLS`) за работа и посебна `<svc>_owner` само за миграции; `<svc>_app` не може да се поврзе со туѓа база; во production се одбива поврзување како `*_owner` или `postgres` |
| **RLS** | `app.provider_id` по трансакција, `ENABLE` + `FORCE`; fail-closed. Единствени исклучоци се `SECURITY DEFINER` функции со фиксен `search_path` |
| **Webhook** | HMAC-SHA256 врз суров body со тајна `MOCKPAY_WEBHOOK_SECRET`, споредба во константно време, дедупликација по `eventId`, проверка на износ и валута |
| **Rate limit** | `@nestjs/throttler` на `gateway`; Better Auth има свој лимитер во `auth` (меморија) |
| **Валидација** | zod на `gateway` и повторно во сервисот (defence in depth) |
| **Логови** | никогаш колачиња, `authorization`, лозинки или тела; pino redaction |
| **Тајни** | преку env променливи (`.env`, не во git); во dev лозинките на DB се еднакви на името на улогата, само за dev |
| **CORS и origin** | дозволен само `FRONTEND_ORIGIN`; Better Auth origin проверка е секогаш вклучена |

---

## 11. Откривање на сервиси и распоредување

### 11.1 Откривање: Docker Compose DNS

Во Compose, сервисите се наоѓаат по име (`catalog:50052`, `auth:50051`, `reservation:50053`, `payment:50054`) преку
вградениот Docker DNS. Адресите се во env: `AUTH_GRPC_URL`, `CATALOG_GRPC_URL`, `RESERVATION_GRPC_URL`,
`PAYMENT_GRPC_URL`, `AUTH_HTTP_URL`, `RABBITMQ_URL`. Локално (сервисите се стартуваат со `pnpm dev`, инфраструктурата
во Compose) истите променливи покажуваат на `localhost`.

| Опција | Што е | Предност | Недостаток | Одлука |
|---|---|---|---|---|
| **Compose DNS** | Docker вградено име → IP | нула дополнителни компоненти, доволно за еден хост | нема динамичка регистрација, health-aware рутирање, ни повеќе хостови | **избрано** |
| Eureka | Netflix registry (Java/Spring) | зрела, со самоподнесување | JVM-специфична; во Node.js екосистем нема природна клиентска поддршка | не |
| Consul | HashiCorp registry + health checks | независна од јазик, DNS и HTTP API | дополнителна компонента за одржување | резерва ако предметот бара вистински registry |

Eureka и Zuul во објавата на курсот се споменати како **примери**, па registry не е задолжителен. Ако асистентите
инсистираат, Consul е запишан како опција (D8).

### 11.2 Распоредување

```mermaid
%% name: deployment
flowchart TB
  subgraph host["Еден хост (Docker Compose, проект rd)"]
    subgraph net["Docker мрежа"]
      web["web :3001"]
      gw["gateway :3000"]
      au["auth :3010 / 50051"]
      ca["catalog :3020 / 50052"]
      re["reservation :3030 / 50053"]
      pa["payment :3040 / 50054"]
      no["notification :3050"]
      pg[("postgres:16-alpine<br/>5433:5432<br/>volume pgdata")]
      mq[("rabbitmq:4-management<br/>5672, 15672<br/>volume rabbitdata")]
      mig["svc-migrate<br/>(еднократно, prisma migrate deploy)"]
    end
  end
  user["Прелистувач"] --> web
  user --> gw
  user --> pa
  web --> gw
  gw --> au
  gw --> ca
  gw --> re
  gw --> pa
  re --> ca
  au --> ca
  au --> pg
  ca --> pg
  re --> pg
  pa --> pg
  no --> pg
  au --> mq
  re --> mq
  pa --> mq
  no --> mq
  ca -.-> mq
  mig --> pg
```

- **Профили.** Инфраструктурата (`postgres`, `rabbitmq`) се стартува сама (`pnpm infra:up`); сервисите се под
  профил `app` (`pnpm stack:up`). Така програмер работи на еден сервис со `pnpm dev`, а останатото е во Compose.
- **Миграции.** Секој сервис има еднократен `<svc>-migrate` контејнер (`restart: "no"`) со `<svc>_owner` улогата;
  сервисот чека `service_completed_successfully`.
- **Редослед на стартување:** инфраструктура → миграции → `catalog` → `auth`, `reservation`, `payment` → `gateway` →
  `web`. Спроведено со `depends_on` + health checks (`/health`, gRPC health, `pg_isready`,
  `rabbitmq-diagnostics ping`).
- **Контејнери.** Multi-stage `Dockerfile` на `node:24-alpine`, не-root корисник, `HEALTHCHECK` на `/health`.
- **Конфигурација** исклучиво преку env променливи; `service-kit` ја валидира со zod при старт (брза грешка).
- **Мониторинг за демо:** RabbitMQ management UI на `http://localhost:15672` (корисник `rd`, лозинка `rd`).

---

## 12. Технологии и готови решенија

### 12.1 Преглед

| Слој | Избор | Зошто |
|---|---|---|
| Јазик | **TypeScript**, Node 24, ESM | ист стек како монолитот, строги типови, еден јазик на сите сервиси |
| Framework | **NestJS** | готов gRPC и RabbitMQ транспорт, DI, модули; кодот од монолитот се пренесува |
| Frontend | **Next.js** | постоечкиот фронтенд се копира непроменет |
| База | **PostgreSQL 16** + **Prisma 7** (`@prisma/adapter-pg`) | exclusion constraints, RLS, `tstzrange`; сурови SQL миграции каде Prisma не стигнува |
| Синхроно | **gRPC** (`@grpc/grpc-js`) + **Protobuf** (`ts-proto`) | строг контракт, генериран код, рокови, метаподатоци |
| Асинхроно | **RabbitMQ** (`amqplib`, `amqp-connection-manager`) | трајни опашки, ack, DLX, лесно за демо |
| Автентикација | **Better Auth** | постои во монолитот; сесии и колачиња |
| Валидација | **zod 4** | ист за DTO и за настани |
| Оркестрација | **Docker Compose** | еден хост, едноставно за училишна демо |
| Пакети | **pnpm workspaces** | monorepo со `@rd/*` пакети |
| Тестови | **Vitest**, **Playwright**, SQL тестови (`RAISE EXCEPTION`) | unit, e2e и тестови на правила во базата |
| Логови | **pino** (JSON) со `correlationId` | следливост |

### 12.2 Готови решенија: што се, алтернативи, зошто избрани

#### RabbitMQ

- **Што е:** брокер на пораки (AMQP 0-9-1) со exchanges, queues, bindings, ack и dead-lettering.
- **Алтернативи:** Apache Kafka, Redis Streams, NATS.
- **Зошто RabbitMQ:** потребна е **доставка на задача/настан до одреден потрошувач со ack и retry**, а не долготраен лог
  за повторно читање. Topic exchange природно ги рутира настаните според routing key; DLX и TTL дават retry/DLQ без
  дополнителен код; management UI е одличен за демо. Kafka е посилен за огромен проток и повторно читање (replay), но
  бара поголема инфраструктура и ги усложнува retry/DLQ по порака; за ~10 настани и мал обем е прекумерен.
  Споредбата ќе се прошири во финалниот документ (Kafka како идна работа).

#### PostgreSQL

- **Што е:** релациона база со богата поддршка за ограничувања и безбедност.
- **Алтернативи:** MySQL, MongoDB.
- **Зошто:** `EXCLUDE USING gist` на `tstzrange` ја решава двојната резервација на ниво на база; Row Level Security ја
  решава изолацијата на tenant-ите; тригери за статусите; `SELECT ... FOR UPDATE SKIP LOCKED` за outbox.
  Ништо од ова го нема на ист начин во MySQL/MongoDB.

#### Docker и Docker Compose

- **Што е:** контејнери и декларативен опис на повеќе контејнери на еден хост.
- **Алтернативи:** Kubernetes, Nomad, рачно покренување.
- **Зошто:** еден хост, една команда, Docker DNS како discovery; Kubernetes е прекумерен за проект од еден човек.

#### gRPC (`@grpc/grpc-js`)

- **Што е:** RPC рамка врз HTTP/2 со Protobuf шеми.
- **Алтернативи:** REST/JSON меѓу сервисите, GraphQL, Thrift.
- **Зошто:** строг контракт и генериран код (помалку грешки на границите), рокови (deadlines) и метаподатоци како
  дел од протоколот, помали пораки. REST меѓу сервисите би ја дуплирал валидацијата и не дава рокови стандардно.

#### Better Auth

- **Што е:** библиотека за автентикација (сесии, колачиња, лозинки) за TypeScript.
- **Алтернативи:** Keycloak, Auth0, Passport.js, сопствена имплементација.
- **Зошто:** веќе се користи во монолитот и тестовите за него постојат; не воведува посебен сервер, па `auth` останува
  мал сервис кој ја поседува својата база.

#### API gateway: сопствен NestJS наместо готов

- **Алтернативи:** Kong, Zuul (споменат во објавата), Envoy, NGINX.
- **Зошто сопствен:** gateway-от мора да го сочува точниот REST договор на монолитот, да ги преведува грешките, да
  композира одговори од два сервиса и да ја користи постоечката zod валидација. Тоа е логика, а не само рутирање.
  Готов gateway би бил конфигурација плус плагини за истото. Zuul е Java/Spring; Kong/Envoy се добар избор за
  производство, но овде би додале компонента што не ја сменува суштината.

### 12.3 Инсталација

Овој дел го пополнува D1b со вистински докази.

> TODO D1b: screenshot — RabbitMQ management UI (`http://localhost:15672`, корисник `rd`, лозинка `rd`; табовите
> Exchanges и Queues).
>
> TODO D1b: излез од `docker compose -f infra/docker-compose.yml ps` (постгрес и rabbitmq со статус `healthy`).
>
> TODO D1b: листинг на exchanges/queues од management API.

---

## 13. Отказ и отпорност

| Отказ | Што се случува | Како системот се однесува |
|---|---|---|
| `catalog` е паднат | `GetBookingContext` и `CreateProvider` падаат за ~2 s | слотови/креирање → 503 `UPSTREAM_UNAVAILABLE`; onboarding на давател → 503 (без ред во `account_role`); постоечки резервации и payment се читаат |
| `payment` е паднат | `reservation.held` се акумулира во `payment.events` | резервацијата се креира `PENDING`; по рестарт saga продолжува; ако hold истече, `EXPIRED` |
| `reservation` е паднат | HTTP 503 за слотови и резервации | настаните за `reservation` чекаат во `reservation.events`; по рестарт се обработуваат |
| `auth` е паднат | `ValidateSession` не успева | најава и рути со сесија → 503; јавните рути (именик) можат да работат без сесија |
| `gateway` е паднат | прелистувачот нема влез | нема загуба на податоци; stateless |
| `notification` е паднат | известувања се акумулираат | нема ефект врз резервации (чист потрошувач) |
| RabbitMQ е паднат | релејот не може да објави | податоците и outbox редовите се запишани; настаните се објавуваат по повторно поврзување (`amqp-connection-manager`) |
| DB на сервис е паднат | сервисот не може да чита/пишува | `/health` пријавува проблем; барањата до него → 503; другите сервиси не се засегнати |
| Дупликат порака | втор пристиг на ист `id` | `processed_message` → `ack` без ефект |
| Отровна порака | handler секогаш фрла | retry со пауза, па `<svc>.events.dlq`; ручен преглед/replay |
| Невалиден envelope | не поминува zod | директно во DLQ, без retry |
| Сервис падне по commit, пред `ack` | пораката се враќа во опашката | повторно доставување → дупликат → игнорирање |
| Webhook дупликат | ист `eventId` | `webhook_event` → 200 без ефект |
| Лажен webhook | погрешен потпис | 401 |
| Двајца истовремено за ист термин | обата пробуваат `INSERT` | exclusion constraint: еден успех, друг `409` |

Принцип: **никогаш не се губи запишан факт** (outbox, durable, persistent) и **никогаш не се применува ефект двапати**
(идемпотентност). Достапноста се жртвува пред конзистентноста кога тоа е потребно (403/503 наместо погрешен
одговор).

---

## 14. План за имплементација

Проектот е индивидуален и е поделен на независни фази (`docs/plans/`), групирани во бранови што можат да се
извршуваат паралелно.

| Фаза | Што | Зависи од | Бран |
|---|---|---|---|
| D0 | Monorepo, PostgreSQL + RabbitMQ во Compose, CI | — | 1 |
| D1a | Нацрт на овој документ | — | 1 |
| D2 | `@rd/proto`, `@rd/contracts`, `@rd/service-kit` | D0 | 2 |
| D3a | `auth` | D2 | 3 |
| D3b | `catalog` | D2 | 3 |
| D4 | `gateway` + `web` | D2 | 3 |
| D5 | `reservation` | D2 | 3 |
| D6a | `payment` + MockPay | D2 | 3 |
| D6b | Интеграција, целосен Compose, smoke, Playwright, Pay UI | D3a, D3b, D4, D5, D6a | 4 |
| D1b | Финален документ (усогласен со код) | D1a, D2 | 4 |
| D7a | DLQ алатки, refund при откажување, реплики + sweeper lock | D6b | 5 |
| D7b | `notification` + скрипти за демонстрација на откази | D6b | 5 |
| D8 | Мерење JSON/Protobuf, финален документ, презентација | D7a, D7b, D1b | 6 |

Мапирање на курсните фази (датумите се ориентациони, предмет на потврда од асистентите):

| Курсна фаза | Што се оценува | Рок | Проектни фази |
|---|---|---|---|
| 1. Пријава на тема | кратко описание со скица | пред првата колоквиумска недела | P1 (поднесено) |
| 2. Архитектура | овој документ + инсталирани готови решенија | околу крај на ноември | бран 1 + D1b; D0 за инсталација |
| 3. Започната имплементација | дел од клучните функции работат | средина на декември | крај на бран 4 (D6b) |
| 4. Финална презентација | целиот проект | крај на декември / втора колоквиумска недела / испитна сесија | бранови 5 и 6 |

Минимум за фаза 3: `docker compose up` ги стартува PostgreSQL, RabbitMQ и сервисите; `gateway` ја проверува сесијата и
препраќа преку gRPC; `reservation` креира задржување и објавува `reservation.held` преку outbox; `payment` (mock)
потврдува; `reservation` потврдува; неплатено задржување истекува; двојна резервација се одбива.

**Правило за кратење на опсегот** (ако се доцни): `notification` → реплики/advisory lock → refund при откажување →
оценки и преместување во `gateway` → целосниот Playwright паритет (остануваат само booking спецификациите). Никогаш
не се отсекуваат: outbox, идемпотентниот потрошувач, saga-та со истекување и exclusion constraint.

---

## 15. Ризици и ограничувања

| Ризик / ограничување | Влијание | Одговор |
|---|---|---|
| Една PostgreSQL инстанца | заедничка точка на откажување; не е вистинска изолација на ресурси | логичка изолација (база + улога по сервис); во продукција би биле посебни инстанци |
| Rate limit и кеш на сесии во меморија (по инстанца) | со повеќе реплики на `gateway` лимитите не се глобални | прифатливо за демо; Redis подоцна |
| Sweeper на една инстанца (до D7a) | со повеќе реплики би истекувале двојно | D7a: Postgres advisory lock; outbox relay е веќе безбеден (`SKIP LOCKED`) |
| Доверба меѓу сервиси преку метаподатоци | ако некој стигне до внатрешна мрежа, може да се претстави како корисник | `gateway` е единствен јавен влез; идеја за mTLS/потпишан токен ако има време |
| MockPay е симулиран провајдер | нема вистинска наплата, ниту PCI опсег | интерфејсот (checkout + потпишан webhook) е ист; Stripe test режим е дополнителна цел |
| Синхрона зависност `reservation → catalog` | недостапност на `catalog` го запира резервирањето | рок 2 s и јасна 503; D8: read model од настани |
| Мала неконзистентност помеѓу читање на правила и трансакција | резервација може да користи малку застарени правила | snapshot-от ја чува вистинската цена; прифатено (9.5) |
| Обем на проектот (индивидуален) | ризик од недовршување | независни фази, бранови и правило за кратење (14) |
| Тешко дебагирање низ сервиси | долги истраги | `correlationId` во секој лог, настан и повик од првиот ден |
| Отворени прашања од планот | видете Plan issues во handoff на D1a | се решаваат во D1b / од имплементациските фази |
| Само една валута на резервација, без конверзија | мешани валути → `MIXED_CURRENCY` | правило на домен од монолитот |
| Нема делумни враќања | давател откажува = целосен refund | поедноставување |

---

## 16. Речник

| Поим | Објаснување |
|---|---|
| **Provider (давател)** | Тој што нуди услуга; истовремено *tenant*: поседува услуги, распоред, подесувања и резервации |
| **Consumer (клиент)** | Тој што резервира |
| **Service (услуга)** | Што се резервира: траење, цена, `buffer`, режим на плаќање |
| **Reservation (резервација)** | Задржан или потврден термин што ги поврзува клиентот, давателот и услугите |
| **Slot (слот)** | Динамички изведен слободен термин; не се чува |
| **Fee (провизија)** | Провизија на платформата по давател (`amount`, подразбирано `0`); влегува во `ledger.platform_fee` |
| **Hold (задржување)** | Привремено `PENDING` држење на термин до `expires_at` додека не се плати |
| **Gateway** | Единствена влезна точка за прелистувачот |
| **gRPC** | Рамка за повик на функции меѓу сервиси врз HTTP/2 |
| **Protobuf** | Бинарен формат со шема, што го користи gRPC |
| **Брокер (RabbitMQ)** | Посредник што ги чува и доставува пораките |
| **Exchange / Queue / Binding** | Влез што рутира / опашка што чува / правило кое пораки од exchange одат во која опашка |
| **Routing key** | Етикета на порака (на пр. `reservation.held`) според која се рутира |
| **Saga** | Низа од локални трансакции во различни сервиси со компензации при неуспех |
| **Хореографија / оркестрација** | Saga без / со централен координатор |
| **Компензација** | Дејство кое го поништува ефектот на претходен чекор (на пр. refund) |
| **Outbox** | Табела во која настанот се запишува во иста трансакција со податокот, па се објавува подоцна |
| **Relay** | Процес што ги објавува непратените outbox редови |
| **Идемпотентност** | Повторено извршување дава ист резултат како едно |
| **`processed_message`** | Табела со id на обработени пораки (дедупликација) |
| **At-least-once** | Секоја порака се доставува барем еднаш (можни дупликати) |
| **Retry / DLQ / DLX** | Повторен обид / опашка за непоправливи пораки / exchange кој ги насочува кон DLQ |
| **Ledger** | Книга само за додавање на сите парични движења |
| **Snapshot** | Копија на туѓ податок во моментот на настанот (цена, траење, име) |
| **Exclusion constraint** | Ограничување во PostgreSQL кое забранува преклопување на `tstzrange` интервали |
| **RLS (Row Level Security)** | Филтрирање на редови по tenant на ниво на база |
| **Tenant** | Изолирана единица на податоци; тука Provider |
| **Correlation id** | Id што ги врзува сите повици, настани и логови од едно барање |
| **Deadline** | Максимално време за gRPC повик (2 s) |
| **HMAC** | Криптографски потпис врз порака со заедничка тајна (webhook) |
| **MockPay** | Симулиран платежен провајдер внатре во `payment` |
| **Sweeper** | Периодична задача во `reservation` што ги истекува задржувањата и ги завршува резервациите |
| **Discovery** | Начин сервисите да се најдат меѓусебно (тука Docker DNS) |
