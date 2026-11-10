# Дистрибуиран систем за онлајн резервации на термини: архитектура

*Студент: [Име Презиме, индекс] · Предмет: Дистрибуирани системи · Фаза 2: архитектура · Верзија: финална (D8)*

> **Статус на документот.** Финална верзија (D8), усогласена со имплементираниот систем. Контрактите се преземени
> од вистинските датотеки во репозиториумот: `.proto` извадоците од `packages/proto` (целите датотеки се во
> [прилогот](prilog-proto.md)), шемите и примерите на настаните од `@rd/contracts`, топологијата на RabbitMQ од
> `infra/rabbitmq/definitions.json`, а табелите и ER дијаграмите во 5.3 се проверени против
> `apps/*/prisma/schema.prisma` и `0001_init/migration.sql`. Секое тврдење е поврзано со код, тест или скрипта за
> демонстрација. Делот 14.1 покажува што е имплементирано наспроти планирано, а 15 ги наведува ограничувањата и
> идната работа. Мерењата (6.4 и 6.5) се повторливи со по една команда (`pnpm bench`, `pnpm bench:latency`).
> Доказот дека готовите решенија се инсталирани е во 12.3.

Од D9a, плаќањето оди преку граница кон надворешен провајдер (MockPay е посебен сервис, 4.5 и 7.3).

Дијаграмите се во **Mermaid** (се прикажуваат директно на GitHub); копии како посебни датотеки има во
`docs/architecture/diagrams/*.mmd`. Технички идентификатори (имиња на сервиси, routing keys, табели, RPC) се
пишуваат на англиски во `code` фонт.

## Список на дијаграми

| Дијаграм | Датотека | Дел |
|---|---|---|
| c4-context | `diagrams/c4-context.mmd` | 3.1 |
| c4-container | `diagrams/c4-container.mmd` | 3.2 |
| er-auth | `diagrams/er-auth.mmd` | 5.3 |
| er-catalog | `diagrams/er-catalog.mmd` | 5.3 |
| er-reservation | `diagrams/er-reservation.mmd` | 5.3 |
| er-payment | `diagrams/er-payment.mmd` | 5.3 |
| er-notification | `diagrams/er-notification.mmd` | 5.3 |
| rabbitmq-topology | `diagrams/rabbitmq-topology.mmd` | 6.2 |
| retry-dlq | `diagrams/retry-dlq.mmd` | 6.2 |
| saga-happy | `diagrams/saga-happy.mmd` | 7.3 |
| saga-webhook-retry | `diagrams/saga-webhook-retry.mmd` | 7.3 |
| saga-payment-failed | `diagrams/saga-payment-failed.mmd` | 7.4 |
| saga-hold-expired | `diagrams/saga-hold-expired.mmd` | 7.5 |
| saga-late-payment-closed | `diagrams/saga-late-payment-closed.mmd` | 7.6 |
| saga-late-payment | `diagrams/saga-late-payment.mmd` | 7.6 |
| saga-cancel-refund | `diagrams/saga-cancel-refund.mmd` | 7.7 |
| saga-duplicate | `diagrams/saga-duplicate.mmd` | 7.8 |
| saga-payment-down | `diagrams/saga-payment-down.mmd` | 7.8 |
| onboarding-mini-saga | `diagrams/onboarding-mini-saga.mmd` | 7.9 |
| state-reservation | `diagrams/state-reservation.mmd` | 7.10 |
| state-payment | `diagrams/state-payment.mmd` | 7.10 |
| outbox | `diagrams/outbox.mmd` | 8.1 |
| saga-out-of-order | `diagrams/saga-out-of-order.mmd` | 8.5 |
| deployment | `diagrams/deployment.mmd` | 11.2 |
| replicas | `diagrams/replicas.mmd` | 11.3 |

Секој дијаграм е наведен во текстот на означениот дел.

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

Прилог: [`.proto` датотеки](prilog-proto.md)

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
| F12 | Известувања за настаните од saga-та (сервис `notification`) | систем |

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

`MockPay` е надворешна компанија во улога на платежен провајдер. Во проектот е **посебен сервис и контејнер**
(`apps/mockpay`, порта 3060) без пристап до нашите бази и до RabbitMQ: со `payment` разговара само преку HTTP (Bearer
клуч во една насока, потпишан webhook во другата). `payment` го вика само преку интерфејсот `PaymentProvider` (4.5),
па истиот интерфејс подоцна може да ја прими и Stripe во test режим.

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
    reservation["reservation (2 реплики)<br/>HTTP :3030, gRPC :50053"]
    payment["payment<br/>HTTP :3040, gRPC :50054<br/>PaymentProvider адаптер"]
    notification["notification<br/>HTTP :3050"]
  end
  mockpay["mockpay (надворешен систем)<br/>HTTP :3060, состојба во меморија"]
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
  payment -->|"HTTP: сесии и враќања (Bearer)"| mockpay
  mockpay -->|"HTTP: потпишан webhook, со повторни обиди"| payment
  browser -->|"checkout страница и dashboard"| mockpay
```

Полни линии се синхрони повици (HTTP/gRPC), испрекинати се асинхрони настани преку RabbitMQ. Врската `payment` ↔ `mockpay` е HTTP и не поминува низ RabbitMQ.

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
| `payment` | плаќања, ledger, outbox за враќања (`provider_refund`) | граница кон надворешен провајдер, финансиска евиденција |
| `mockpay` | симулирани checkout сесии, доставувања на webhook, враќања (во меморија) | „надворешна компанија“: нема пристап до нашите податоци |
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
| `payment` | 3040 (`/health`, `POST /webhooks/:provider`) | 50054 |
| `notification` | 3050 | нема |
| `mockpay` | 3060 (checkout страница, `/dashboard`, API на провајдерот, `/demo/*`) | нема |
| PostgreSQL | 5433 на хост (5432 во контејнер) | нема |
| RabbitMQ | 5672 (AMQP), 15672 (UI) | нема |

Со две реплики на `reservation` (11.3) портите 3030 и 50053 не се објавуваат на хостот (две реплики не можат да
делат иста порта на хостот); `gateway` му пристапува преку Compose мрежата како `reservation:50053`.

### 4.1 `gateway`

**Одговорност.** Единствена влезна точка за прелистувачот. Нема бизнис логика и нема база.

- Го сервира **истото REST API како монолитот** (`/api/*`): иста патека, исто JSON тело, исти статуси и исто тело
  на грешка `{error, message}`. Затоа фронтенд и Playwright тестовите остануваат валидни и служат како краен
  прифатен тест.
- Ги проксира `/api/auth/*` до `auth` (HTTP, `http-proxy-middleware`), зачувувајќи `Cookie`/`Set-Cookie`.
- Валидира сесија за секоја рута што бара корисник преку `Auth.ValidateSession(cookie)`; позитивен резултат се
  кешира 30 s во меморија само ако сесијата **веќе има улога** ([`session.service.ts`](../../apps/gateway/src/auth/session.service.ts)):
  сметка што уште не поминала onboarding не се кешира, за првото барање по onboarding веднаш да ја види новата
  улога (грешка пронајдена при интеграцијата; тест `a session without a role (not onboarded yet) is not cached` во [`gateway.e2e-spec.ts`](../../apps/gateway/test/gateway.e2e-spec.ts)); негативен резултат не се кешира; при одјава
  записот се брише.
- Го валидира обликот на барањето (zod DTO од монолитот), го преведува HTTP во gRPC и gRPC грешка назад во HTTP.
- Генерира `x-request-id` и `x-correlation-id`, ги испраќа како gRPC метаподатоци и `X-Request-Id` го враќа во
  одговорот.
- Rate limiting (`@nestjs/throttler`, [`rate-limit.ts`](../../apps/gateway/src/rate-limit.ts)), CORS за
  `FRONTEND_ORIGIN`, безбедносни заглавија, ограничување на големина на тело. Лимити по минута: креирање,
  откажување и преместување на резервација 10 по сметка (се бројат и одбиените барања, на пр. `409`, затоа
  `scripts/demo/race.sh` чека чист прозорец), јавно пребарување слотови 60 по IP, onboarding и оценки 5, останато
  120. Бројачите се во меморија по инстанца.
- Рути со `slug` (`/api/providers/:slug/...`): прво `Catalog.GetProviderBySlug`, потоа повик до сервисот-сопственик
  со `provider_id` и `x-tenant-id`.
- Слободни `slug` рути: преведувањето `slug` → `provider_id` се кешира 60 s во меморија (slug-овите не се менуваат).
- Композиции (одговор од два сервиса): `GET /api/accounts/me` = `Auth.GetAccount` + (за Давател)
  `Catalog.GetProvider` за `{slug, timeZone}`; `GET /api/provider/reservations` = `Reservation.ListProviderReservations`
  + `Auth.GetConsumerNames` (името и е-поштата на клиентот ги знае само `auth`); `GET /api/reservations/:id/payment`
  = `Reservation.GetReservation` + `Payment.GetPaymentForReservation` (види подолу).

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
| `GET /api/providers`, `GET /api/providers/:slug` | јавно | `Catalog.ListProviders`, `Catalog.GetPublicProvider` (профил + активни услуги) |
| `GET /api/providers/:slug/slots` | јавно | `Catalog.GetProviderBySlug`, `Reservation.GetSlots` |
| `POST /api/providers/:slug/reservations` (`Idempotency-Key`) | Клиент | `Catalog.GetProviderBySlug`, `Reservation.CreateReservation` |
| `POST /api/reservations/:id/cancel` (`Idempotency-Key`) | Клиент, Давател | `Reservation.CancelReservation` |
| `POST /api/reservations/:id/reschedule` (`Idempotency-Key`) | Клиент | `Reservation.RescheduleReservation` |
| `POST /api/reservations/:id/rating` | Клиент | `Reservation.RateReservation` |
| `GET /api/providers/:slug/ratings` | јавно | `Catalog.GetProviderBySlug`, `Reservation.ListRatings` |
| `GET /api/provider/reservations` | Давател | `Reservation.ListProviderReservations`, `Auth.GetConsumerNames` |
| `POST /api/provider/reservations/:id/confirm`, `.../no-show` | Давател | `Reservation.ConfirmReservation/MarkNoShow` |
| `GET /api/me/reservations` | Клиент | `Reservation.ListConsumerReservations` |
| **`GET /api/reservations/:id/payment`** (нова) | Клиент-сопственик, Давател | `Reservation.GetReservation`, потоа `Payment.GetPaymentForReservation` |

**Зошто патот на плаќањето има два повика.** Табелите на `payment` се заштитени со RLS по `provider_id`, па секој
повик до `payment` мора да носи `x-tenant-id`. Клиентот (Consumer) не го знае `providerId`. Затоа `gateway` прво
повикува `Reservation.GetReservation(id)`: тој повик ја проверува сопственоста (клиентот на резервацијата, нејзиниот
давател или `ADMIN`; инаку `NOT_FOUND`) и го враќа `provider_id`, кој `gateway` го става во `x-tenant-id` на
вториот повик. Ако плаќање уште нема (настанот `reservation.held` не е обработен), `payment` враќа `NOT_FOUND`, а
`gateway` одговара `404 PAYMENT_NOT_READY` (UI покажува „подготовка на плаќање“).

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
  `GetAccount(user_id)`, `UpdateProfile(user_id, name?, date_of_birth?, clear_date_of_birth)`, `GetConsumerNames(ids[])` (непознати id се
  изоставаат).
- **Објавува:** `account.onboarded`. **Потрошува:** ништо.
- **Синхрона зависност:** `catalog` (`CreateProvider` при onboarding на Давател).
- **Onboarding како мини-saga** (дијаграм во 7.9): `CreateProvider` се повикува **пред** да се запише улогата, за
  зафатен `slug` да се одбие веднаш (`SLUG_TAKEN`). Ако записот на улогата потоа не успее, редот во `catalog` е
  безопасен, а повторниот обид е идемпотентен. Ако `catalog` е недостапен, onboarding завршува со 503 и **не**
  остава ред во `account_role`.
- `ValidateSession` прима суров `Cookie` заглавие и повикува `auth.api.getSession`; сесија без улога се враќа како
  `Session` без `role` (корисникот е најавен, но не е поминал onboarding); невалидна или истечена сесија дава
  `UNAUTHENTICATED`.
- Улогата се запишува еднаш и не се менува.

### 4.3 `catalog`

**Одговорност.** Модулот `providers` од монолитот плус провизијата (`Fee`) на платформата. Извор на „booking
context“ за `reservation`.

- **Податоци:** `catalog.provider`, `catalog.fee`, `catalog.service`, `catalog.provider_schedule`,
  `catalog.provider_exception`, `outbox`, `processed_message`. Шемата се вика `catalog` (во монолитот
  `reservation.*`), па SQL се пренесува речиси дословно.
- **gRPC (`rd.catalog.v1.CatalogService`):** `CreateProvider` (идемпотентен по `provider_id`, `SLUG_TAKEN` при
  конфликт), `GetProvider`, `GetProviderBySlug`, `GetPublicProvider` (јавен профил + неархивирани услуги),
  `ListProviders`, `GetSettings`, `UpdateSettings`, `ListServices`,
  `CreateService`, `UpdateService`, `ArchiveService`, `GetSchedule`, `ReplaceSchedule`, `ListExceptions`,
  `CreateException`, `DeleteException`, `GetFee`, **`GetBookingContext(provider_id, service_ids[])`**.
- **Објавува/потрошува:** ништо во оваа фаза (queue `catalog.events` е создадена, но без binding).
- **Синхрони зависности:** нема (листен сервис).
- Улогата `PROVIDER` е потребна за рутите за управување; `x-actor-id` е id на давателот, а несовпаѓање дава
  `FORBIDDEN`.
- `PAY_UPFRONT` е сега **дозволен** (одбивањето со 422 од монолитот се отстранува).
- При креирање на давател се создава и стандардна провизија со `amount = 0` (опис „Platform fee“) во истата
  трансакција; `GetFee` ја враќа најновата провизија на давателот. API за менување на провизија нема (подоцна:
  Platform Admin).
- Пребарувањето по име во именикот бара по `provider.display_name` (копија на името на сметката, зашто `catalog` не
  ја гледа табелата `user`).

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
- **Потрошува:** `payment.succeeded`, `payment.failed` (точно овие два routing key; види 6.2).
- **Saga handler-и:** `payment.succeeded` → `PENDING → CONFIRMED` + `reservation.confirmed`; ако резервацијата е веќе
  `EXPIRED` или `CANCELLED`, нема промена на статус, а се објавува `payment.refund_requested` (`LATE_PAYMENT`); ако е
  веќе `CONFIRMED`, нема ефект. `payment.failed` → `PENDING → CANCELLED` (`cancelledBy = SYSTEM`) +
  `reservation.cancelled`; во друг статус нема ефект.
- **Синхрона зависност:** `catalog`. `GetBookingContext` се повикува **пред** да се отвори трансакцијата (слотови и
  креирање); `GetProvider` при откажување (за `cancellation_cutoff_minutes`). Ако `catalog` не одговара за 2 s,
  барањето завршува со `UPSTREAM_UNAVAILABLE` (503) и ништо не се запишува.
- **Snapshot при резервација:** `GetBookingContext` враќа податоци што `reservation` ги **копира** во својата база
  (наслов, траење, `buffer`, цена, валута и `payment_mode` на секоја услуга; `slug`, име и `fee_id`/`fee_amount` на
  давателот), па подоцнежна промена во `catalog` не ја менува постојната резервација. `payment_mode` на
  резервацијата е најстриктниот од избраните услуги (`PAY_UPFRONT`, па `PAY_ON_SITE`, па `FREE`).
- **Правило за статус при креирање:** `PAY_UPFRONT` е секогаш `PENDING` (со `expires_at`), без оглед на
  `auto_confirm`; во останатите режими важи `auto_confirm`.
- **Нема поставена провизија = 0.** Ако `catalog` нема провизија за давателот, `reservation` смета `fee_amount = 0.00`,
  во базата `fee_id` е `NULL`, а `reservation.held` носи `feeId` од нули (`00000000-0000-0000-0000-000000000000`)
  како placeholder, бидејќи шемата на настанот бара непразен `feeId` (тест во `apps/reservation/test`).
- **Заклучување пред exclusion constraint.** Пред `INSERT` во табелата со constraint-от, `reservation` зема
  `pg_advisory_xact_lock` по давател ([`reservation.repository.ts`](../../apps/reservation/src/infrastructure/reservation.repository.ts)):
  без него истовремени вметнувања предизвикуваа заглавувања на заклучувања. Constraint-от останува последна
  заштита; губитниците најчесто добиваат `SLOT_UNAVAILABLE` наместо `SLOT_TAKEN` (двата се `409`).
- **Sweeper** (`@nestjs/schedule`): `PENDING` со поминат `expires_at` → `EXPIRED` (+ `reservation.expired`),
  `CONFIRMED` со завршен прозорец → `COMPLETED`, дневно чистење на стари идемпотентни клучеви.
- **Скалирање.** Работи во **две реплики** (`deploy.replicas: ${RESERVATION_REPLICAS:-2}` во
  [`infra/docker-compose.yml`](../../infra/docker-compose.yml)). Сервисот е без состојба; outbox relay е безбеден за
  повеќе реплики (`FOR UPDATE SKIP LOCKED`), а sweeper-от и дневното чистење работат под `pg_try_advisory_xact_lock`,
  па во еден тик работи само една реплика ([`sweeper.ts`](../../apps/reservation/src/sweeper.ts)). Детали и доказ: 11.3.

### 4.5 `payment`

**Одговорност.** Нов код (во монолитот постоеја само табели): плаќање и checkout кај надворешен провајдер, webhook,
ненадоместлив ledger, outbox за враќање на пари.

- **Податоци:** `payment.payment`, `payment.ledger` (само додавање), `payment.provider_refund`, `payment.webhook_event`,
  `payment.reservation_closure` (за неподредени настани, види 8.5), `outbox`, `processed_message`.
- **gRPC (`rd.payment.v1.PaymentService`):** `GetPaymentForReservation`, `ListLedger`.
- **HTTP на `:3040`:** `/health` и `POST /webhooks/:provider` (потпишан webhook; име на непознат или неактивен
  провајдер → `404`). Страницата за плаќање веќе не е дел од `payment`.
- **Потрошува:** `reservation.held`, `reservation.expired`, `reservation.cancelled`, `payment.refund_requested`.
- **Објавува:** `payment.succeeded`, `payment.failed`, `payment.refunded`.
- **Handler-и:** `reservation.held` → `payment` `PENDING` + ledger `PENDING` (без checkout сесија: ја создава
  работникот, види подолу); `reservation.expired` и `reservation.cancelled` → `PENDING → CANCELLED`; `reservation.cancelled` за веќе платено
  плаќање (`SUCCEEDED`) → `REFUNDED` + ledger `REFUNDED` + `payment.refunded`; `payment.refund_requested` →
  `SUCCEEDED → REFUNDED` + ledger `REFUNDED` + `payment.refunded`. Трите патеки на враќање на пари се во 7.6 и 7.7.
- **Граница кон провајдерот (`PaymentProvider`).** Интерфејс во `apps/payment/src/providers/`: `createCheckout`,
  `expireCheckout`, `refund` и `parseWebhook` (проверка на потпис + превод во нормализиран настан
  `succeeded | failed | refunded`). Активниот провајдер се бира со `PAYMENT_PROVIDER` (`mockpay` по подразбирање; Stripe
  е дополнителна цел, D9b). `payment` не знае како изгледа сесијата кај провајдерот: чува само `provider`,
  `provider_session_id`, `checkout_url`, `provider_payment_id`.
- **MockPay како надворешен систем.** Посебен сервис (`apps/mockpay`, `:3060`): Stripe-слично JSON API
  (`POST /v1/checkout/sessions`, `/expire`, `POST /v1/refunds`, заглавие `Idempotency-Key`) заштитено со
  `Authorization: Bearer ${MOCKPAY_API_KEY}`; checkout страница со форма за картичка (`4242 4242 4242 4242` успева,
  `4000 0000 0000 0002` е одбиена, `4000 0000 0000 9995` нема средства, `4000 0000 0000 0077` е „бавна банка“);
  `/dashboard` со сесии, секој обид за доставување на webhook (статус, латенција) и враќања. Состојбата е само во
  меморија: рестарт ги губи отворените сесии (граница на симулаторот, не на системот).
- **Потпишан webhook.** `MockPay-Signature: t=<unix>,v1=hex(hmac_sha256(MOCKPAY_WEBHOOK_SECRET, "<t>.<rawBody>"))`,
  толеранција 300 s, споредба во константно време; body `{id, type, createdAt, data}` со типови `checkout.succeeded`,
  `checkout.failed`, `checkout.expired`, `refund.succeeded`. Овие типови се **надворешни** (не се на RabbitMQ, види
  `event-catalog.md`). Ако `payment` не одговори со 2xx за 5 s, MockPay повторува со чекор 2, 5, 10, 30, 60, 60… s
  до 15 минути, секогаш со истиот `id` на настанот.
- **Асинхрон checkout (работник).** `reservation.held` само го создава редот `PENDING`; `CheckoutWorker` (опрашување
  на ~1 s) ја создава сесијата кај провајдерот со `Idempotency-Key = payment.id`, па го запишува `checkout_url`.
  Ако провајдерот не е достапен, се повторува со backoff 2, 4, 8… (највеќе 60 s) додека плаќањето е `PENDING`, и истиот
  клуч гарантира една сесија. Затоа `GetPaymentForReservation` враќа `checkoutUrl` дури кога постои, а UI дотогаш
  покажува „подготовка на плаќање“. Работникот зема „должни“ редови преку `SECURITY DEFINER` функција
  (`claim_checkouts`, `FOR UPDATE SKIP LOCKED`) зашто работи без tenant, а `FORCE RLS` важи и за сопственикот;
  backoff-от е истовремено и закуп, па втора реплика не го презема редот додека првиот повик трае. Над тоа стои
  `pg_try_advisory_xact_lock`.
- **Outbox за враќање на пари (`provider_refund`).** Секој пат кога се запишува ред `REFUNDED` во ledger (откажување на
  платена резервација, `payment.refund_requested`, задоцнет webhook врз `CANCELLED` плаќање), во **истата
  трансакција** се вметнува и ред `provider_refund` (`PENDING`). `RefundWorker` го праќа до провајдерот
  (`Idempotency-Key = provider_refund.id`) → `SUBMITTED`; webhook-от `refund.succeeded` го затвора во `SUCCEEDED`.
  Неповратна грешка (400/404/409/422) или 20 обиди → `FAILED` со `last_error`. Така „парите се вратени“ никогаш не
  зависи од тоа дали провајдерот бил достапен во моментот на одлуката.
- **Здравје.** `/health` покажува `pendingCheckouts`, `pendingRefunds` и `awaitingRefundWebhook` покрај заостанатоста
  на outbox.
- **Webhook обработка:** `POST /webhooks/:provider` → `parseWebhook` (потпис, инаку 401) → прво се запишува
  `webhook_event(event_id)` (дупликат = `200 {result:"duplicate"}` без ефект, се запишува во логот) → износот и валутата мора да се совпаѓаат (инаку 422) → промена на статус + ред во
  ledger + outbox настан во **една** трансакција → 200 дури по commit. Неочекуван настан (на пр. застарен
  `checkout.failed` по успехот) се одговара со `200 {result:"ignored"}`, исто така со запис во логот.
- **Webhook без tenant:** давателот се наоѓа преку `SECURITY DEFINER` функција `lookup_provider_by_payment_ref`
  (по `provider_session_id`),
  потоа `TenantTx`.
- **`CANCELLED` плаќање никогаш не се враќа во `SUCCEEDED`.** Ако клиентот плати откако плаќањето е затворено,
  парите се во ledger (`SUCCEEDED` + `REFUNDED`), а статусот на `payment` останува `CANCELLED`
  ([`payment.service.ts`](../../apps/payment/src/payment/payment.service.ts), `onPaymentCaptured`; тест
  `late payment race 1` во [`payment.e2e-spec.ts`](../../apps/payment/test/payment.e2e-spec.ts)).
- **RLS и сопственикот на табелата.** `payment_owner` не е superuser, а `FORCE ROW LEVEL SECURITY` важи и за
  сопственикот на табелата; `SECURITY DEFINER` функциите се извршуваат како сопственик. Затоа
  `lookup_provider_by_payment_ref` (webhook без tenant) бара политика `owner_lookup` (само `SELECT` врз
  `payment.payment`, за `payment_owner`), види [`0001_init/migration.sql`](../../apps/payment/prisma/migrations/0001_init/migration.sql).
  `payment_app` останува целосно изолиран (SQL тест
  [`test_rls_and_grants.sql`](../../apps/payment/test/test_rls_and_grants.sql)).

### 4.6 `notification`

**Одговорност.** Чист потрошувач на настани: покажува дека нов сервис може да се додаде без промена во другите.
Нема gRPC, само `/health` на `:3050`; ништо не зависи од него, па неговиот пад не влијае на резервациите.

- **Опашка:** една, `notification.events`, врзана на `#` (слуша сè); обработува `reservation.held|confirmed|expired|
  cancelled`, `payment.succeeded|refunded` и `account.onboarded`. `payment.failed` и `payment.refund_requested` ги
  игнорира (`ack` без ефект), како секој тип без handler.
- **„Праќање“** е еден ред во `notification.notification(id, type, reservation_id, provider_id, recipient_hint, body,
  created_at)` плус еден лог ред `notification sent: <body>` со `correlationId` (без е-пошта). Примачот е само id
  (`consumer:<id>` или `provider:<id>`), без лични податоци ([`compose.ts`](../../apps/notification/src/notifications/compose.ts)).
- **Идемпотентен** преку `processed_message`; нема outbox (не објавува). Улогата `notification_app` има само
  `SELECT, INSERT` врз `notification`.
- **Тестови:** [`notification.e2e-spec.ts`](../../apps/notification/test/notification.e2e-spec.ts) (11): по еден ред за
  секој од седумте типа, дупликат = еден ред, игнорирани типови без ред, невалиден envelope → `nack` без requeue.
- **Замена:** „праќањето“ може да стане вистински e-mail адаптер без промена во другите сервиси.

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

`<svc>` ∈ {`auth`, `catalog`, `reservation`, `payment`, `notification`} (и `notification`). Улогата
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

Табелите и дијаграмите подолу се проверени (D8) против вистинските Prisma шеми
(`apps/<svc>/prisma/schema.prisma`) и ги рачно напишаните миграции (`apps/<svc>/prisma/migrations/0001_init/migration.sql`).
Колоните `created_at`/`updated_at` се изоставени од дијаграмите заради читливост. Сите ER дијаграми имаат
**текстуални id наместо странски клучеви преку бази**.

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
| `reservation` | `id`, `provider_id`, `consumer_id`, `booking_window` (`tstzrange`), `buffer_minutes`, `price`, `currency`, `status`, `expires_at`, `payment_mode`, `fee_id` (може `NULL`), `fee_amount`, `provider_slug`, `provider_name` |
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
    string fee_id "NULL ако нема провизија"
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
- **Политика `owner_all`.** Исто како кај `payment` (4.5): `reservation_owner` не е superuser, `FORCE` важи и за него, а
  `SECURITY DEFINER` функциите работат како сопственик. Затоа четирите tenant табели (`reservation`,
  `reservation_service`, `rating`, `idempotency_key`) имаат политика `owner_all` само за `reservation_owner`;
  `reservation_app` останува изолиран ([`test_hardening.sql`](../../apps/reservation/test/test_hardening.sql)).
- `SECURITY DEFINER` функции за легитимни пристапи преку tenant-и: `consumer_reservations()`,
  `lookup_reservation_provider()`, `expire_due_holds()`, `complete_finished_reservations()`,
  `purge_idempotency_keys()`.

#### `payment_db` (шема `payment`)

| Табела | Клучни колони |
|---|---|
| `payment` | `id`, `provider_id`, `reservation_id` (unique), `consumer_id`, `amount`, `currency`, `fee_amount`, `status`, `expires_at`, `provider`, `provider_session_id` (unique), `checkout_url`, `provider_payment_id`, `checkout_attempts`, `checkout_next_at`, `checkout_last_error`, `checkout_ref` (наследено, не се пишува), `correlation_id` |
| `ledger` | `id`, `provider_id`, `consumer_id`, `payment_id`, `reservation_id`, `amount` (бруто), `platform_fee`, `service_cost`, `currency`, `status` |
| `provider_refund` | `id`, `provider_id`, `payment_id` (unique), `amount`, `currency`, `status` (`PENDING`, `SUBMITTED`, `SUCCEEDED`, `FAILED`), `provider_refund_id`, `attempts`, `next_attempt_at`, `last_error`: outbox за враќања кон провајдерот |
| `webhook_event` | `event_id` (pk), `ref`, `outcome`, `provider_id`, `received_at`: дедупликација на webhook-ови |
| `reservation_closure` | `reservation_id` (pk), `provider_id`, `status` (`EXPIRED`/`CANCELLED`), `closed_at`: за настани што стигнале пред плаќањето (8.5) |
| `outbox`, `processed_message` | види 5.4 |

```mermaid
%% name: er-payment
erDiagram
  PAYMENT ||--o{ LEDGER : "append only entries"
  PAYMENT ||--o| PROVIDER_REFUND : "refund outbox"
  PAYMENT {
    uuid id PK
    string provider_id
    string reservation_id UK "text id"
    string consumer_id
    decimal amount
    string currency
    decimal fee_amount "snapshot"
    string status "PENDING, SUCCEEDED, FAILED, CANCELLED, REFUNDED"
    timestamptz expires_at
    string provider "mockpay"
    string provider_session_id UK "NULL додека работникот не создаде сесија"
    string checkout_url
    string provider_payment_id
    int checkout_attempts
    timestamptz checkout_next_at "backoff и закуп"
    uuid correlation_id "од reservation.held"
  }
  LEDGER {
    uuid id PK
    string provider_id
    string consumer_id
    uuid payment_id FK
    string reservation_id "text id"
    decimal amount "gross"
    decimal platform_fee
    decimal service_cost "amount minus platform_fee"
    string currency
    string status "PENDING, SUCCEEDED, FAILED, REFUNDED"
  }
  PROVIDER_REFUND {
    uuid id PK "= Idempotency-Key кон провајдерот"
    string provider_id
    uuid payment_id FK "unique, враќањата се целосни"
    decimal amount
    string currency
    string status "PENDING, SUBMITTED, SUCCEEDED, FAILED"
    string provider_refund_id
    int attempts
    timestamptz next_attempt_at
    string last_error
  }
  WEBHOOK_EVENT {
    string event_id PK "dedupe of provider webhooks"
    string ref
    string outcome
    string provider_id
    timestamptz received_at
  }
  RESERVATION_CLOSURE {
    string reservation_id PK "text id, no FK"
    string provider_id
    string status "EXPIRED, CANCELLED"
    timestamptz closed_at
  }
```

`webhook_event` и `reservation_closure` не се врзани со странски клуч: првата се проверува пред да се допре
`payment`, а втората по дефиниција постои кога редот во `payment` уште го нема. Enum-от `LedgerStatus` во `payment.proto` и во Prisma шемата има и вредност `COMPLETED`, наследена од монолитот;
ниту еден код не ја запишува (saga-та користи `PENDING`, `SUCCEEDED`, `FAILED`, `REFUNDED`), па е изоставена од
дијаграмот. Не е отстранета од `.proto`, зашто правилото „само додавање“ (6.1) забранува бришење. Во `.proto`
вредностите се со префикс `LEDGER_` (proto3 enum вредностите се на ниво на пакет); во базата се пишува без него.

- **Ledger само за додавање:** тригер `guard_ledger_immutability` забранува `UPDATE` и `DELETE`; `payment_app` нема
  такви права. Исправки се прават исклучиво со нови редови (напр. `SUCCEEDED` па `REFUNDED`).
- **Премини на `payment.status`:** `PENDING → SUCCEEDED | FAILED | CANCELLED`, `SUCCEEDED → REFUNDED`; сè друго се
  одбива (`guard_payment_status`).
- **RLS** по `provider_id` врз `payment`, `ledger` и `provider_refund`. Работниците земаат работа преку `SECURITY DEFINER`
  функциите `claim_checkouts`, `claim_refunds` и `worker_backlog` (миграција `0002_payment_provider`).

#### `notification_db` (шема `notification`)

| Табела | Клучни колони |
|---|---|
| `notification` | `id` (uuid, генериран), `type`, `reservation_id`, `provider_id`, `recipient_hint`, `body`, `created_at` |
| `processed_message` | види 5.4 (нема `outbox`: сервисот не објавува) |

```mermaid
%% name: er-notification
erDiagram
  NOTIFICATION {
    uuid id PK
    string type "routing key на настанот"
    string reservation_id "text id, може NULL"
    string provider_id "text id, може NULL"
    string recipient_hint "consumer:id или provider:id"
    string body
    timestamptz created_at
  }
  PROCESSED_MESSAGE {
    uuid message_id PK
    string type
    timestamptz processed_at
  }
```

Нема RLS (не содржи tenant податоци за читање преку апликацијата) и нема лични податоци: само id-а од настаните.

### 5.4 Заеднички табели: `outbox` и `processed_message`

Ги има во секоја шема што објавува или консумира настани: `outbox` и `processed_message` во `auth`, `reservation` и
`payment`, само `processed_message` во `notification` (не објавува); во `catalog` се создадени, но не се користат. SQL го дава `@rd/service-kit` (`outbox.sql`) и се вметнува во првата
миграција на секој сервис. Табелите немаат RLS: не содржат tenant податоци за читање, а ги пишуваат релејот и
потрошувачот без tenant контекст.

| Табела | Колони | Намена |
|---|---|---|
| `outbox` | `id` (uuid, = `envelope.id`), `routing_key`, `payload` (jsonb, целиот envelope), `created_at`, `published_at`, `attempts`, `last_error` | настани чекаат објавување; индекс врз необјавени редови |
| `processed_message` | `message_id` (uuid, pk), `type`, `processed_at` | дедупликација на примени пораки |

Улогата `<svc>_app` добива `SELECT, INSERT, UPDATE, DELETE` врз `outbox` и `SELECT, INSERT, DELETE` врз
`processed_message`.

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

Контрактите (`.proto`) живеат во `packages/proto/proto/` (по една датотека за сервис, плус `common.proto` и
`health.proto`; вкупно 36 RPC), пакетите се викаат `rd.<service>.v1`. Целите датотеки се во [прилогот](prilog-proto.md).
Типовите се генерираат со `ts-proto` (само TypeScript типови и интерфејси за Nest контролерите); самото
серијализирање на Protobuf го прави `@grpc/proto-loader` при извршување, со исти опции кај сите сервиси и клиенти.
Правила (напишани како коментар на врвот на `common.proto`): инстанти како `google.protobuf.Timestamp`; износи и децимали како `string` (`"1500.00"`), за да
нема грешки со децимална точка/заокружување; id како `string`; локален датум (`2026-12-10`) и време (`09:30`) како
`string`; `optional` за nullable полиња. Полињата ги следат JSON облиците на монолитот (snake_case), за `gateway` да
врати идентичен одговор.

#### RPC по сервис

| Сервис | RPC |
|---|---|
| `AuthService` | `ValidateSession`, `Onboard`, `GetAccount`, `UpdateProfile`, `GetConsumerNames` |
| `CatalogService` | `CreateProvider`, `GetProvider`, `GetProviderBySlug`, `GetPublicProvider`, `ListProviders`, `GetSettings`, `UpdateSettings`, `ListServices`, `CreateService`, `UpdateService`, `ArchiveService`, `GetSchedule`, `ReplaceSchedule`, `ListExceptions`, `CreateException`, `DeleteException`, `GetFee`, `GetBookingContext` |
| `ReservationService` | `GetSlots`, `CreateReservation`, `CancelReservation`, `RescheduleReservation`, `ConfirmReservation`, `MarkNoShow`, `ListProviderReservations`, `ListConsumerReservations`, `GetReservation`, `RateReservation`, `ListRatings` |
| `PaymentService` | `GetPaymentForReservation`, `ListLedger` |
| сите | `grpc.health.v1.Health` (`Check`, `Watch`) |

Вкупно: `AuthService` 5, `CatalogService` 18, `ReservationService` 11, `PaymentService` 2 RPC. Секој RPC од табелата е
употребен во рутите на `gateway` (4.1) или меѓу сервисите (`CreateProvider`, `GetBookingContext`, `GetProvider`,
`GetReservation`).

Одлуки вградени во самите пораки (запишани како коментари во `.proto`):

- **Идентитетот на повикувачот не е во телото** туку во метаподатоците; ид-овите во телото што го дуплираат (на пр.
  `consumer_id` во `CreateReservationRequest`) се проверуваат дека се еднакви на `x-actor-id`.
- **Делумно ажурирање:** `optional` поле = „постави“, неподесено = непроменето; за JSON `null` на монолитот постојат
  булови `clear_bio` и `clear_date_of_birth`.
- **`Idempotency-Key`** на монолитот е поле `idempotency_key` во `CreateReservationRequest`,
  `CancelReservationRequest` и `RescheduleReservationRequest`.
- **`http_status`** во `ReservationResult`/`RescheduleResult` го пренесува статусот што го враќал монолитот (201 или
  200; при повторно пуштање зачуваниот статус), па `gateway` одговара идентично.
- **Слотови** се `string` прикажани во бараната часовна зона со офсет (`2026-12-10T09:00:00+01:00`), точно како JSON
  на монолитот, а не `Timestamp`.
- **`Reservation`** ги носи полињата на монолитот плус додатоци за saga-та (`provider_id`, `consumer_id`,
  `payment_mode`, `fee_amount`); `gateway` ги враќа само полињата на монолитот.
- **Листа на резервации за давател:** `consumer_id` се враќа од `reservation`, а името и е-поштата ги
  додава `gateway` од `Auth.GetConsumerNames`.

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
- Сервисите фрлаат `AppError(code, message)` (кодовите од монолитот + нови: `UNAUTHENTICATED` 401, `ROLE_REQUIRED`
  403, `PAYMENT_REQUIRED` 409, `PAYMENT_NOT_READY` 404, `UPSTREAM_UNAVAILABLE` 503, `UPSTREAM_TIMEOUT` 504, `INTERNAL`
  500). `@rd/service-kit` го мапира во gRPC статус со trailers `x-error-code` и `x-http-status` (плус `x-error-details`
  за дополнителни полиња, на пр. листа на грешки од валидација); `gateway` го враќа во HTTP `{error, message}` со
  истиот статус како монолитот. Ако trailers нема, `UNAVAILABLE` → 503 `UPSTREAM_UNAVAILABLE`, `DEADLINE_EXCEEDED` →
  504 `UPSTREAM_TIMEOUT`.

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

#### Извадоци од вистинските `.proto` датотеки

Извадоците се копирани од `packages/proto/proto/` (без измени; со `// ...` е означено изоставено место). Целите
датотеки се во [прилогот](prilog-proto.md).

**`common.proto`: заеднички типови** (`PaymentMode` е и snapshot-вредност во резервацијата):

```proto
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
```

**`catalog.proto`: услугата и контекстот за резервирање** (`GetBookingContext` го користи `reservation`):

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

// ...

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

**`reservation.proto`: креирање на резервација** (`CreateReservation` носи `idempotency_key`; одговорот го носи
`http_status`):

```proto
enum ReservationStatus {
  RESERVATION_STATUS_UNSPECIFIED = 0;
  PENDING = 1;
  CONFIRMED = 2;
  COMPLETED = 3;
  CANCELLED = 4;
  EXPIRED = 5;
  NO_SHOW = 6;
}

// ...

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

// ...

message CreateReservationRequest {
  string provider_id = 1;
  string consumer_id = 2;  // must equal x-actor-id
  repeated string service_ids = 3;
  google.protobuf.Timestamp start_at = 4;
  string idempotency_key = 5;
}
```

**`payment.proto`: услуга и порака за плаќање** (`LEDGER_` префиксот е заради опсегот на enum вредностите во proto3):

```proto
// payment service (gRPC 50054). The provider webhook is HTTP on 3040 (POST /webhooks/:provider), not gRPC.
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
```

`GetBookingContext` ги враќа правилата на `ProviderCatalogService.getBookingContext` од монолитот (непозната или
архивирана услуга = `SERVICE_NOT_BOOKABLE`, мешани валути = `MIXED_CURRENCY`, непознат давател = `NOT_FOUND`) плус
`slug`, `name` и `fee`.

### 6.2 Асинхроно: RabbitMQ

RabbitMQ е брокерот (споредба со Kafka во 12.2). Целата топологија е зададена декларативно во
`infra/rabbitmq/definitions.json` и се вчитува при првиот старт на празен волумен; состојбата на живата инстанца е
прикажана во 12.3. Корисник `rd`/`rd`, vhost `/`.

#### Exchanges

| Име | Тип | Улога |
|---|---|---|
| `reservation.events` | topic, durable | сите настани се објавуваат тука; routing key = типот на настанот |
| `reservation.events.retry` | topic, durable | влез во „чекалниците“ за повторен обид; key `<svc>.retry` |
| `reservation.events.dlx` | topic, durable | dead-letter exchange за непоправливи пораки; key `<svc>.dead` |

#### Queues

Секој од четирите потрошувачи (`catalog`, `reservation`, `payment`, `notification`) има по три durable опашки:

| Опашка | Улога | Аргументи |
|---|---|---|
| `<svc>.events` | главна опашка од која чита сервисот | `x-dead-letter-exchange=reservation.events.dlx`, `x-dead-letter-routing-key=<svc>.dead` |
| `<svc>.events.retry` | чекална без потрошувач; TTL се поставува по порака | `x-dead-letter-exchange=""` (default exchange), `x-dead-letter-routing-key=<svc>.events` |
| `<svc>.events.dlq` | мртви пораки за рачен преглед | нема |

#### Bindings

Од `reservation.events` кон главните опашки (точно овие седум; нема wildcard освен `#` за `notification`):

| Опашка | Routing key | Забелешка |
|---|---|---|
| `reservation.events` | `payment.succeeded` | |
| `reservation.events` | `payment.failed` | |
| `payment.events` | `reservation.held` | |
| `payment.events` | `reservation.expired` | |
| `payment.events` | `reservation.cancelled` | |
| `payment.events` | `payment.refund_requested` | |
| `notification.events` | `#` | слуша сè, обработува избрани |
| `catalog.events` | нема | резервирана за подоцнежен read model |

Службени binding-и има уште осум: `reservation.events.retry` → `<svc>.events.retry` (key `<svc>.retry`) и
`reservation.events.dlx` → `<svc>.events.dlq` (key `<svc>.dead`), по еден за секој сервис.

`reservation` е врзана на точно `payment.succeeded` и `payment.failed`, **не** на `payment.*`. Причина: wildcard-от би
му ги доставувал и `payment.refund_requested` (го објавува самата `reservation`) и `payment.refunded` (за
`notification`), кои не му значат ништо. Дополнително, секој потрошувач потврдува (`ack`) и игнорира секој тип на
настан за кој нема handler, познат или непознат, па ново објавен тип не ја блокира опашката.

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
  ex -->|"payment.succeeded<br/>payment.failed"| qr
  ex -->|"reservation.held, expired, cancelled<br/>payment.refund_requested"| qp
  ex -->|"#"| qn
  qr --> cr["reservation (потрошувач)"]
  qp --> cp["payment (потрошувач)"]
  qn --> cn["notification (потрошувач)"]
  qc --> cc["catalog (потрошувач, за подоцна)"]
```

#### Retry и dead-letter

Неуспешна порака не се враќа веднаш (би настанала бесконечна јамка), туку потрошувачот ја објавува како копија во
чекална опашка со TTL по порака; кога TTL ќе истече, пораката преку default exchange се враќа **само во опашката на
сервисот што згрешил** (не кај сите претплатници).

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
  h -->|"грешка, x-attempt помал од 3:<br/>копија со x-attempt + 1, ack на оригиналот"| rex --> rq
  rq -->|"истече TTL: default exchange, key svc.events"| q
  h -->|"4-та неуспешна достава (x-attempt = 3)<br/>или невалиден envelope:<br/>nack requeue=false"| dlx --> dlq
```

Бројот на обиди е: **прва достава плус најмногу 3 повторни обиди, вкупно 4 доставувања**. `x-attempt` брои колку
повторни обиди веќе се направени (ако го нема, 0).

| Доставување | Ако handler-от падне | Чекање пред следното |
|---|---|---|
| 1 (прва достава, `x-attempt` 0) | retry 1 | 1 s |
| 2 (`x-attempt` 1) | retry 2 | 5 s |
| 3 (`x-attempt` 2) | retry 3 | 25 s |
| 4 (`x-attempt` 3) | `nack(requeue=false)` → `<svc>.events.dlq` | нема |

Најлош случај пред DLQ е околу 31 s чекање. Ако самото објавување на retry копијата падне, оригиналот се враќа во
опашката (`requeue`), за да не се загуби.

#### Што прави потрошувачот со секоја порака

1. **Невалиден envelope или payload** (не поминува `@rd/contracts`) → `nack(requeue=false)` → DLQ, без retry.
2. **Тип без handler** (познат или непознат) → `ack`, игнорирање.
3. **Една трансакција:** `INSERT INTO processed_message ... ON CONFLICT DO NOTHING`; 0 редови = дупликат → `ack` без
   ефект; инаку се извршува handler-от во истата трансакција (`TenantTx` со `tenantId` од envelope-от, а за
   `tenantId = ""` обична трансакција).
4. **Грешка во handler-от** → retry/DLQ според табелата погоре.
5. **`ack`** дури по успешен commit.

#### Својства за сигурност

| Својство | Вредност |
|---|---|
| Exchanges и queues | `durable` |
| Пораки | `persistent`, `messageId = event.id` |
| Објавување | confirm channel; `published_at` се означува дури по потврда од брокерот |
| Потврда кај потрошувач | **ручно** `ack` дури по успешен commit на обработката |
| Prefetch | 10 |
| Повторно поврзување | автоматско (`amqp-connection-manager`) |

### 6.3 Каталог на настани

Девет настани. Сите се објавуваат **само преку outbox**, сите се консумираат **само преку идемпотентен
потрошувач**. Извор на вистината е `packages/contracts/src/index.ts` (zod шеми); пример за секој настан се парсира во
тестот `contracts.spec.ts`, па овој документ не може тивко да се разидува од шемите (истите примери се во
`docs/architecture/event-catalog.md`).

| Routing key | Го објавува | Го консумираат | Значење |
|---|---|---|---|
| `account.onboarded` | `auth` | `notification` | Сметка избра улога (редот во `catalog` е веќе создаден синхроно) |
| `reservation.held` | `reservation` | `payment`, `notification` | `PAY_UPFRONT` резервација е `PENDING`; плати пред `expiresAt` |
| `reservation.confirmed` | `reservation` | `notification` | Резервацијата е `CONFIRMED` (кој било режим на плаќање) |
| `reservation.expired` | `reservation` | `payment`, `notification` | Задржувањето истече; `payment` го откажува отворениот checkout |
| `reservation.cancelled` | `reservation` | `payment`, `notification` | Откажана (клиент, давател, админ) или откажана од систем по `payment.failed`; ако била платена, `payment` враќа пари (7.7) |
| `payment.succeeded` | `payment` | `reservation`, `notification` | Парите се наплатени |
| `payment.failed` | `payment` | `reservation` | Checkout не успеа; резервација → `CANCELLED`, термин слободен |
| `payment.refund_requested` | `reservation` | `payment` | Плаќање стигна откако резервацијата истече или се откажа; врати пари |
| `payment.refunded` | `payment` | `notification` | Враќањето е запишано во ledger |

#### Полиња на payload (верзија 1)

Типови: `id` = непразен `string`; `money` = децимален `string` со точно 2 децимали (`"1500.00"`, шаблон
`^\d+\.\d{2}$`); `currency` = `EUR` | `MKD`; `instant` = ISO-8601 датум и време со офсет; `paymentMode` = `FREE` |
`PAY_ON_SITE` | `PAY_UPFRONT`.

| Настан | Поле | Тип |
|---|---|---|
| `account.onboarded` | `userId` | id |
| | `role` | `PROVIDER` \| `CONSUMER` |
| | `name`, `email` | string |
| `reservation.held` | `reservationId`, `providerId`, `consumerId` | id |
| | `amount` | money |
| | `currency` | currency |
| | `feeId` | id |
| | `feeAmount` | money (snapshot на провизијата, подразбирано `"0.00"`) |
| | `startAt`, `expiresAt` | instant |
| `reservation.confirmed` | `reservationId`, `providerId`, `consumerId` | id |
| | `startAt`, `endAt` | instant |
| | `paymentMode` | paymentMode |
| `reservation.expired` | `reservationId`, `providerId` | id |
| `reservation.cancelled` | `reservationId`, `providerId`, `consumerId` | id |
| | `cancelledBy` | `CONSUMER` \| `PROVIDER` \| `ADMIN` \| `SYSTEM` |
| | `paymentMode` | paymentMode |
| `payment.succeeded` | `paymentId`, `reservationId` | id |
| | `amount` | money |
| | `currency` | currency |
| `payment.failed` | `paymentId`, `reservationId` | id |
| | `reason` | string (на пр. `DECLINED`) |
| `payment.refund_requested` | `reservationId`, `paymentId` | id |
| | `reason` | `LATE_PAYMENT` |
| `payment.refunded` | `paymentId`, `reservationId` | id |
| | `amount` | money |
| | `currency` | currency |
| | `reason` | `LATE_PAYMENT` \| `CANCELLED` |

### 6.4 Формат и серијализација

#### Envelope (ист за сите настани)

| Поле | Тип | Намена |
|---|---|---|
| `id` | uuid | уникатен id на пораката; AMQP `messageId`; клуч за идемпотентност (`processed_message`) |
| `type` | string | еден од девет routing key; го одредува обликот на `payload` |
| `version` | цел број >= 1 | верзија на шемата на `payload` (досега само `1`) |
| `occurredAt` | ISO-8601 со офсет | кога промената на состојбата се случила |
| `correlationId` | uuid | ја врзува целата saga/барање; доаѓа од `x-correlation-id` на оригиналното HTTP барање |
| `tenantId` | string | `providerId` за tenant настани; **празен string `""` за настани без tenant** (`account.onboarded`) |
| `payload` | објект | според `type` (6.3) |

**Правило за `tenantId`.** Потрошувачот го извршува handler-от во `TenantTx` со `tenantId` (за RLS). Корисникот што
завршува onboarding нема давател, па `account.onboarded` носи `tenantId = ""`, а потрошувачот за празен `tenantId`
користи обична трансакција. Шемата го наметнува ова во двете насоки: `account.onboarded` мора да има `""`, а сите
останати мора да имаат непразен `providerId`.

#### Валидација при објавување и консумирање

`@rd/contracts` нуди четири функции: `makeEvent` (гради и веднаш валидира настан: пополнува `id`, `occurredAt`,
`version`), `parseEnvelope` (само envelope-от, за потрошувачот да рутира по `type` и да ги игнорира типовите без
handler), `parseEvent` (цел настан) и `isEventType`. Грешките се `InvalidEventError` со причина `INVALID_ENVELOPE`,
`UNKNOWN_TYPE`, `UNSUPPORTED_VERSION` или `INVALID_PAYLOAD`. Невалиден настан никогаш не се објавува, а невалиден
примен настан оди директно во DLQ (6.2).

#### Пример за секој настан (цел envelope)

`account.onboarded`:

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

`reservation.held`:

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

`reservation.confirmed`:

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

`reservation.expired`:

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

`reservation.cancelled`:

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

`payment.succeeded`:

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

`payment.failed`:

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

`payment.refund_requested`:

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

`payment.refunded`:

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
  поддржува стара и нова; денес `parseEvent` одбива сè освен `1` со `UNSUPPORTED_VERSION`). Додавање опционално поле
  не бара нова верзија.
- gRPC: правило **само додавање**: нови полиња со нови броеви, нови RPC и пораки; никогаш преименување,
  преброување или бришење.
- Контрактите се замрзнуваат по D2; промената оди како барање кон заедничките пакети.

#### Мерење: JSON наспроти Protobuf (D8)

**Што се мери.** Иста порака се кодира и декодира како JSON (`JSON.stringify` / `JSON.parse`) и како Protobuf
(100.000 повторувања, 5 рунди, се зема медијаната на рундите; загревање пред мерењето). Две пораки:

1. `reservation.held`: цел envelope + payload, направен со `makeEvent` од `@rd/contracts`.
2. `BookingContext`: вистинската порака од `catalog.proto` (давател, 2 услуги, 7 интервали на распоред, 3 исклучоци,
   провизија), онаа што `reservation` ја добива од `catalog` при секој слот и секоја резервација.

Protobuf кодирањето е истиот код што го извршува вистински gRPC повик: `@grpc/proto-loader` ги гради функциите за
серијализација што ги користи `grpc-js` (ts-proto овде генерира само типови, `outputEncodeMethods=false`, 6.1). Затоа
мерењето е репрезентативно за системот. Бидејќи `reservation.held` во системот не е Protobuf порака (настаните се
JSON), датотеката [`scripts/bench/bench.proto`](../../scripts/bench/bench.proto) го пресликува envelope-от и payload-от
поле по поле; инстантите се `google.protobuf.Timestamp`, а износите и id-а се `string`, како во останатите `.proto`.

**Повторливост:** `pnpm bench` ([`scripts/bench/serialization.ts`](../../scripts/bench/serialization.ts)); опции
`--iterations N --rounds N --json`. Резултати на Node v24.14.1, WSL2:

| Порака | Формат | Бајти | gzip бајти | Кодирање (µs/оп) | Декодирање (µs/оп) |
|---|---|---:|---:|---:|---:|
| reservation.held (envelope + payload) | JSON | 575 | 250 | 0.86 | 0.86 |
| reservation.held (envelope + payload) | Protobuf | 337 | 159 | 1.97 | 1.02 |
| BookingContext (2 services, 7 intervals, 3 exceptions) | JSON | 1206 | 457 | 2.30 | 3.05 |
| BookingContext (2 services, 7 intervals, 3 exceptions) | Protobuf | 460 | 255 | 5.07 | 3.42 |

**Толкување.**

- **Големина.** Protobuf е 41% помал за `reservation.held` (575 → 337 B) и
  62% помал за `BookingContext` (1206 → 460 B), затоа што нема имиња на полиња
  (само броеви), а `Timestamp` и броевите се бинарни. По gzip разликата се стеснува (250 → 159 B и
  457 → 255 B), бидејќи gzip ги отстранува повторените имиња на JSON полињата. UUID-ите се `string`
  во двата формата; како 16-бајтни `bytes` Protobuf би бил уште помал.
- **Брзина.** Во Node, JSON е **побрз**: кодирањето е 2.3x побавно со Protobuf за
  `reservation.held` и 2.2x за `BookingContext`; декодирањето е
  1.2x и 1.1x побавно. Причина: `JSON.stringify` и `JSON.parse`
  се вградени, оптимизирани во V8, додека `@grpc/proto-loader` (protobufjs) работи преку рефлексија и претворање на
  објекти (`fromObject`/`toObject`, опциите `longs`, `enums`, `defaults`). Декодираниот Protobuf дава `Timestamp`
  објекти ({seconds, nanos}), кои уште треба да се претворат во `Date` (`fromTimestamp`); тоа не е вклучено, па
  разликата во пракса е малку поголема.
- **Што значи тоа за системот.** Апсолутните времиња се микросекунди, околу три реда на големина под латенцијата на
  барање (6.5), па CPU цената на серијализацијата не е тесно грло. Затоа изборот не се прави по брзина:
  - **gRPC + Protobuf за синхроните повици** поради строгиот контракт во `.proto` (генерирани типови, „само
    додавање“ како правило за еволуција, 6.1), HTTP/2 и рокови по повик, а помалата порака е бонус.
  - **JSON за настаните** поради читливост (порака во RabbitMQ UI или DLQ се чита без алатка), валидација со zod
    (`@rd/contracts`), едноставно дебагирање по `correlationId` и разлика од само 238 B на порака, што е занемарливо
    при овој обем. Ако обемот порасне стотици пати, Protobuf (или Avro) за настаните е природен следен чекор.
- **Ограничувања на мерењето.** Една машина (WSL2), еден тек, топла JIT состојба, без мрежа и без компресија на
  транспортот; примерокот е мал и реален, но не е репрезентативен за сите големини на пораки.

### 6.5 Мерење на латенција низ gateway

**Метод.** [`scripts/bench/latency.ts`](../../scripts/bench/latency.ts) (`pnpm bench:latency`, околу 12 минути; без нови
пакети) создава нов Provider (услуга `FREE`, 15 минути, отворено секој ден 09:00 до 17:00, па 32 слотови на ден) и нов
Consumer, па преку `gateway` на `http://localhost:3000` (100 барања за слотови и 100 резервации). Стекот е
вообичаен (`pnpm stack:up`, две реплики на `reservation`, rate limit вклучен).

**Зошто е бавно: rate limit.** `gateway` дозволува 60 барања за слотови во минута по IP и 10 резервации во минута по
сметка (4.1). Одговор `429` би ја искривил латенцијата, па скриптата не го исклучува лимитот, туку се самоограничува:
едно барање за слотови на 1,1 s и една резервација на 6,2 s. Така мерениот стек е ист како во демо. Резервациите се
`201` без исклучок; скриптата паѓа ако добие друг статус.

**Удел на повикот до `catalog`.** `reservation` не логира траење на повикот, па уделот не е земен од логови. Наместо
тоа, истиот повик што го прават слотовите и резервацијата (`GetBookingContext`) се мери директно на објавената порта
`localhost:50052` на `catalog` (100 повици по загревање). Тоа е горна граница: патот од домаќинот поминува и низ Docker
портот.

Резултати (мерено на 2026-11-09, WSL2, една машина):

| Барање | n | min ms | p50 ms | p95 ms | max ms | просек ms |
|---|---:|---:|---:|---:|---:|---:|
| `GET /api/providers/:slug/slots` (1 ден, 32 слотови) | 100 | 9.2 | 12.4 | 15.4 | 21.7 | 12.6 |
| `POST /api/providers/:slug/reservations` (FREE, авто-потврда) | 100 | 17.2 | 22.7 | 28.9 | 41.4 | 23.1 |
| `CatalogService.GetBookingContext` (директен gRPC) | 100 | 3.1 | 3.9 | 5.1 | 10.2 | 4.0 |

Удел на повикот до `catalog` во медијаната: **31%** од барањето за слотови и **17%** од резервацијата.

**Толкување.**

- Слотовите се еден gRPC повик до `reservation`, кој прво прашува `catalog` (`GetBookingContext`), па пресметува
  слотови од распоред и постоечки резервации. Резервацијата има исто прашање до `catalog`, па една трансакција
  (идемпотентен клуч, заклучување по давател, `INSERT` со exclusion constraint, ред во outbox).
- Целата синхрона патека (`web`/клиент → `gateway` → `reservation` → `catalog` → база) е во редот на 12 до
  23 ms по медијана; p95 е 15 ms за слотови и 29 ms за резервација. Плаќањето и известувањата
  се асинхрони и не се во ова време.
- Цената на синхроната зависност `reservation → catalog` е мерлива, но мала: околу 3.9 ms од 12.4 ms
  (слотови). Во апсолутна смисла тоа е мало, но релативно е значаен дел од слотовите. Read model (15.2) би го отстранил
  и тој повик и, поважно, зависноста од достапноста на `catalog` (13); не е имплементиран, затоа што латенцијата не е
  проблем, а гради ново ниво на евентуална конзистентност.
- Асинхроната верига до `CONFIRMED` (outbox → брокер → `payment` → webhook → `reservation`) не е дел од оваа табела; таа
  се мери во секундите на `happy-path.sh` (~3 s вкупно, во кои влегува и ручното „плаќање“ преку MockPay).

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
  participant MP as MockPay (надворешен)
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
  Note over PY: payment PENDING + ledger PENDING<br/>(platform_fee = feeAmount), без checkout
  PY->>MP: CheckoutWorker: POST /v1/checkout/sessions (Idempotency-Key = payment.id)
  MP-->>PY: session id + url
  Note over PY: checkout_url се запишува
  C->>GW: GET /api/reservations/:id/payment
  GW->>RS: GetReservation(id)
  RS-->>GW: Reservation (provider_id, проверена сопственост)
  GW->>PY: GetPaymentForReservation (x-tenant-id = provider_id)
  PY-->>GW: Payment (checkout_url)
  GW-->>C: 200 checkout_url
  C->>MP: отвора checkout, картичка 4242…, Pay
  MP->>PY: POST /webhooks/mockpay (MockPay-Signature)
  Note over PY: Една трансакција: payment SUCCEEDED,<br/>ledger SUCCEEDED, outbox payment.succeeded
  PY-->>MP: 200
  PY-)MQ: payment.succeeded
  MQ-)RS: payment.succeeded
  Note over RS: PENDING → CONFIRMED + outbox reservation.confirmed
  RS-)MQ: reservation.confirmed
```

Белешки:
1. Клиентот го добива одговорот по **локалната** трансакција; не чека на плаќање (евентуална конзистентност).
2. Рутата за плаќање има два повика: `GetReservation` ја проверува сопственоста и го дава `provider_id` за RLS на
   `payment` (4.1).
3. Ако настанот `reservation.held` уште не е обработен, плаќање сè уште нема: `payment` враќа `NOT_FOUND`, а
   `gateway` `404 PAYMENT_NOT_READY`. Дури и откако редот постои, `checkoutUrl` е празен додека `CheckoutWorker` не ја
   создаде сесијата кај MockPay (~1 s); UI покажува „подготовка на плаќање“ и повторно прашува.
4. Додека е `PENDING`, UI го опрашува статусот на ~2 s.
5. Провизијата е snapshot: `feeAmount` патува во `reservation.held`, па `payment` го запишува во
   `ledger.platform_fee` (`service_cost = amount - platform_fee`; провизијата е по подразбирање `0.00`).

#### Плаќање со повторени webhooks

Провајдерот е надворешен систем, па доставата на резултатот е асинхрона и може да задоцни, да се повтори или да
стигне во погрешен редослед. MockPay го зачувува webhook-от во своја опашка и го праќа повторно додека не добие 2xx.
`payment` е идемпотентен (`webhook_event`), па дупликатот е без ефект, а застарен `checkout.failed` по успехот се
одбива со `ignored`. Скрипти: [`webhook-retry.sh`](../../scripts/demo/webhook-retry.sh) и
[`webhook-duplicate.sh`](../../scripts/demo/webhook-duplicate.sh).

```mermaid
%% name: saga-webhook-retry
sequenceDiagram
  autonumber
  actor C as Клиент
  participant MP as MockPay (надворешен)
  participant PY as payment
  participant MQ as RabbitMQ
  participant RS as reservation
  C->>MP: картичка 4242…, Pay
  MP-->>C: 303 кон successUrl
  Note over MP: checkout.succeeded (id evt_1) оди во опашка за доставување
  MP->>PY: POST /webhooks/mockpay
  Note over PY: payment е недостапен
  PY--xMP: грешка на врска / не-2xx
  Note over MP: обид 1 неуспешен, чека 2 s
  MP->>PY: повторен обид (ист evt_1, нов потпис)
  PY--xMP: не-2xx
  Note over MP: обид 2 неуспешен, чека 5 s (потоа 10, 30, 60 s… до 15 min)
  Note over PY: payment повторно работи
  MP->>PY: повторен обид (ист evt_1)
  Note over PY: една трансакција: webhook_event(evt_1),<br/>payment SUCCEEDED, ledger SUCCEEDED, outbox payment.succeeded
  PY-->>MP: 200 (по commit)
  PY-)MQ: payment.succeeded
  MQ-)RS: payment.succeeded
  Note over RS: PENDING → CONFIRMED
  MP->>PY: дупликат на evt_1 (контрола „испрати двапати“)
  Note over PY: webhook_event веќе постои → 200 duplicate, без ефект
  MP->>PY: застарен checkout.failed (createdAt порано), испратен по успехот
  Note over PY: payment е SUCCEEDED → 200 ignored, без ефект
```

Контролата „надвор од редослед“ на MockPay го става застарениот `checkout.failed` во опашка дури откако
`checkout.succeeded` е доставен (2xx), па секогаш стигнува втор; без тоа два истовремени повици би можеле да стигнат
обратно и `payment` вистински би го откажал плаќањето.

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

Терминот е слободен веднаш: exclusion constraint важи само за `PENDING` и `CONFIRMED`. Настанот `reservation.expired`
се објавува и за `PENDING` задржување што никогаш не требало плаќање (на пр. `FREE` со `auto_confirm = false`); тогаш
`payment` нема ред и само запишува `reservation_closure` (безопасно, 8.5).

### 7.6 Задоцнето плаќање: враќање на пари

Клиентот плаќа во последен момент, а успешното плаќање стигнува откако задржувањето истекло. Постојат **два пата**,
зависно од тоа кој настан `payment` го обработува прв. И двата завршуваат со `payment.refunded` (`LATE_PAYMENT`):
парите никогаш не остануваат кај платформата.

**Пат 1: `reservation.expired` е обработен први** (вообичаен после нормално истекување). `payment` е веќе
`CANCELLED`, па задоцнетиот потпишан webhook не може да го води редот во `SUCCEEDED` (преминот
`CANCELLED → SUCCEEDED` не е дозволен). Наместо тоа `payment` ја запишува вистината во ledger: ред `SUCCEEDED` и
веднаш ред `REFUNDED`, и објавува `payment.refunded`. Настанот `payment.succeeded` **не** се објавува, па
`reservation` воопшто не учествува.

```mermaid
%% name: saga-late-payment-closed
sequenceDiagram
  autonumber
  participant RS as reservation
  participant MQ as RabbitMQ
  participant PY as payment
  participant MP as MockPay
  RS-)MQ: reservation.expired
  MQ-)PY: reservation.expired
  Note over PY: payment PENDING → CANCELLED (checkout затворен)
  MP->>PY: POST /webhooks/mockpay (checkout.succeeded, потпис)
  Note over PY: една трансакција: ledger SUCCEEDED + ledger REFUNDED,<br/>provider_refund PENDING, статусот на payment останува CANCELLED,<br/>outbox payment.refunded (LATE_PAYMENT)
  PY-)MQ: payment.refunded
  PY->>MP: RefundWorker: POST /v1/refunds (Idempotency-Key = provider_refund.id)
  Note over PY: provider_refund SUBMITTED
  MP->>PY: webhook refund.succeeded (~1 s)
  Note over PY: provider_refund SUCCEEDED
```

**Пат 2: webhook-от е обработен прв.** `payment` станува `SUCCEEDED` и објавува `payment.succeeded`; `reservation` е
веќе `EXPIRED`, не менува статус и бара враќање со `payment.refund_requested`.

```mermaid
%% name: saga-late-payment
sequenceDiagram
  autonumber
  participant MP as MockPay
  participant PY as payment
  participant MQ as RabbitMQ
  participant RS as reservation
  Note over RS: резервација EXPIRED
  MP->>PY: POST /webhooks/mockpay (checkout.succeeded, потпис)
  Note over PY: payment PENDING → SUCCEEDED, ledger SUCCEEDED,<br/>outbox payment.succeeded
  PY-)MQ: payment.succeeded
  MQ-)RS: payment.succeeded
  Note over RS: статусот е EXPIRED, нема промена,<br/>outbox payment.refund_requested (LATE_PAYMENT)
  RS-)MQ: payment.refund_requested
  MQ-)PY: payment.refund_requested
  Note over PY: SUCCEEDED → REFUNDED, ledger REFUNDED,<br/>provider_refund PENDING, outbox payment.refunded (LATE_PAYMENT)
  PY-)MQ: payment.refunded
  PY->>MP: RefundWorker: POST /v1/refunds, потоа webhook refund.succeeded
  Note over PY: provider_refund SUBMITTED → SUCCEEDED
```

| | Пат 1 | Пат 2 |
|---|---|---|
| Услов | `reservation.expired` стигнал во `payment` пред webhook-от | webhook-от обработен пред `reservation.expired` |
| `payment.succeeded` | не се објавува | се објавува |
| `payment.refund_requested` | не се објавува | се објавува (од `reservation`) |
| Ledger (по `PENDING` од `reservation.held`) | `SUCCEEDED`, `REFUNDED` | `SUCCEEDED`, `REFUNDED` |
| Крајен статус на `payment` | `CANCELLED` (ledger ја кажува вистината) | `REFUNDED` |
| Крајен настан | `payment.refunded` (`LATE_PAYMENT`) | `payment.refunded` (`LATE_PAYMENT`) |

Ако при Пат 2 `reservation.expired` стигне во `payment` откако платбата веќе е `SUCCEEDED`, `payment` не прави
ништо: враќањето го иницира `reservation` со `payment.refund_requested`.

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

Враќањето е целосно (нема делумни враќања, и кога откажува давателот). Реализација: `reservation.cancelled` за
`SUCCEEDED` плаќање → `REFUNDED` + ledger `REFUNDED` + `payment.refunded {reason: CANCELLED}` во иста трансакција;
повторено откажување е без ефект. Во истата трансакција се вметнува `provider_refund`, а `RefundWorker` ги враќа парите кај провајдерот. Тестови во [`payment.e2e-spec.ts`](../../apps/payment/test/payment.e2e-spec.ts):
`cancel of a paid booking (consumer or provider) refunds it in full` и `cancel of a paid booking delivered twice
refunds once`.

**Трите патеки на враќање на пари (преглед):**

| # | Кога | Резултат | Тест / скрипта |
|---|---|---|---|
| 1 | webhook „платено“ по `reservation.expired` (плаќањето е веќе `CANCELLED`), 7.6 Пат 1 | ledger `SUCCEEDED` + `REFUNDED`, `payment.refunded {LATE_PAYMENT}`, `payment` останува `CANCELLED` | `late payment race 1`; [`scripts/demo/late-payment.sh`](../../scripts/demo/late-payment.sh) |
| 2 | `payment.succeeded` стигнува до `reservation` која е веќе `EXPIRED`/`CANCELLED` → `payment.refund_requested`, 7.6 Пат 2 | `SUCCEEDED → REFUNDED`, ledger `REFUNDED`, `payment.refunded` | `late payment race 2`; `after the hold expired: no state change, payment.refund_requested` во [`saga.e2e-spec.ts`](../../apps/reservation/test/saga.e2e-spec.ts) |
| 3 | откажување на платена резервација (клиент или давател) | `SUCCEEDED → REFUNDED`, `payment.refunded {CANCELLED}` | двата теста погоре во `payment.e2e-spec.ts` |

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
  [*] --> CANCELLED: reservation.held кога reservation_closure веќе постои
  PENDING --> SUCCEEDED: webhook succeeded
  PENDING --> FAILED: webhook failed
  PENDING --> CANCELLED: reservation.expired или reservation.cancelled
  SUCCEEDED --> REFUNDED: payment.refund_requested или откажување
  FAILED --> [*]
  CANCELLED --> [*]
  REFUNDED --> [*]
```

### 7.11 Преглед на сценарија и демонстрации

Секоја скрипта во [`scripts/demo/`](../../scripts/demo/README.md) работи против живиот стек (`pnpm stack:up`) и завршува
со `PASS <име>` или `FAIL <име>`. Резултатите подолу се од вистинско извршување на стек со две реплики на `reservation`.

| Сценарио | Очекуван исход | Механизам | Скрипта / тест | Резултат |
|---|---|---|---|---|
| Среќна патека | `CONFIRMED`, ledger `SUCCEEDED`, три настани со ист `correlationId`, три известувања | saga, outbox | [`happy-path.sh`](../../scripts/demo/happy-path.sh), [`smoke.sh`](../../scripts/smoke.sh) | PASS, ~3 s |
| Плаќањето пропадна | `CANCELLED`, термин слободен | `payment.failed` | `paid-booking.spec.ts` (Decline), `PENDING -> CANCELLED by SYSTEM` во `saga.e2e-spec.ts` | Playwright зелен |
| Не се плати | `EXPIRED`, `payment` `CANCELLED`, слотот пак слободен | sweeper, `reservation.expired` | [`expire.sh`](../../scripts/demo/expire.sh) | PASS, ~1,5 min |
| Задоцнето плаќање (двата пата, 7.6) | пари вратени, `payment.refunded` (`LATE_PAYMENT`), `provider_refund` `SUCCEEDED` | `payment.refund_requested` или ledger `SUCCEEDED` + `REFUNDED` | [`late-payment.sh`](../../scripts/demo/late-payment.sh) | PASS, ~2 min |
| Откажување на платена | `REFUNDED` | `reservation.cancelled` | `payment.e2e-spec.ts` (7.7) | зелен |
| Webhook доцни (payment е паднат) | MockPay повторува со backoff; по старт на `payment` резервацијата станува `CONFIRMED` | асинхрона доставa со повторни обиди | [`webhook-retry.sh`](../../scripts/demo/webhook-retry.sh) | PASS |
| Дупликат и неподреден webhook | еден ред во `payment`, еден ledger ред; логот: `duplicate`, `ignored` | `webhook_event`, превод `ignored` | [`webhook-duplicate.sh`](../../scripts/demo/webhook-duplicate.sh) | PASS |
| Дупликат порака | еден ефект | `processed_message` | [`duplicate-message.sh`](../../scripts/demo/duplicate-message.sh) | PASS, 4 бројачи исти пред и по |
| Настан стигнува пред својот претходник | `payment` `CANCELLED` без checkout | `reservation_closure` (8.5) | `payment.e2e-spec.ts` | зелен |
| `payment` е паднат | продолжува по рестарт; `reservation.held` чека во `payment.events` | durable queue | [`payment-down.sh`](../../scripts/demo/payment-down.sh) | PASS: `payment.events: 0 -> 1`, потоа 0, `CONFIRMED` |
| `catalog` е паднат | слотови и резервирање `503` веднаш, `/api/health/ready` `503`, читање на резервации `200` | deadline, `UPSTREAM_UNAVAILABLE` | [`catalog-down.sh`](../../scripts/demo/catalog-down.sh) | PASS, 503 за 0,0 s |
| 10 истовремени за ист термин | 1 x `201`, 9 x `409` | advisory lock + exclusion constraint | [`race.sh`](../../scripts/demo/race.sh) | PASS: `1x201, 9x409` преку обете реплики |
| Отровна порака | `<svc>.events.dlq` по една достава, без повторни обиди | невалиден envelope → DLX | [`poison.sh`](../../scripts/demo/poison.sh), `scripts/dlq.sh` | PASS: DLQ `0 -> 1` |
| Отровен handler | 4 доставувања (1 s, 5 s, 25 s), па DLQ | retry + DLX | [`dlq.int-spec.ts`](../../packages/service-kit/test/dlq.int-spec.ts) | зелен |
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
3. инаку го извршува handler-от (во истата трансакција, преку `TenantTx` со `tenantId` од envelope-от; за
   `tenantId = ""` обична трансакција), прави commit, па `ack`.

Ако handler-от падне, целата трансакција (вклучувајќи го записот во `processed_message`) се враќа назад, па
повторниот обид не се смета за дупликат.

### 8.3 Retry и DLQ

Грешка во handler-от: потрошувачот ја објавува пораката во retry опашка со растечка пауза (1, 5, 25 s) и
`x-attempt` зголемен за еден, па го потврдува (`ack`) оригиналот. Вкупно има **4 доставувања** (прва достава плус 3
повторни обиди); при четвртата неуспешна достава се прави `nack(requeue=false)` и пораката завршува во
`<svc>.events.dlq`. Невалиден envelope или payload оди директно во DLQ без повторни обиди. Во логот останува
`correlationId`. Скриптата [`scripts/dlq.sh`](../../scripts/dlq.sh) овозможува преглед (`list`), повторно пуштање (`replay`) и
бришење (`purge`) на мртвите пораки преку management API (8.6). Точни временски вредности и табела: 6.2.

### 8.4 Гаранции

| Ризик | Решение |
|---|---|
| Запис успее, објавување падне (или обратно) | outbox |
| Иста порака двапати (relay падне, брокер повторно достави) | `processed_message` |
| Порака што секогаш фрла грешка | retry, па DLQ |
| Рестарт на брокер | durable + persistent + ручно `ack` |
| Сервис падне по commit, пред `ack` | пораката се доставува пак; дупликатот се игнорира |

### 8.5 Редослед на пораки

Брокерот не гарантира редослед меѓу различни опашки, ниту по retry (порака што се враќа по пауза поминува зад
подоцнежните). Затоа секој handler мора да е точен за кој било редослед на настаните на една резервација:

| Ситуација | Однесување |
|---|---|
| `payment.succeeded` по `reservation.expired` или `reservation.cancelled` | `reservation` не менува статус, објавува `payment.refund_requested` |
| `payment.succeeded` кога веќе е `CONFIRMED` | без ефект (no-op) |
| `payment.failed` кога не е `PENDING` | без ефект |
| `reservation.expired` или `reservation.cancelled` стигне во `payment` пред `reservation.held` (редот во `payment` не постои) | `payment` запишува ред во `reservation_closure` |
| `reservation.held` кога постои `reservation_closure` за таа резервација | `payment` се создава директно како `CANCELLED`, без checkout |
| `reservation.held` двапати | без ефект (`reservation_id` е unique, плус `processed_message`) |
| `reservation.expired` за задржување што никогаш не требало плаќање | само ред во `reservation_closure` (безопасно) |
| `reservation.expired` кога `payment` е веќе `SUCCEEDED` | `payment` не прави ништо; `reservation` ќе испрати `payment.refund_requested` |
| `reservation.cancelled` за неплатена `PENDING` | `payment` `PENDING → CANCELLED` |
| задоцнет webhook врз `CANCELLED` `payment` | ledger `SUCCEEDED` + `REFUNDED`, `payment.refunded` (7.6, Пат 1) |

```mermaid
%% name: saga-out-of-order
sequenceDiagram
  autonumber
  participant RS as reservation
  participant MQ as RabbitMQ
  participant PY as payment
  RS-)MQ: reservation.held
  RS-)MQ: reservation.expired
  Note over MQ,PY: обработката на held падна и е во retry (пауза 1 s),<br/>expired стигнува прв
  MQ-)PY: reservation.expired
  Note over PY: нема payment ред → INSERT reservation_closure (EXPIRED)
  MQ-)PY: reservation.held (по retry)
  Note over PY: closure постои → payment се создава како CANCELLED,<br/>без checkout
  Note over PY: GetPaymentForReservation враќа CANCELLED плаќање
```

Ова е изводливо затоа што секоја промена на статус е атомарен `UPDATE ... WHERE status = <очекуван>`, а тригерите во
базата остануваат последна линија на одбрана (премин што не е во дијаграмот на состојби, 7.10, се одбива).

### 8.6 Оперативност: DLQ алатки и набљудување

**Работа со мртви пораки** ([`scripts/dlq.sh`](../../scripts/dlq.sh), опис и пример во
[`infra/rabbitmq/README.md`](../../infra/rabbitmq/README.md)):

| Команда | Што прави |
|---|---|
| `scripts/dlq.sh list <svc>` | ги прикажува пораките од `<svc>.events.dlq`: id, тип, `correlationId`, број на обиди, причина (`x-death`) |
| `scripts/dlq.sh replay <svc> [--all\|<messageId>]` | ги вади од DLQ и ги објавува пак на `reservation.events` со оригиналниот routing key (од `type` на envelope-от); задржува `messageId`, `type`, време и `x-correlation-id`, а го брише `x-attempt` и `x-death`, па пораката добива нови 4 доставувања; неизбраните и неусогласените се враќаат во DLQ |
| `scripts/dlq.sh purge <svc>` | ја празни DLQ |

**Replay оди до сите врзани опашки.** Бидејќи се објавува на заедничкиот exchange, секоја опашка врзана на тој routing
key ја гледа пораката повторно (на пр. `notification` со `#`). Тоа е безбедно затоа што секој потрошувач е
идемпотентен (`processed_message`, 8.2): веќе обработена порака се игнорира, а само сервисот што згрешил ја обработува
вистински. Порака што пак паѓа завршува пак во DLQ. Тест: [`dlq.int-spec.ts`](../../packages/service-kit/test/dlq.int-spec.ts)
(вистински брокер, 4 доставувања со пауза околу 1 s / 5 s / 25 s, `stats = {retried: 3, dead: 1}`).

**Набљудување:**

- `GET /health` на `reservation` и `payment` враќа `details.outbox: {pending, oldestAgeSeconds, status: ok|lagging}`
  (статус кодот не се менува), на пр. `{"pending":0,"oldestAgeSeconds":0,"status":"ok"}`; релејот пишува
  предупредување `outbox lag above 30 s` ([`outbox.ts`](../../packages/service-kit/src/outbox.ts), `outboxLag`).
- Секој потрошувач брои `handled / duplicate / ignored / retried / dead` и еднаш во минута ги логира (`consumer stats`,
  само ако нешто не е нула).
- `correlationId` е во секој лог ред, настан и gRPC повик; `docker compose -p rd logs | grep <correlationId>` ја
  следи цела saga ([`happy-path.sh`](../../scripts/demo/happy-path.sh) го прикажува тоа). Само `notification`
  логира ред за секој настан на ниво `info`; за останатите сервиси патеката се гледа од `outbox` табелите.

---

## 9. Конкурентност и конзистентност

### 9.1 Спречување на двојна резервација

1. Слотовите се **пресметуваат** (не се чуваат) од распоред, исклучоци и постоечки `PENDING`/`CONFIRMED` прозорци.
2. Пресметката е само предлог. Вистинската заштита е exclusion constraint при `INSERT`: од двајца истовремени
   барања точно едно успева, другото добива `409`.
3. Прозорецот ја вклучува и паузата (`buffer`), па constraint-от ја гарантира и неа.
4. Пред вметнувањето се зема `pg_advisory_xact_lock` по давател (4.4), за истовремените барања да се редат наместо да
   се заглавуваат; constraint-от остана вистинската гаранција. Доказ: [`concurrency.e2e-spec.ts`](../../apps/reservation/test/concurrency.e2e-spec.ts)
   и [`race.sh`](../../scripts/demo/race.sh) (10 паралелни барања, една победа).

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
цената и траењето од моментот на резервација. Засилување (**не е имплементирано**, види 15.2): локален read model во
`reservation`, полнет од настани `catalog.*`, што ја отстранува синхроната зависност. Мерената цена на таа зависност е
во 6.5.

---

## 10. Безбедност

| Мерка | Опис |
|---|---|
| **Единствен влез** | само `gateway` (и `web`) се изложени кон прелистувачот; внатрешните сервиси не се дел од јавната површина. Исклучок: `mockpay` (надворешен систем, `:3060`) ја изложува checkout страницата и dashboard-от, а `payment` го прима webhook-от од него |
| **Сесии** | Better Auth (колачиња); `gateway` ја проверува секоја сесија преку `Auth.ValidateSession`; кеш 30 s само за позитивни резултати, бришење при одјава |
| **Улоги** | `PROVIDER` / `CONSUMER` / `ADMIN`, проверка во `gateway` (како `RoleGuard` во монолитот) и повторно во сервисот сопственик |
| **Граница на доверба** | внатрешните сервиси им веруваат на метаподатоците `x-actor-*` и `x-tenant-id` затоа што ги поставува само `gateway`. Тоа е свесен компромис: без mTLS/потпишани токени внатре. Мрежата на Compose не е изложена; ризикот е запишан во 15 |
| **DB улоги** | секој сервис има `<svc>_app` (`NOSUPERUSER`, `NOBYPASSRLS`) за работа и посебна `<svc>_owner` само за миграции; `<svc>_app` не може да се поврзе со туѓа база; во production се одбива поврзување како `*_owner` или `postgres` |
| **RLS** | `app.provider_id` по трансакција, `ENABLE` + `FORCE`; fail-closed. Единствени исклучоци се `SECURITY DEFINER` функции со фиксен `search_path` |
| **Webhook** | `MockPay-Signature: t=…,v1=…` (HMAC-SHA256 врз `"<t>.<rawBody>"` со `MOCKPAY_WEBHOOK_SECRET`), толеранција 300 s, споредба во константно време, дедупликација по `id` на настанот, проверка на износ и валута |
| **Повик кон провајдерот** | `Authorization: Bearer ${MOCKPAY_API_KEY}`, `Idempotency-Key` на секое создавање (сесија, враќање); MockPay нема пристап до бази и RabbitMQ |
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
инсистираат, Consul е запишан како идна работа (15.2).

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
      re["reservation (2 реплики)<br/>:3030 / 50053"]
      pa["payment :3040 / 50054"]
      no["notification :3050"]
      mp["mockpay :3060<br/>(надворешен систем)"]
      pg[("postgres:16-alpine<br/>5433:5432<br/>volume pgdata")]
      mq[("rabbitmq:4-management<br/>5672, 15672<br/>volume rabbitdata")]
      mig["svc-migrate<br/>(еднократно, prisma migrate deploy)"]
    end
  end
  user["Прелистувач"] --> web
  user --> gw
  user --> mp
  web --> gw
  gw --> au
  gw --> ca
  gw --> re
  gw --> pa
  pa --> mp
  mp --> pa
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

- **Профили.** Инфраструктурата (`postgres`, `rabbitmq`) се стартува сама (`pnpm infra:up`); сервисите (вклучително `mockpay`) се под
  профил `app` (`docker compose --profile app up`; кратка команда `pnpm stack:up`). Така програмер работи на еден сервис со `pnpm dev`, а останатото е во Compose.
- **Миграции.** Секој сервис има еднократен `<svc>-migrate` контејнер (`restart: "no"`) со `<svc>_owner` улогата;
  сервисот чека `service_completed_successfully`.
- **Редослед на стартување:** инфраструктура → миграции → `catalog` → `auth`, `reservation`, `payment` → `gateway` →
  `web`. `mockpay` нема `depends_on`, а `payment` не зависи од него при старт (повторува); `gateway` и `web` не зависат од него. Спроведено со `depends_on` + health checks (`/health`, gRPC health, `pg_isready`,
  `rabbitmq-diagnostics ping`).
- **Контејнери.** Multi-stage `Dockerfile` на `node:24-alpine`, не-root корисник, `HEALTHCHECK` на `/health`.
- **Конфигурација** исклучиво преку env променливи; `service-kit` ја валидира со zod при старт (брза грешка).
- **Мониторинг за демо:** RabbitMQ management UI на `http://localhost:15672` (корисник `rd`, лозинка `rd`).

### 11.3 Реплики на `reservation`

`reservation` се стартува во две реплики: `deploy.replicas: ${RESERVATION_REPLICAS:-2}` (една дефиниција, се скалира со
променлива). Што мора да важи за да е тоа безбедно:

```mermaid
%% name: replicas
flowchart LR
  gw["gateway<br/>gRPC клиент, round_robin"]
  dns["Compose DNS<br/>reservation → 2 адреси"]
  r1["reservation-1<br/>outbox relay + sweeper"]
  r2["reservation-2<br/>outbox relay + sweeper"]
  pg[("reservation_db<br/>SKIP LOCKED + advisory lock")]
  mq[("RabbitMQ<br/>reservation.events")]
  gw -->|"resolve"| dns
  gw -->|"повик 1, 3, 5, ..."| r1
  gw -->|"повик 2, 4, 6, ..."| r2
  r1 --> pg
  r2 --> pg
  r1 -.-> mq
  r2 -.-> mq
```

| Проблем | Решение | Доказ |
|---|---|---|
| Како клиентот го наоѓа секој примерок | DNS името `reservation` се решава во двете адреси; `createGrpcClient` вклучува gRPC `round_robin` (service config), па `gateway` ги распределува повиците ([`grpc.ts`](../../packages/service-kit/src/grpc.ts)) | тест `round_robin spreads calls over every address of the target` ([`nest.spec.ts`](../../packages/service-kit/src/nest/nest.spec.ts)); `race.sh` (барањата минуваат преку обете реплики) |
| Двојно објавување на настан | релејот зема `FOR UPDATE SKIP LOCKED` (8.1) | [`replicas.e2e-spec.ts`](../../apps/reservation/test/replicas.e2e-spec.ts): 3 релеи на една база, секој од 40 настани стигнува точно еднаш |
| Двојно истекување на задржувања | sweeper-от и дневното чистење земаат `pg_try_advisory_xact_lock` (клучеви `7301001` и `7301002`); реплика што не го добие заклучувањето го прескокнува тикот | истиот тест: 40 задржувања, точно еден `reservation.expired` по задржување; со заклучување држено од друга сесија и двата тика се `skipped` |
| Зошто **трансакциски**, не сесиски заклучување | Prisma користи pool: `pg_advisory_lock` и `pg_advisory_unlock` би можеле да одат на различни конекции и заклучувањето би „протекло“. `pg_try_advisory_xact_lock` се ослободува само по commit/rollback на истата трансакција | [`sweeper.ts`](../../apps/reservation/src/sweeper.ts) (коментар на врвот) |

Ограничување: `grpc-js` повторно го решава DNS само кога конекцијата ќе падне, па реплика стартувана подоцна се
користи по следното повторно поврзување; за демо двете се стартуваат заедно. Ако некоја демо-скрипта треба да го запре
`reservation`, се користи `docker compose -p rd --profile app stop reservation` / `up -d reservation`, не
`docker stop rd-reservation-1`.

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

| Својство | RabbitMQ (избрано) | Apache Kafka |
|---|---|---|
| Модел | брокер на пораки: exchange → queue → потрошувач, порака се брише по `ack` | распределен лог: пораките остануваат, потрошувачот чита по offset |
| Рутирање | topic exchange + binding по routing key (природно за 9 типа настани) | теми и партиции; рутирање по тип е на потрошувачот |
| Retry и DLQ по порака | вградено: TTL + dead-letter exchange, без дополнителен код | нема вградено; се гради сопствена тема за retry/DLQ |
| Повторно читање (replay) | не е цел (има рачен `replay` од DLQ: `scripts/dlq.sh`, 8.6) | основна карактеристика |
| Проток | илјадници пораки во секунда, доволно | милиони пораки во секунда |
| Операции | една контејнер слика, management UI на :15672 | кластер (брокери, ZooKeeper/KRaft), потешко за демо |
| Редослед | по опашка, не по барање | гарантиран во партиција |

За ~10 типа настани и мал обем, предноста на Kafka (проток, replay) не се користи, а нејзината цена (кластер,
сопствен retry/DLQ) е реална. Kafka е запишана како идна работа ако системот порасне до аналитика врз историја на
настани.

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

Готовите решенија што системот ги бара како инфраструктура (PostgreSQL и RabbitMQ) се инсталирани и работат преку
Docker Compose (`infra/docker-compose.yml`, проект `rd`). Стартување:

```bash
pnpm infra:up      # = docker compose -f infra/docker-compose.yml up -d --wait postgres rabbitmq
pnpm infra:ps      # = docker compose -f infra/docker-compose.yml ps
pnpm stack:up      # целиот систем: инфраструктура + миграции + сервиси (профил app), 2 реплики на reservation
```

Податоците подолу се снимени од живата инсталација на 2026-11-09 (само читање: `docker compose ps`, management API
на RabbitMQ и прашалници кон PostgreSQL).

| Решение | Верзија / слика | Каде е докажано |
|---|---|---|
| Docker Engine / Compose | 29.5.3 / v5.1.4 | излез од `docker compose ps` подолу |
| PostgreSQL | 16.15 (`postgres:16-alpine`), порта 5433 на хост | `select version()`, листа на бази и улоги подолу |
| RabbitMQ | 4.4.0, Erlang 29.1.2 (`rabbitmq:4-management-alpine`), AMQP 5672, UI 15672 | management API листинг подолу, слики на екран |
| gRPC | `@grpc/grpc-js` 1.14, `@grpc/proto-loader` 0.8, `ts-proto` 2.18 (преку `@bufbuild/buf`) | `packages/proto`, `pnpm --filter @rd/proto build` |
| AMQP клиент | `amqplib` 2.2, `amqp-connection-manager` 5 | `packages/service-kit` |
| Better Auth | `better-auth` во сервисот `auth` | `apps/auth/package.json`, `pnpm --filter @rd/auth build` |

#### Состојба на контејнерите

```text
$ docker compose -f infra/docker-compose.yml ps
NAME            IMAGE                          COMMAND                  SERVICE    CREATED       STATUS                 PORTS
rd-postgres-1   postgres:16-alpine             "docker-entrypoint.s…"   postgres   3 hours ago   Up 3 hours (healthy)   0.0.0.0:5433->5432/tcp, [::]:5433->5432/tcp
rd-rabbitmq-1   rabbitmq:4-management-alpine   "docker-entrypoint.s…"   rabbitmq   3 hours ago   Up 3 hours (healthy)   4369/tcp, 5671/tcp, 0.0.0.0:5672->5672/tcp, [::]:5672->5672/tcp, 15671/tcp, 15691-15692/tcp, 25672/tcp, 0.0.0.0:15672->15672/tcp, [::]:15672->15672/tcp
```

И двата контејнера се `healthy` (health check: `pg_isready`, односно `rabbitmq-diagnostics -q ping`).

Целиот систем (`pnpm stack:up`, снимено на 2026-11-09 од живиот стек): десет контејнери здрави (по D9a и `rd-mockpay-1` на порта 3060, вкупно единаесет), две реплики на
`reservation` (еднократните `*-migrate` контејнери завршиле со код 0 и не се прикажани).

```text
$ docker compose -p rd -f infra/docker-compose.yml --profile app ps
NAME                SERVICE        STATUS                   PORTS
rd-auth-1           auth           Up (healthy)             3010, 50051
rd-catalog-1        catalog        Up (healthy)             3020, 50052
rd-gateway-1        gateway        Up (healthy)             3000
rd-notification-1   notification   Up (healthy)             3050
rd-mockpay-1        mockpay        Up (healthy)             3060
rd-payment-1        payment        Up (healthy)             3040, 50054
rd-postgres-1       postgres       Up (healthy)             5433->5432
rd-rabbitmq-1       rabbitmq       Up (healthy)             5672, 15672
rd-reservation-1    reservation    Up (healthy)             3030/tcp, 50053/tcp (не се објавени)
rd-reservation-2    reservation    Up (healthy)             3030/tcp, 50053/tcp (не се објавени)
rd-web-1            web            Up (healthy)             3001
```

#### Топологија на RabbitMQ (management API)

Листинг добиен со `curl -u rd:rd http://127.0.0.1:15672/api/exchanges/%2F`, `.../api/queues/%2F` и
`.../api/exchanges/%2F/reservation.events/bindings/source` (прикажани се само релевантните колони). Одговара на
`infra/rabbitmq/definitions.json` и на 6.2: 3 exchanges, 12 опашки, 7 binding-и од `reservation.events` (плус 8
службени), сите `durable`, сите празни (`messages=0`).

```text
--- exchanges
reservation.events         topic  durable=true
reservation.events.dlx     topic  durable=true
reservation.events.retry   topic  durable=true
--- queues
catalog.events              durable=true  messages=0 dlx='reservation.events.dlx' dl-key=catalog.dead
catalog.events.dlq          durable=true  messages=0 dlx='-' dl-key=-
catalog.events.retry        durable=true  messages=0 dlx='' dl-key=catalog.events
notification.events         durable=true  messages=0 dlx='reservation.events.dlx' dl-key=notification.dead
notification.events.dlq     durable=true  messages=0 dlx='-' dl-key=-
notification.events.retry   durable=true  messages=0 dlx='' dl-key=notification.events
payment.events              durable=true  messages=0 dlx='reservation.events.dlx' dl-key=payment.dead
payment.events.dlq          durable=true  messages=0 dlx='-' dl-key=-
payment.events.retry        durable=true  messages=0 dlx='' dl-key=payment.events
reservation.events          durable=true  messages=0 dlx='reservation.events.dlx' dl-key=reservation.dead
reservation.events.dlq      durable=true  messages=0 dlx='-' dl-key=-
reservation.events.retry    durable=true  messages=0 dlx='' dl-key=reservation.events
--- bindings
reservation.events --[#]--> notification.events
reservation.events --[payment.refund_requested]--> payment.events
reservation.events --[reservation.cancelled]--> payment.events
reservation.events --[reservation.expired]--> payment.events
reservation.events --[reservation.held]--> payment.events
reservation.events --[payment.failed]--> reservation.events
reservation.events --[payment.succeeded]--> reservation.events
```

#### База по сервис (PostgreSQL)

```text
$ docker exec rd-postgres-1 psql -U postgres -At -c "select string_agg(datname, ', ' order by datname) from pg_database where datname like '%_db' or datname like '%_test'"
auth_db, auth_test, catalog_db, catalog_test, notification_db, notification_test, payment_db, payment_test, reservation_db, reservation_test

$ docker exec rd-postgres-1 psql -U postgres -At -c "select rolname||' super='||rolsuper||' bypassrls='||rolbypassrls from pg_roles where rolname like '%_app' or rolname like '%_owner' order by 1"
auth_app super=false bypassrls=false
auth_owner super=false bypassrls=false
catalog_app super=false bypassrls=false
catalog_owner super=false bypassrls=false
notification_app super=false bypassrls=false
notification_owner super=false bypassrls=false
payment_app super=false bypassrls=false
payment_owner super=false bypassrls=false
pg_database_owner super=false bypassrls=false
reservation_app super=false bypassrls=false
reservation_owner super=false bypassrls=false
```

Десет бази (`<svc>_db` и `<svc>_test` за пет сервиса) и десет улоги; ниту една нема `SUPERUSER` или `BYPASSRLS`
(`pg_database_owner` е вградена улога на PostgreSQL).

#### Слики на екран (ги прикачува студентот)

> **За студентот:** четирите слики подолу не можат да се генерираат автоматски. Снимете ги на работна состојба
> (`pnpm infra:up`) и ставете ги како PNG во `docs/architecture/diagrams/` со наведените имиња. Додека ги нема,
> линковите се прекинати.

1. **RabbitMQ, Exchanges.** Отворете `http://localhost:15672`, најава `rd` / `rd`, таб **Exchanges**. Треба да се
   гледаат `reservation.events`, `reservation.events.dlx` и `reservation.events.retry` (тип `topic`, `D`). Име:
   `rabbitmq-ui.png`.

   ![RabbitMQ UI: Exchanges](diagrams/rabbitmq-ui.png)

2. **RabbitMQ, Queues.** Исто место, таб **Queues**. Треба да се гледаат 12 опашки (`catalog`, `reservation`,
   `payment`, `notification`, секоја со `.events`, `.events.retry`, `.events.dlq`). Име: `rabbitmq-ui-queues.png`.

   ![RabbitMQ UI: Queues](diagrams/rabbitmq-ui-queues.png)

3. **RabbitMQ, binding-и.** Таб **Exchanges**, кликнете на `reservation.events`, проширете **Bindings**. Треба да се
   гледаат опашките `reservation.events`, `payment.events`, `notification.events` со routing key-евите од 6.2. Име:
   `rabbitmq-ui-bindings.png`.

   ![RabbitMQ UI: Bindings](diagrams/rabbitmq-ui-bindings.png)

4. **Docker Compose.** Во терминал, од коренот на репозиториумот: `docker compose -f infra/docker-compose.yml ps`;
   снимете го излезот со двата `healthy` контејнера. Име: `docker-compose-ps.png`.

   ![docker compose ps](diagrams/docker-compose-ps.png)

---

## 13. Отказ и отпорност

| Отказ | Што се случува | Како системот се однесува |
|---|---|---|
| `catalog` е паднат | `GetBookingContext` и `CreateProvider` не успеваат: запрен контејнер = „connection refused“ → **веднаш** 503 `UPSTREAM_UNAVAILABLE`; `catalog` што виси = 504 `UPSTREAM_TIMEOUT` по рокот од 2 s | слотови/креирање → 503 (скрипта [`catalog-down.sh`](../../scripts/demo/catalog-down.sh): 0,0 s), `/api/health/ready` → 503 `catalog: down`; onboarding на давател → 503 (без ред во `account_role`); `GET /api/me/reservations` останува 200 |
| `payment` е паднат | `reservation.held` се акумулира во `payment.events`; рутата за плаќање враќа 503 | резервацијата се креира `PENDING`; по рестарт saga продолжува ([`payment-down.sh`](../../scripts/demo/payment-down.sh)); ако hold истече, `EXPIRED` |
| една реплика на `reservation` е паднала | втората ги презема повиците (`round_robin`) и sweeper-от (заклучувањето се ослободува со крајот на трансакцијата) | без прекин; 11.3 |
| `reservation` е паднат (обете реплики) | HTTP 503 за слотови и резервации | настаните за `reservation` чекаат во `reservation.events`; по рестарт се обработуваат |
| `auth` е паднат | `ValidateSession` не успева | најава и рути со сесија → 503; јавните рути (именик) можат да работат без сесија |
| `gateway` е паднат | прелистувачот нема влез | нема загуба на податоци; stateless |
| `notification` е паднат | известувања се акумулираат во `notification.events` | нема ефект врз резервации (чист потрошувач, 4.6); по рестарт се испраќаат |
| RabbitMQ е паднат | релејот не може да објави | податоците и outbox редовите се запишани; настаните се објавуваат по повторно поврзување (`amqp-connection-manager`) |
| DB на сервис е паднат | сервисот не може да чита/пишува | `/health` пријавува проблем; барањата до него → 503; другите сервиси не се засегнати |
| Дупликат порака | втор пристиг на ист `id` | `processed_message` → `ack` без ефект |
| Отровна порака | handler секогаш фрла | 4 доставувања (паузи 1, 5, 25 s), па `<svc>.events.dlq`; ручен преглед/replay |
| Невалиден envelope | не поминува zod | директно во DLQ, без retry |
| Сервис падне по commit, пред `ack` | пораката се враќа во опашката | повторно доставување → дупликат → игнорирање |
| Webhook дупликат | ист `eventId` | `webhook_event` → 200 без ефект |
| Лажен webhook | погрешен потпис | 401 |
| Webhook за веќе затворено (`CANCELLED`) плаќање | клиентот платил во последен момент | ledger `SUCCEEDED` + `REFUNDED`, `payment.refunded` (`LATE_PAYMENT`), 7.6 |
| Настан пристигне пред својот претходник | на пр. `reservation.expired` пред `reservation.held` | `reservation_closure`; плаќањето се создава како `CANCELLED`, 8.5 |
| Двајца истовремено за ист термин | обата пробуваат `INSERT` | exclusion constraint: еден успех, друг `409` |

Принцип: **никогаш не се губи запишан факт** (outbox, durable, persistent) и **никогаш не се применува ефект двапати**
(идемпотентност). Достапноста се жртвува пред конзистентноста кога тоа е потребно (403/503 наместо погрешен
одговор).

---

## 14. План за имплементација

Проектот е индивидуален и е поделен на независни фази (`docs/plans/`), групирани во бранови што можат да се
извршуваат паралелно. **Сите фази D0 до D8 се завршени**; секоја фаза има „Handoff notes“ во својата датотека во
`docs/plans/`.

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
| D1b | Финален документ (усогласен со контрактите) | D1a, D2 | 3 |
| D7a | DLQ алатки, refund при откажување, реплики + sweeper lock | D6b | 5 |
| D7b | `notification` + скрипти за демонстрација на откази | D6b | 5 |
| D8 | Мерење JSON/Protobuf, финален документ, презентација | D7a, D7b, D1b | 6 |

Мапирање на курсните фази (датумите се ориентациони, предмет на потврда од асистентите):

| Курсна фаза | Што се оценува | Рок | Проектни фази |
|---|---|---|---|
| 1. Пријава на тема | кратко описание со скица | пред првата колоквиумска недела | P1 (поднесено) |
| 2. Архитектура | овој документ + инсталирани готови решенија | околу крај на ноември | D0 (инсталација) + D1a + D1b (бран 3, веднаш по D2); означено со таг `v0.1-architecture` |
| 3. Започната имплементација | дел од клучните функции работат | средина на декември | крај на бран 4 (D6b) |
| 4. Финална презентација | целиот проект | крај на декември / втора колоквиумска недела / испитна сесија | бранови 5 и 6 |

Минимум за фаза 3: `docker compose up` ги стартува PostgreSQL, RabbitMQ и сервисите; `gateway` ја проверува сесијата и
препраќа преку gRPC; `reservation` креира задржување и објавува `reservation.held` преку outbox; `payment` (mock)
потврдува; `reservation` потврдува; неплатено задржување истекува; двојна резервација се одбива.

**Правило за кратење на опсегот** (ако се доцни): `notification` → реплики/advisory lock → refund при откажување →
оценки и преместување во `gateway` → целосниот Playwright паритет (остануваат само booking спецификациите). Никогаш
не се отсекуваат: outbox, идемпотентниот потрошувач, saga-та со истекување и exclusion constraint. Ништо од
отсечените не мораше да се отсече: `notification`, репликите и refund при откажување се имплементирани.

### 14.1 Имплементирано наспроти планирано

| Планирано (`docs/plan.md`, планови на фазите) | Состојба | Забелешка / доказ |
|---|---|---|
| Шест сервиси (`gateway`, `auth`, `catalog`, `reservation`, `payment`, `notification`) + `web` | имплементирано | `apps/*`, `pnpm stack:up` стартува сè |
| Исто REST API како монолитот, Playwright паритет | имплементирано | Playwright врз вистинскиот стек: 29 поминати, 1 прескокнат (сопствен skip на монолитот), десктоп и iPhone профил; нови спецификации [`paid-booking.spec.ts`](../../apps/web/e2e/paid-booking.spec.ts) |
| Saga со плаќање (хореографија), outbox, идемпотентен потрошувач | имплементирано | 7, 8; [`happy-path.sh`](../../scripts/demo/happy-path.sh), [`smoke.sh`](../../scripts/smoke.sh) |
| Истекување на неплатено задржување | имплементирано | [`expire.sh`](../../scripts/demo/expire.sh) |
| Задоцнето плаќање → refund | имплементирано, две патеки | 7.6; [`late-payment.sh`](../../scripts/demo/late-payment.sh) |
| Refund при откажување на платена | имплементирано (целосен refund, нема делумни) | 7.7 |
| DLQ за секој потрошувач, отровна порака | имплементирано | `<svc>.events.dlq` за четирите потрошувачи; `catalog.events` е создадена, но без binding и без потрошувач |
| DLQ алатки | имплементирано | [`scripts/dlq.sh`](../../scripts/dlq.sh), 8.6 |
| Две реплики на `reservation`, sweeper под advisory lock | имплементирано | 11.3 |
| Скрипти за демонстрација на откази | имплементирано, 8 скрипти | [`scripts/demo/`](../../scripts/demo/README.md), 7.11 |
| `notification` (опционален) | имплементирано | 4.6 |
| JSON наспроти Protobuf | измерено | 6.4, `pnpm bench` |
| Мерење на латенција (дополнително) | измерено | 6.5, `pnpm bench:latency` |
| Catalog read model во `reservation` | **не** е имплементирано | 15.2 |
| Consul / Stripe test режим / Kafka споредба | **не** (Kafka само споредба на хартија, 12.2) | 15.2 |

**Отстапувања од планот** (причина и последица):

| Отстапување | Зошто |
|---|---|
| `reservation` е врзана на точно `payment.succeeded` и `payment.failed`, не на `payment.*` | wildcard-от би му доставувал `payment.refund_requested` (негов сопствен) и `payment.refunded`; 6.2 |
| `tenantId = ""` за `account.onboarded` | давателот уште не постои; потрошувачот користи обична трансакција; 6.4 |
| Нема `nestjs-pino`, `grpc-health-check` и Nest `ClientGrpc` | мал сопствен logger (pino), мал `HealthModule` и `createGrpcClient` (рок од 2 s не може да се постави низ генерираниот Observable клиент); [`packages/service-kit`](../../packages/service-kit) |
| `@rd/proto` нема ts-proto енкодери (`outputEncodeMethods=false`) | Nest `Transport.GRPC` серијализира преку `@grpc/proto-loader`; ts-proto дава само типови; зато мерењето 6.4 користи ист код како вистинскиот повик |
| Провизија што не е поставена = 0, `feeId` од нули во `reservation.held` | шемата бара непразен `feeId`; 4.4 |
| Заклучување по давател пред exclusion constraint | без него истовремени вметнувања заглавуваа; 4.4 |
| Политики `owner_all` / `owner_lookup` | `*_owner` не е superuser, `FORCE RLS` важи и за сопственикот; 4.5, 5.3 |
| Кеш на сесии само за сесии со улога | првото барање по onboarding добиваше `403 ROLE_REQUIRED`; 4.1 |
| `CANCELLED` плаќање никогаш не станува `SUCCEEDED`; задоцнетите пари се во ledger | преминот не е дозволен (`guard_payment_status`); 7.6 |
| Sweeper под трансакциски (не сесиски) advisory lock | Prisma pool; 11.3 |
| Запрен `catalog` дава `503`, `catalog` што виси дава `504` | во D6b запрен контејнер даваше `504` по 2 s; по D7a клиентот го разликува „connection refused“ (веднаш `503`) од рокот (`504`); 13 |
| MockPay го враќа корисникот на `/me/reservations?paid=...` | таа е вистинската рута на веб-апликацијата |
| MockPay е посебен сервис, а не дел од `payment` (D9a) | да се покаже вистинска надворешна интеграција: HTTP API со клуч, потпишан webhook со повторни обиди, `PaymentProvider` адаптер |
| `LEDGER_COMPLETED` останува во `payment.proto` | никој не ја користи, но „само додавање“ забранува бришење; 5.3 |

### 14.2 Тестови и докази

Тестовите што не бараат инфраструктура се во `pnpm test` (CI); тие што бараат PostgreSQL и RabbitMQ имаат посебни
скрипти. Броевите се од извршувањата запишани во „Handoff notes“ на фазите (`docs/plans/`) и од последното
извршување на `pnpm test` во D8.

| Што | Команда | Опсег |
|---|---|---|
| Единечни тестови | `pnpm test` | `proto` 8, `contracts` 19, `service-kit` 54, `gateway` 9, `catalog` 6, `auth` 19, `reservation` 37, `payment` 7 |
| e2e по сервис (вистинска база + тест vhost, други сервиси како фалсификати) | `pnpm --filter @rd/<svc> test:e2e` | `reservation` 67 (вклучува [`replicas.e2e-spec.ts`](../../apps/reservation/test/replicas.e2e-spec.ts), [`concurrency.e2e-spec.ts`](../../apps/reservation/test/concurrency.e2e-spec.ts)), `payment` 23, `gateway` 58, `catalog` 28, `auth` 28, `notification` 11 |
| SQL тестови (RLS, права, тригери) | `pnpm --filter @rd/<svc> test:db` | [`apps/reservation/test/*.sql`](../../apps/reservation/test), [`apps/payment/test/*.sql`](../../apps/payment/test) |
| Интеграција на брокер | `pnpm --filter @rd/service-kit test:integration` | 10, вклучува отровна порака и DLQ ([`dlq.int-spec.ts`](../../packages/service-kit/test/dlq.int-spec.ts)) |
| Краен тест на целиот стек | [`scripts/smoke.sh http://localhost:3000`](../../scripts/smoke.sh) | завршува со `SMOKE OK` (сè од регистрација до `CONFIRMED`, `409` и `EXPIRED`) |
| Прелистувач врз вистинскиот стек | `pnpm stack:e2e && pnpm --filter @rd/web test:e2e` | Playwright, 29 поминати |
| Демонстрации на откази | [`scripts/demo/`](../../scripts/demo/README.md) | 8 скрипти, 7.11 |
| Мерења | `pnpm bench`, `pnpm bench:latency` | 6.4, 6.5 |

CI ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)): `install`, `build`, `lint`, `test`; job `service-e2e` ги
пушта e2e и SQL тестовите врз Compose PostgreSQL и RabbitMQ; Playwright е рачно (`workflow_dispatch`).

---

## 15. Ризици и ограничувања

| Ризик / ограничување | Влијание | Одговор |
|---|---|---|
| Една PostgreSQL инстанца | заедничка точка на откажување; не е вистинска изолација на ресурси | логичка изолација (база + улога по сервис); во продукција би биле посебни инстанци |
| Rate limit и кеш на сесии во меморија (по инстанца) | со повеќе реплики на `gateway` лимитите не се глобални (`gateway` работи во една инстанца) | прифатливо за демо; Redis подоцна (15.2) |
| Sweeper и релеј во повеќе реплики | двојно истекување/објавување | **решено:** advisory lock + `SKIP LOCKED`, тест `replicas.e2e-spec.ts` (11.3) |
| Доверба меѓу сервиси преку метаподатоци | ако некој стигне до внатрешна мрежа, може да се претстави како корисник | `gateway` е единствен јавен влез; идеја за mTLS/потпишан токен ако има време |
| MockPay е симулиран провајдер | нема вистинска наплата, ниту PCI опсег | интерфејсот (checkout + потпишан webhook) е ист; Stripe test режим е дополнителна цел |
| Синхрона зависност `reservation → catalog` | недостапност на `catalog` го запира резервирањето; секој слот/резервација плаќа еден gRPC повик (мерено, 6.5) | рок 2 s и јасна 503; read model од настани е идна работа (15.2) |
| Мала неконзистентност помеѓу читање на правила и трансакција | резервација може да користи малку застарени правила | snapshot-от ја чува вистинската цена; прифатено (9.5) |
| Обем на проектот (индивидуален) | ризик од недовршување | независни фази, бранови и правило за кратење (14) |
| Тешко дебагирање низ сервиси | долги истраги | `correlationId` во секој лог, настан и повик од првиот ден |
| ER дијаграмите и табелите во 5.3 | **решено:** проверени против конечните Prisma шеми и миграции (D8) | `apps/*/prisma/schema.prisma` |
| Враќање на пари при откажување на платена резервација | **решено:** целосен refund (7.7), без делумни | `payment.e2e-spec.ts` |
| Две патеки на задоцнето плаќање | различен краен статус на `payment` (`CANCELLED` наспроти `REFUNDED`) | ledger е извор на вистината; двата завршуваат со `payment.refunded` |
| Само една валута на резервација, без конверзија | мешани валути → `MIXED_CURRENCY` | правило на домен од монолитот |
| Нема делумни враќања | давател откажува = целосен refund | поедноставување |
| Rate limit на резервации ги брои и одбиените барања | 10 истовремени барања за ист термин (`race.sh`) го трошат лимитот на сметката од 10/min | скриптата чека чист прозорец; прифатливо (заштита од злоупотреба) |
| `grpc-js` повторно го решава DNS само при прекин на конекција | реплика стартувана подоцна не добива сообраќај веднаш | за демо се стартуваат заедно; 11.3 |
| Sweeper работи еднаш во минута | неплатено задржување може да истече со доцнење до ~2 минути | `expire.sh` чека до 150 s |
| Една PostgreSQL инстанца и еден RabbitMQ, без кластер | нема висока достапност на инфраструктурата | компромис за училишен проект |

### 15.1 Ограничувања

- Системот е демо на еден хост (Docker Compose), не production: нема TLS, mTLS меѓу сервисите, тајни менаџер или
  автоматизирано скалирање; тајните во `.env.compose` се само за dev.
- `gateway`, `auth`, `catalog`, `payment` и `notification` работат во по една инстанца; само `reservation` е
  докажано во повеќе реплики.
- Мерењата во 6.4 и 6.5 се од една машина (WSL2), без паралелен товар; служат за ред на големина, не за капацитет.
- MockPay нема вистинска наплата ни PCI опсег; состојбата му е во меморија (рестарт ги губи отворените сесии, а враќање за изгубена сесија завршува `FAILED`); износите се во `EUR`/`MKD`, без конверзија и без делумни враќања.
- Евентуалната конзистентност е видлива: кратко `PENDING` по плаќање, до 2 s UI опрашување (8.5, 9.4).

### 15.2 Идна работа

| Идеја | Што носи | Цена / забелешка |
|---|---|---|
| **Read model на `catalog` во `reservation`** (потрошува `catalog.*` настани) | ја отстранува синхроната зависност и ја зголемува достапноста на резервирањето (6.5 покажува колку чини повикот); опашката `catalog.events` веќе е создадена | `catalog` мора да објавува настани (outbox веќе постои); ново ниво на евентуална конзистентност на правилата |
| **Consul** (или Eureka) наместо Compose DNS | вистинско откривање, health-aware рутирање, повеќе хостови | дополнителна компонента; клиентите на `createGrpcClient` би добивале адреси од registry; 11.1 |
| **Stripe test режим** зад истиот интерфејс | вистински checkout и потпишан webhook | интерфејсот `PaymentProvider` и потписот на webhook-от во MockPay веќе ја имаат истата форма; потребен е нов адаптер (`case 'stripe'`), повик до `expireCheckout` по истекување и тајни |
| **Outbox преку CDC / Debezium** наместо polling релеј | помала латенција и нула polling, настаните се читаат од WAL | дополнителна инфраструктура (Kafka Connect); polling релејот е едноставен и доволен (≤ 1 s) |
| **Kafka наместо RabbitMQ** (или покрај него) | replay и аналитика врз историја на настани | цена на кластер и сопствен retry/DLQ; споредба во 12.2 |
| **Redis за rate limit и кеш на сесии** | глобални лимити со повеќе реплики на `gateway` | уште една компонента |
| **mTLS / потпишани токени меѓу сервисите** | ја затвора границата на доверба од 10 | управување со сертификати |
| **Делумни враќања, повеќе валути** | поблиску до вистински платен систем | промена на домен и ledger |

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
| **Envelope** | Заедничка обвивка на сите настани (`id`, `type`, `version`, `occurredAt`, `correlationId`, `tenantId`, `payload`) |
| **Потрошувач (на пораки)** | Сервис што чита опашка од брокерот (`consumer`); не го мешајте со `Consumer` (клиент, улога на корисник) |
| **Onboarding** | Прв избор на улога на нова сметка (Давател или Клиент); за Давател вклучува мини-saga `auth` → `catalog` |
| **Prefetch** | Колку пораки брокерот смее да испрати на потрошувачот пред да добие `ack` (10) |
| **`reservation_closure`** | Табела во `payment` што памти дека резервација е `EXPIRED`/`CANCELLED` кога настанот стигнал пред плаќањето |
| **Задоцнето плаќање** | Успешна уплата што стигнува откако резервацијата истекла или се откажала; завршува со враќање на пари |
| **Граница на доверба** | Местото до кое се проверува идентитетот (`gateway`); внатре се верува на метаподатоците |
| **Webhook** | HTTP повик од платежниот провајдер (MockPay) до `payment` со исходот на плаќањето; се повторува додека не добие 2xx |
| **Read model** | Локална копија на туѓи податоци, полнета од настани (идна опција за `reservation`) |
| **HMAC** | Криптографски потпис врз порака со заедничка тајна (webhook) |
| **MockPay** | Симулиран платежен провајдер: посебен сервис (`apps/mockpay`, `:3060`) |
| **Provider adapter** | Интерфејс `PaymentProvider` во `payment` преку кој се зборува со провајдерот |
| **Refund outbox** | Табела `provider_refund`: враќање што се запишува со ledger-от и се испраќа до провајдерот од работник |
| **Sweeper** | Периодична задача во `reservation` што ги истекува задржувањата и ги завршува резервациите |
| **Discovery** | Начин сервисите да се најдат меѓусебно (тука Docker DNS) |
