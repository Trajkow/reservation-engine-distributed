import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { FRONTEND_URL } from "../env";

export const PASSWORD = "e2e-password-123";

/** A short unique token for emails and slugs. */
export const uid = () => randomUUID().slice(0, 8);

export type Account = { email: string; name: string; slug?: string };

type Req = Pick<APIRequestContext, "post" | "put" | "patch" | "get" | "delete">;

async function ok<T>(res: Awaited<ReturnType<Req["post"]>>, what: string): Promise<T> {
  if (!res.ok()) throw new Error(`${what} failed: ${res.status()} ${await res.text()}`);
  return (await res.json().catch(() => undefined)) as T;
}

const origin = { Origin: FRONTEND_URL };

/** Signs up through the frontend's /api proxy. The session cookie lands in the context's cookie jar. */
export async function apiSignUp(ctx: BrowserContext, name: string, email = `${uid()}@e2e.test`): Promise<Account> {
  await ok(
    await ctx.request.post("/api/auth/sign-up/email", { headers: origin, data: { name, email, password: PASSWORD } }),
    "sign-up",
  );
  return { name, email };
}

export async function apiSignIn(ctx: BrowserContext, email: string): Promise<void> {
  await ok(await ctx.request.post("/api/auth/sign-in/email", { headers: origin, data: { email, password: PASSWORD } }), "sign-in");
}

export async function apiOnboardConsumer(ctx: BrowserContext, name = "Consumer"): Promise<Account> {
  const account = await apiSignUp(ctx, name);
  await ok(await ctx.request.post("/api/accounts/onboarding", { data: { role: "CONSUMER" } }), "consumer onboarding");
  return account;
}

export type ServiceInput = { title: string; price?: string; duration?: number; bufferMinutes?: number; currency?: "EUR" | "MKD"; paymentMode?: "FREE" | "PAY_ON_SITE" | "PAY_UPFRONT" };
export type SetupOptions = {
  name?: string;
  slug?: string;
  services?: ServiceInput[];
  /** Weekly hours applied to every day. Default 09:00-12:00. `false` leaves the schedule empty. */
  hours?: { start: string; end: string } | false;
  autoConfirm?: boolean;
  cancellationCutoffMinutes?: number;
  pendingHoldMinutes?: number;
  timeZone?: string;
};
export type ProviderAccount = Account & { slug: string; services: { id: string; title: string }[] };

/** Signs up a Provider and configures it through the API: settings, services and an every-day schedule. */
export async function apiOnboardProvider(ctx: BrowserContext, opts: SetupOptions = {}): Promise<ProviderAccount> {
  const name = opts.name ?? `Studio ${uid()}`;
  const slug = opts.slug ?? `e2e-${uid()}`;
  const account = await apiSignUp(ctx, name);
  await ok(
    await ctx.request.post("/api/accounts/onboarding", { data: { role: "PROVIDER", slug, timeZone: opts.timeZone ?? "UTC" } }),
    "provider onboarding",
  );
  const hours = opts.hours === undefined ? { start: "09:00", end: "12:00" } : opts.hours;
  if (hours) {
    await ok(
      await ctx.request.put("/api/provider/schedule", { data: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, ...hours })) }),
      "schedule",
    );
  }
  await ok(
    await ctx.request.patch("/api/provider/settings", {
      data: { autoConfirm: opts.autoConfirm ?? true, cancellationCutoffMinutes: opts.cancellationCutoffMinutes ?? 0, minNoticeMinutes: 0, ...(opts.pendingHoldMinutes ? { pendingHoldMinutes: opts.pendingHoldMinutes } : {}) },
    }),
    "settings",
  );
  const services: ProviderAccount["services"] = [];
  for (const s of opts.services ?? [{ title: "Haircut" }]) {
    const created = await ok<{ id: string }>(
      await ctx.request.post("/api/provider/services", {
        data: { title: s.title, price: s.price ?? "20.00", duration: s.duration ?? 60, bufferMinutes: s.bufferMinutes ?? 0, currency: s.currency ?? "EUR", paymentMode: s.paymentMode ?? "FREE" },
      }),
      `service ${s.title}`,
    );
    services.push({ id: created.id, title: s.title });
  }
  return { ...account, slug, services };
}

/** A fresh browser context (own cookies) with a signed-in Consumer. */
export async function newConsumer(browser: Browser, name = "Casey Consumer") {
  const context = await browser.newContext({ baseURL: FRONTEND_URL, locale: "en-US", timezoneId: "UTC" });
  const account = await apiOnboardConsumer(context, name);
  const page = await context.newPage();
  return { context, page, account };
}

/** A fresh browser context with a signed-in, configured Provider. */
export async function newProvider(browser: Browser, opts: SetupOptions = {}) {
  const context = await browser.newContext({ baseURL: FRONTEND_URL, locale: "en-US", timezoneId: "UTC" });
  const provider = await apiOnboardProvider(context, opts);
  const page = await context.newPage();
  return { context, page, provider };
}

/** Books through the API as the context's Consumer; returns the reservation. */
export async function apiBook(
  ctx: BrowserContext,
  slug: string,
  serviceIds: string[],
  startAt: string,
): Promise<{ id: string; status: string; startAt: string; endAt: string }> {
  return ok(
    await ctx.request.post(`/api/providers/${slug}/reservations`, {
      headers: { "Idempotency-Key": randomUUID() },
      data: { serviceIds, startAt },
    }),
    "book",
  );
}

export async function expectOk(res: { ok(): boolean; status(): number }) {
  expect(res.ok(), `status ${res.status()}`).toBe(true);
}

// ---- dates (the browser runs in UTC, like the test providers) -------------------------------------------------------

/** `YYYY-MM-DD` for today + `days` in UTC. */
export function utcDate(days = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const instantAt = (date: string, hhmm: string) => `${date}T${hhmm}:00.000Z`;

/** The label the slot picker gives a day chip, e.g. "Tuesday, November 3". */
export function dayLabel(date: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

/** Picks a day in the slot picker (week view), paging forward if the day is in a later week. */
export async function pickDay(page: Page, date: string): Promise<void> {
  const chip = page.getByRole("button", { name: new RegExp(`^${dayLabel(date)}`) });
  // the chips render once the week's slots have loaded
  await expect(page.getByRole("group", { name: "Choose a day" })).toBeVisible();
  if (!(await chip.isVisible())) {
    await page.getByRole("button", { name: "Next week" }).first().click();
  }
  await chip.click();
}

/** Clicks the slot button for a time such as "9:00 AM". */
export async function pickTime(page: Page, label: string): Promise<void> {
  await page.getByRole("group", { name: "Available times" }).getByRole("button", { name: label, exact: true }).click();
}
