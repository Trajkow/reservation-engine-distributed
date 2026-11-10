# Сценарио за демонстрација (runbook)

Точни команди по редослед, со очекуван излез и резерва ако нешто падне во живо. Основа:
[`scripts/demo/README.md`](../../scripts/demo/README.md) (опис на скриптите) и
[`scripts/smoke.sh`](../../scripts/smoke.sh). Вкупно околу 12 минути без чекање на `expire`/`late-payment`.

Сите команди се од коренот на репозиториумот. Потребно: Docker, `pnpm`, `curl`, `jq`.

## 0. Подготовка (30 минути пред презентацијата)

```bash
git checkout v1.0                      # таг што се презентира (ако го нема: main)
pnpm install
pnpm stack:up                          # прв пат 5 до 10 минути (Docker слики); потоа брзо
docker compose -p rd -f infra/docker-compose.yml --profile app ps
```

Очекувано: сите контејнери `healthy`, два `reservation` (`rd-reservation-1`, `rd-reservation-2`); еднократните
`*-migrate` завршиле. Проверка:

```bash
curl -s localhost:3000/api/health/ready      # {"status":"ok","checks":{"auth":"up","catalog":"up","reservation":"up","payment":"up"}}
scripts/smoke.sh http://localhost:3000       # завршува со SMOKE OK (2 до 3 минути, чека на истекување)
scripts/dlq.sh list payment                  # 0 пораки во DLQ на здрав стек
```

Отвори во прелистувач: RabbitMQ UI `http://127.0.0.1:15672` (`rd` / `rd`, табови Exchanges и Queues), апликацијата
`http://localhost:3001` и **MockPay dashboard** `http://localhost:3060/dashboard` (MockPay е посебен сервис, порта 3060).

**Лимити што треба да се знаат:** најави/регистрации 10 по час по IP (скриптите користат кеширани сметки во
`/tmp/rd-demo`, па не ги трошат), резервации 10 по минута по сметка (`race.sh` сам чека чист прозорец).

**Загреј ги демо-сметките и снимај резервна копија на излезот** (еднаш, пред публиката):

```bash
mkdir -p /tmp/rd-demo-out
bash scripts/demo/happy-path.sh 2>&1 | tee /tmp/rd-demo-out/happy-path.txt
```

Ако некоја скрипта падне во живо, се покажува снимениот излез (види „Резерва“ подолу).

## 1. Пред публиката: две бавни скрипти во втор терминал

`expire.sh` и `late-payment.sh` чекаат на sweeper-от (еднаш во минута, до ~2,5 минути секоја). Не се пуштаат
истовремено (споделена должина на задржување).

```bash
# втор терминал, ги пушта една по друга
( bash scripts/demo/expire.sh; bash scripts/demo/late-payment.sh ) 2>&1 | tee /tmp/rd-demo-out/slow.txt
```

Резултатот се покажува на крај (точка 8).

## 2. Системот (1 минута)

```bash
docker compose -p rd -f infra/docker-compose.yml --profile app ps
```

Кажи: 5 сервиси + `web`, `postgres`, `rabbitmq`, `notification`, и **`mockpay`** (надворешен платежен провајдер,
`:3060`); **две реплики** на `reservation`. Во RabbitMQ UI
(Exchanges): `reservation.events`, `.retry`, `.dlx`; (Queues): по три опашки на потрошувач.

## 3. Среќна патека и saga (2 минути)

```bash
bash scripts/demo/happy-path.sh
```

Очекувано: `PASS happy-path`. Покажи: резервација → `PENDING` → плаќање преку MockPay → `CONFIRMED`; три настани во
outbox (`reservation.held`, `payment.succeeded`, `reservation.confirmed`) со **ист `correlationId`**; три известувања
(`notification`) со истиот `correlationId`. Истото во прелистувач (по желба): Provider и Consumer профил, **Pay now**,
MockPay форма (картичка `4242 4242 4242 4242`, било кој идeн рок и CVC; `4000 0000 0000 0002` е одбиена), тост „платено“.

### 3a. MockPay dashboard (1 минута)

Отвори `http://localhost:3060/dashboard` (се освежува на 2 s). Покажи ја сесијата на претходната резервација
(`succeeded`), доставувањето `checkout.succeeded` со секој обид (статус `200`, латенција) и (по `late-payment`)
враќањето. Кажи: MockPay е надворешна компанија; `payment` не го дели ни базата ни RabbitMQ со него, зборуваат само
преку HTTP, а webhook-от е потпишан и се повторува додека `payment` не одговори со 2xx.

## 4. Двојна резервација (1 минута)

```bash
bash scripts/demo/race.sh
```

Очекувано: `1 x 201`, `9 x 409`, `PASS race` (преку обете реплики). Може да чека до ~1 минута за чист лимит на
резервации; кажи го тоа додека чека (rate limit брои и одбиени барања).

## 5. Пад на `payment` (2 минути)

```bash
bash scripts/demo/payment-down.sh
```

Очекувано: `payment.events: 0 -> 1 message(s) waiting` (порака чека во опашка, не се губи), рутата за плаќање `503`
додека е паднат, по рестарт плаќањето се појавува и резервацијата станува `CONFIRMED`. Во RabbitMQ UI се гледа
порака во `payment.events`.

### 5a. Webhook со повторни обиди (2 минути)

```bash
bash scripts/demo/webhook-retry.sh
```

Очекувано: `PASS webhook-retry`. `payment` е запрен, плаќањето на MockPay успева, а `GET /demo/sessions/:id` (и
dashboard-от) покажуваат неуспешни обиди; по старт на `payment` следниот обид добива `200` и резервацијата станува
`CONFIRMED`. Во живо: стопирај `payment`, плати во прелистувач, гледај ги обидите на dashboard-от, стартувај `payment`.

## 6. Пад на `catalog` (1 минута)

```bash
bash scripts/demo/catalog-down.sh
```

Очекувано: слотови и резервирање `503 UPSTREAM_UNAVAILABLE` за ~0,0 s, `/api/health/ready` `503` со `catalog: down`,
`GET /api/me/reservations` останува `200`, по рестарт сè се враќа. Кажи: ова е цената на синхроната зависност
`reservation → catalog` (идна работа: read model).

## 7. Дупликат и отровна порака (2 минути)

```bash
bash scripts/demo/duplicate-message.sh
DEMO_KEEP_DLQ=1 bash scripts/demo/poison.sh
scripts/dlq.sh list notification
```

Очекувано: `duplicate-message`: четири бројачи исти пред и по (`processed_message`), `PASS`. `poison`: DLQ `0 -> 1`,
`x-death reason: rejected`; `dlq.sh list` ја прикажува пораката (id, тип, `correlationId`). Покажи ја во UI (Queues →
`notification.events.dlq`). По демо, исчисти: `scripts/dlq.sh purge notification`.

### 7a. Дупликат и неподреден webhook (1 минута)

```bash
bash scripts/demo/webhook-duplicate.sh
```

Очекувано: `PASS webhook-duplicate`. MockPay испраќа ист webhook двапати и застарен `checkout.failed` по успехот;
логот на `payment` покажува `duplicate: already processed` и `ignored: payment ... is SUCCEEDED`, а плаќањето и
ledger-от остануваат точни (`SUCCEEDED`, еден ред). Во прелистувач: „Demo controls“ на MockPay checkout страницата.

## 8. Резултати на бавните скрипти (1 минута)

```bash
cat /tmp/rd-demo-out/slow.txt
```

Очекувано: `PASS expire` (второ резервирање на истиот термин `409`, потоа `EXPIRED`, `payment` `CANCELLED`, терминот пак
слободен) и `PASS late-payment` (`payment.refunded {LATE_PAYMENT}`, ledger `PENDING`, `SUCCEEDED`, `REFUNDED`, `provider_refund` `SUCCEEDED`; враќањето се гледа и на MockPay dashboard).

## 9. Мерења (1 минута)

```bash
pnpm bench
```

Очекувано: табела JSON наспроти Protobuf (Protobuf пораките се 41% до 62% помали, но кодирањето во Node е побавно);
толкување во `docs/architecture/arhitektura.md`, дел 6.4. Латенцијата (`pnpm bench:latency`, ~12 минути) НЕ се пушта
во живо: резултатот е во делот 6.5.

## Резерва ако нешто падне во живо

| Проблем | Што се прави |
|---|---|
| Стекот не се стартува / контејнер не е `healthy` | `docker compose -p rd -f infra/docker-compose.yml --profile app ps`, па `docker compose -p rd logs --tail=50 <сервис>`; рестарт на еден сервис: `docker compose -p rd -f infra/docker-compose.yml --profile app up -d <сервис>`. За `reservation` секогаш `up -d reservation` (враќа две реплики), не `docker stop rd-reservation-1` |
| Демо-скрипта падна на половина | запрените сервиси се стартуваат сами при излез; ако не: `docker start rd-payment-1 rd-catalog-1`. Прескокни на следната скрипта и покажи ја снимената верзија од `/tmp/rd-demo-out/` |
| `429` (rate limit) | почекај 60 s (скриптите чекаат сами). За нови сметки: `rm -rf /tmp/rd-demo` (троши 2 од 10 регистрации на час) |
| `expire`/`late-payment` предолго | покажи го снимениот излез од подготовката; механизмот е ист како во `smoke.sh` |
| RabbitMQ UI не се отвора | користи `scripts/dlq.sh list <svc>` и `curl -s -u rd:rd http://127.0.0.1:15672/api/queues/%2F \| jq '.[] \| {name, messages}'` (на WSL користи `127.0.0.1`, не `localhost`) |
| Нема интернет / Docker слики | сликите се веќе локално изградени по `pnpm stack:up`; не вршиш `docker pull` пред презентацијата |
| Ништо не работи | покажи ги снимките од излезите (`/tmp/rd-demo-out/*.txt`), дијаграмите од [`arhitektura`](../architecture/arhitektura.md) (saga: 7.3 до 7.8) и табелата 7.11 со резултати од вистински извршувања |

## По презентацијата

```bash
scripts/dlq.sh list payment ; scripts/dlq.sh list notification      # треба 0
docker compose -p rd -f infra/docker-compose.yml --profile app ps   # сè healthy
```

Не се користи `docker compose down -v` (го брише волумените со податоци).
