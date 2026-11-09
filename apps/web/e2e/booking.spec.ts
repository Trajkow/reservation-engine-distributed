import { expect, test, type Page } from "@playwright/test";
import { newConsumer, newProvider, pickDay, pickTime, utcDate } from "./helpers/api";

const tomorrow = () => utcDate(1);

/** Opens the provider page and ticks the services with these titles. */
async function chooseServices(page: Page, slug: string, titles: string[]) {
  await page.goto(`/providers/${slug}`);
  for (const title of titles) {
    await page.locator("label", { hasText: title }).getByRole("checkbox").click();
  }
}

async function bookOnPage(page: Page, slug: string, titles: string[], time: string) {
  await chooseServices(page, slug, titles);
  await pickDay(page, tomorrow());
  await pickTime(page, time);
}

const bookButton = (page: Page) => page.getByRole("button", { name: "Book", exact: true });

test.describe("booking", () => {
  test("several services at once: slots follow the total duration and the price is the sum", async ({ browser }) => {
    const { context: pctx, provider } = await newProvider(browser, {
      services: [
        { title: "Alpha cut", price: "20.00", duration: 30 },
        { title: "Beta colour", price: "15.50", duration: 45 },
      ],
    });
    const { context, page } = await newConsumer(browser);

    await chooseServices(page, provider.slug, ["Alpha cut"]);
    await pickDay(page, tomorrow());
    const times = page.getByRole("group", { name: "Available times" });
    // 09:00-12:00 with a 30 minute service: the last start is 11:30
    await expect(times.getByRole("button", { name: "11:30 AM", exact: true })).toBeVisible();

    await page.locator("label", { hasText: "Beta colour" }).getByRole("checkbox").click();
    await pickDay(page, tomorrow());
    // 75 minutes in total: the last start is 10:45 and 11:00 is gone
    await expect(times.getByRole("button", { name: "10:45 AM", exact: true })).toBeVisible();
    await expect(times.getByRole("button", { name: "11:00 AM", exact: true })).toHaveCount(0);

    await times.getByRole("button", { name: "10:00 AM", exact: true }).click();
    const bar = page.getByRole("button", { name: "Show booking details" });
    await expect(bar).toContainText("Alpha cut, Beta colour");
    await expect(bar).toContainText("75 min");
    await expect(bar).toContainText("€35.50");

    await bookButton(page).click();
    await expect(page.getByRole("heading", { name: "Booked" })).toBeVisible();
    await expect(page.getByText("Your reservation is confirmed.")).toBeVisible();

    await page.goto("/me/reservations");
    const card = page.getByRole("article");
    await expect(card).toContainText("10:00 AM");
    await expect(card).toContainText("11:15 AM");
    await expect(card).toContainText("Alpha cut, Beta colour");
    await expect(card).toContainText("€35.50");
    await context.close();
    await pctx.close();
  });

  test("auto-confirm off: the Consumer sees a pending hold, the Provider confirms, the status updates", async ({ browser }) => {
    const { context: pctx, page: ppage, provider } = await newProvider(browser, { autoConfirm: false, services: [{ title: "Consult", duration: 30 }] });
    const { context, page, account } = await newConsumer(browser, "Pending Pat");

    await bookOnPage(page, provider.slug, ["Consult"], "9:30 AM");
    await bookButton(page).click();
    await expect(page.getByRole("heading", { name: "Booked" })).toBeVisible();
    await expect(page.getByText("Pending", { exact: true })).toBeVisible();
    await expect(page.getByText(/Awaiting confirmation from the provider until/)).toBeVisible();

    await page.goto("/me/reservations");
    await expect(page.getByText(/Awaiting confirmation until/)).toBeVisible();
    await expect(page.getByRole("article").getByText("Pending", { exact: true })).toBeVisible();

    await ppage.goto("/dashboard/reservations?status=PENDING");
    await expect(ppage.getByText(/Hold until/)).toBeVisible();
    await ppage.getByRole("button", { name: `Actions for Pending Pat` }).click();
    await ppage.getByRole("menuitem", { name: "Confirm" }).click();
    await expect(ppage.getByText("Reservation confirmed")).toBeVisible();

    await page.reload();
    await expect(page.getByRole("article").getByText("Confirmed", { exact: true })).toBeVisible();
    await expect(page.getByText(/Awaiting confirmation until/)).toHaveCount(0);
    void account;
    await context.close();
    await pctx.close();
  });

  test("two Consumers race for the same slot: one books, the other is told it is gone", async ({ browser }) => {
    test.skip(test.info().project.name !== "desktop", "one race run is enough");
    const { context: pctx, page: ppage, provider } = await newProvider(browser, { services: [{ title: "Race cut", duration: 60 }] });
    const a = await newConsumer(browser, "Racer One");
    const b = await newConsumer(browser, "Racer Two");

    await Promise.all([bookOnPage(a.page, provider.slug, ["Race cut"], "10:00 AM"), bookOnPage(b.page, provider.slug, ["Race cut"], "10:00 AM")]);
    await Promise.all([bookButton(a.page).click(), bookButton(b.page).click()]);

    const outcome = async (page: Page) => {
      const booked = page.getByRole("heading", { name: "Booked" });
      await expect(booked.or(page.getByText(/no longer available|just booked that time/))).toBeVisible();
      return booked.isVisible();
    };
    const results = await Promise.all([outcome(a.page), outcome(b.page)]);
    expect(results.filter(Boolean)).toHaveLength(1);

    // the loser's stale selection is cleared and the slot list was refreshed without the taken time
    const loser = results[0] ? b.page : a.page;
    await expect(loser.getByRole("button", { name: "Show booking details" })).toHaveCount(0);
    await expect(loser.getByRole("group", { name: "Available times" }).getByRole("button", { name: "10:00 AM", exact: true })).toHaveCount(0);

    // exactly one reservation exists for the slot
    const day = tomorrow();
    const res = await ppage.request.get(`/api/provider/reservations?from=${day}T00:00:00.000Z&to=${utcDate(2)}T00:00:00.000Z`);
    const rows = (await res.json()) as { status: string }[];
    expect(rows.filter((r) => r.status === "CONFIRMED")).toHaveLength(1);

    await Promise.all([a.context.close(), b.context.close(), pctx.close()]);
  });
});
