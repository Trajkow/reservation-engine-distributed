<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Frontend (Next.js + shadcn/ui + Zustand)

## Commands (run from `frontend/`)
- Dev: `npm run dev`  Lint: `npm run lint`  Type check: `npx tsc --noEmit`
- Browser tests: `npm run test:e2e` (Playwright, projects `desktop` and `iphone-13`; the iPhone project runs only `booking` and `my-reservations`). One-time setup: `npx playwright install chromium`. Needs Postgres up (`npm run db:up` in `backend/`) and `psql` on the PATH.
- Demo data: `./scripts/seed-demo.sh` (curl only, idempotent; uses `BACKEND_URL`, default `http://localhost:3000`). Creates `demo-provider@reserve.test` (Mila Studio, slug `mila-studio`) and `demo-consumer@reserve.test` (Ana Petrova) with 2 upcoming bookings. Both passwords are `demo-password-123`.

## Rules
- shadcn/ui for all UI primitives; Tailwind for styling.
- Zustand stores live with their feature, one store per feature.
- Forms: react-hook-form + zod, schemas mirror backend DTOs.
- Data fetching: TanStack Query (package install needs approval).
- Use Provider / Consumer / Service in component, store, and type names.

## Browser tests (`e2e/`, config in `playwright.config.ts`)
- Own everything, never the dev setup: backend on port 3100 (built to `backend/dist-e2e/` by `backend/scripts/start-browser-test-server.sh`), Next on 3101, database `reservation_browser` (dropped, recreated and migrated by `e2e/prepare-db.ts` as the first part of the backend web server command; refuses any other database name), `SWEEPER_ENABLED=false`, rate limits off, `reuseExistingServer: false`. The dev servers on 3000/3001 and `reservation_db` are untouched.
- Locally the frontend is a second `next dev` with `NEXT_DIST_DIR=.next-e2e` (see `distDir` in `next.config.ts`), so it does not clash with `npm run dev`. In CI (`CI=true`) it is `next build` + `next start`. The readiness probes use `[::1]` so a closed port fails fast.
- Superuser database access for tests (time shifts, running the sweeper functions) goes through `e2e/helpers/db.ts` (psql, `E2E_PG_URL`, default `postgresql://postgres:postgres@localhost:5432`). Set accounts up through the API with `e2e/helpers/api.ts` (`newProvider`, `newConsumer`), drive the flow under test through the UI. The browser runs in UTC with `en-US`.
- Use unique emails and slugs (`uid()`); the database is shared by all tests of a run.
- A local `npm run test:e2e` makes `next dev` rewrite `tsconfig.json` (formatting plus `.next-e2e` include entries). Don't commit that churn: `git checkout frontend/tsconfig.json` unless you changed it on purpose.

## Design system (full guide: `docs/design-system.md`)
- Use tokens (`bg-card`, `text-muted-foreground`, `text-accent-link`, status `bg-*-bg text-*`), not raw colours.
- Buttons are pills (`Button` variants); the `glass` variant is the secondary pill. 44 px minimum targets below `md`.
- Liquid Glass (`.glass`, `.glass-thick`) only on the floating navigation/control layer; content (cards, lists, forms, slot buttons) stays on solid surfaces.
- Grouped lists (`divide-y divide-hairline rounded-[22px] bg-card ring-1 ring-border`) instead of tables.
- Forms: labels above clearly bordered/filled inputs. No borderless right-aligned inputs.
- Inner scroll areas use `scroll-slim`; packed items in scroll containers use inset focus rings/outlines.
- Floating offsets come from the CSS variables in `globals.css` (`--sticky-top`, `--float-bottom-tabbar`, ...), not magic numbers.
- Prices go through `formatMoney(amount, currency)`.
- Both themes and the reduced-transparency fallback must work.

## Structure
```
app/                      routes only (thin); route groups (provider)/ and (consumer)/ wrap RequireRole
components/ui/            shadcn components (generated, Base UI based: use `render` instead of `asChild`)
components/               shared app components (app-nav, require-role, error-state, empty-state, page-skeleton)
features/<feature>/       api.ts (fetchers), hooks.ts (TanStack Query), store.ts (Zustand), components/
lib/                      api.ts, query-client.tsx, forms.ts, time.ts, schemas/ (mirror backend DTOs)
```
- **API calls:** always `apiFetch<T>(path, { method, body, idempotencyKey? })` from `lib/api.ts`. It targets the same-origin `/api` (proxied to `BACKEND_URL` by `next.config.ts`), sends cookies, and throws `ApiError { status, code, message, issues? }`. Never call the backend origin directly.
- **Auth:** Better Auth REST endpoints via `apiFetch` (`features/account/api.ts`); `better-auth/react` is not approved. `useMe()` returns `null` when signed out.
- **Guards:** wrap a route group layout in `<RequireRole role="PROVIDER" | "CONSUMER">`. It only controls the UI; the backend enforces roles.
- **Forms:** react-hook-form + `zodResolver`, schemas in `lib/schemas/` (each starts with a comment naming the backend DTO it mirrors). Use `applyIssues` from `lib/forms.ts` to put backend `issues` on fields.
- **`useSearchParams`** must sit under a `<Suspense>` boundary (the production build fails otherwise).
- **Installing packages:** `npm i --legacy-peer-deps` is needed for `@hookform/resolvers` (npm 11 trips over its optional peers); no `.npmrc` is committed.
- **Idempotent actions:** reservation create/cancel/reschedule get their `Idempotency-Key` from `idempotencyKeyFor(scope)` in `lib/idempotency-store.ts` (same action = same key, cleared on success). Errors go through `toastError` / `errorMessage` in `lib/error-messages.ts`.
- **Time zones:** use the helpers in `lib/time.ts` (`zonedTimeToInstant`, `zonedParts`, `formatInstant`); no date library. Never call `Date.now()` during render, use `useNow()`.
- **Base UI quirks:** `Select` needs `items` to show labels; dialogs widen with `sm:max-w-*`; triggers take `render` instead of `asChild`.
- The account is called "account" in UI and code, never "user".
