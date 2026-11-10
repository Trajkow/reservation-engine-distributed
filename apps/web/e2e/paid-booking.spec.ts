import { expect, test, type Page } from "@playwright/test";
import { apiBook, instantAt, newConsumer, newProvider, pickDay, pickTime, utcDate } from "./helpers/api";

const CARD_OK = "4242 4242 4242 4242";
const CARD_DECLINED = "4000 0000 0000 0002";

/** Fills MockPay's card form (any future expiry, any CVC) and submits it. */
async function payOnMockPay(page: Page, card: string) {
  await page.waitForURL(/\/checkout\/cs_/);
  await page.getByLabel("Card number").fill(card);
  await page.getByLabel("Expiry (MM/YY)").fill("12/40");
  await page.getByLabel("CVC").fill("123");
  await page.getByRole("button", { name: /^Pay \d/ }).click();
}

// Distributed-only flows: PAY_UPFRONT hold -> payment saga -> MockPay checkout (card form) -> reservation confirmed / cancelled.
test.describe("paid booking", () => {
  test("book, Pay now, pay on MockPay -> CONFIRMED; the provider never gets a Confirm button", async ({ browser }) => {
    const { context: pctx, page: ppage, provider } = await newProvider(browser, {
      services: [{ title: "Paid cut", price: "20.00", paymentMode: "PAY_UPFRONT" }],
    });
    const { context, page } = await newConsumer(browser, "Pia Payer");

    await page.goto(`/providers/${provider.slug}`);
    await page.locator("label", { hasText: "Paid cut" }).getByRole("checkbox").click();
    await pickDay(page, utcDate(1));
    await pickTime(page, "9:00 AM");
    await page.getByRole("button", { name: "Book", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Booked" })).toBeVisible();
    await expect(page.getByText(/Pay before/)).toBeVisible();

    await page.goto("/me/reservations");
    const card = page.getByRole("article");
    await expect(card.getByText("Pending", { exact: true })).toBeVisible();
    await expect(card).toContainText("Amount due");
    // the payment is created by the saga a moment after the hold
    await card.getByRole("button", { name: "Pay now" }).click();

    // MockPay checkout page (its own service on :3060): fill the card form, then back to the reservations page
    await payOnMockPay(page, CARD_OK);
    await page.waitForURL(/\/me\/reservations/);
    await expect(page.getByText("Payment received. Confirming your reservation…")).toBeVisible();
    await expect(page.getByRole("article").getByText("Confirmed", { exact: true })).toBeVisible();

    // provider side: confirmed by the payment
    await ppage.goto("/dashboard/reservations");
    await expect(ppage.getByText("Confirmed", { exact: true }).first()).toBeVisible();
    await context.close();
    await pctx.close();
  });

  test("pending upfront row shows awaiting payment and no Confirm button for the provider", async ({ browser }) => {
    const { context: pctx, page: ppage, provider } = await newProvider(browser, {
      services: [{ title: "Unpaid cut", paymentMode: "PAY_UPFRONT" }],
    });
    const { context } = await newConsumer(browser);
    await apiBook(context, provider.slug, [provider.services[0].id], instantAt(utcDate(1), "09:00"));

    await ppage.goto("/dashboard/reservations");
    await expect(ppage.getByText(/Awaiting payment until/)).toBeVisible();
    await expect(ppage.getByRole("button", { name: "Confirm", exact: true })).toHaveCount(0);
    await context.close();
    await pctx.close();
  });

  test("declining the payment cancels the reservation and frees the slot", async ({ browser }) => {
    const { context: pctx, provider } = await newProvider(browser, {
      services: [{ title: "Declined cut", paymentMode: "PAY_UPFRONT" }],
    });
    const { context, page } = await newConsumer(browser, "Dan Decliner");

    await page.goto(`/providers/${provider.slug}`);
    await page.locator("label", { hasText: "Declined cut" }).getByRole("checkbox").click();
    await pickDay(page, utcDate(1));
    await pickTime(page, "10:00 AM");
    await page.getByRole("button", { name: "Book", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Booked" })).toBeVisible();

    await page.goto("/me/reservations");
    await page.getByRole("button", { name: "Pay now" }).click();
    await payOnMockPay(page, CARD_DECLINED);
    await page.waitForURL(/\/me\/reservations/);
    await expect(page.getByText("Payment declined")).toBeVisible();

    // payment.failed -> reservation CANCELLED (polling picks it up)
    await expect(page.getByRole("tab", { name: "Upcoming (0)" })).toBeVisible();
    await page.getByRole("tab", { name: "Past (1)" }).click();
    await expect(page.getByRole("article").getByText("Cancelled", { exact: true })).toBeVisible();

    // the slot is free again
    await page.goto(`/providers/${provider.slug}`);
    await page.locator("label", { hasText: "Declined cut" }).getByRole("checkbox").click();
    await pickDay(page, utcDate(1));
    await expect(page.getByRole("group", { name: "Available times" }).getByRole("button", { name: "10:00 AM", exact: true })).toBeVisible();
    await context.close();
    await pctx.close();
  });
});
