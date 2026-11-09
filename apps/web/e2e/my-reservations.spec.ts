import { expect, test } from "@playwright/test";
import { apiBook, instantAt, newConsumer, newProvider, pickDay, pickTime, utcDate } from "./helpers/api";
import { runSweeper, shiftReservation } from "./helpers/db";

test.describe("my reservations", () => {
  test("cancelling inside the provider's cutoff shows the cutoff message and keeps the reservation", async ({ browser }) => {
    // cutoff of one week: a booking tomorrow can no longer be cancelled online
    const { context: pctx, provider } = await newProvider(browser, { cancellationCutoffMinutes: 7 * 24 * 60, services: [{ title: "Cutoff cut" }] });
    const { context, page } = await newConsumer(browser);
    await apiBook(context, provider.slug, [provider.services[0].id], instantAt(utcDate(1), "09:00"));

    await page.goto("/me/reservations");
    await expect(page.getByRole("tab", { name: "Upcoming (1)" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Cancel reservation" }).click();
    await expect(page.getByText("It is too late to cancel online. The provider's cancellation cutoff has passed.")).toBeVisible();
    // the dialog closes and the reservation is still upcoming
    await expect(page.getByRole("button", { name: "Cancel reservation" })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Upcoming (1)" })).toBeVisible();
    await expect(page.getByRole("article").getByText("Confirmed", { exact: true })).toBeVisible();
    await context.close();
    await pctx.close();
  });

  test("cancel without a cutoff moves the reservation to Past", async ({ browser }) => {
    const { context: pctx, provider } = await newProvider(browser, { services: [{ title: "Free cancel" }] });
    const { context, page } = await newConsumer(browser);
    await apiBook(context, provider.slug, [provider.services[0].id], instantAt(utcDate(1), "10:00"));
    await page.goto("/me/reservations");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Cancel reservation" }).click();
    await expect(page.getByText("Reservation cancelled")).toBeVisible();
    await expect(page.getByRole("tab", { name: "Upcoming (0)" })).toBeVisible();
    await page.getByRole("tab", { name: "Past (1)" }).click();
    await expect(page.getByRole("article").getByText("Cancelled", { exact: true })).toBeVisible();
    await context.close();
    await pctx.close();
  });

  test("reschedule to another time, then rate once it is completed; the rating shows on the provider page", async ({ browser }) => {
    const { context: pctx, provider } = await newProvider(browser, { services: [{ title: "Rated cut" }] });
    const { context, page } = await newConsumer(browser, "Rita Rater");
    await apiBook(context, provider.slug, [provider.services[0].id], instantAt(utcDate(1), "09:00"));

    await page.goto("/me/reservations");
    await page.getByRole("button", { name: "Reschedule" }).click();
    const dialog = page.getByRole("dialog");
    await pickDay(dialog.page(), utcDate(2));
    await pickTime(page, "10:30 AM");
    await expect(dialog).toContainText("New time");
    await dialog.getByRole("button", { name: "Move" }).click();
    await expect(page.getByText("Reservation moved")).toBeVisible();

    await expect(page.getByRole("tab", { name: "Upcoming (1)" })).toBeVisible();
    await expect(page.getByRole("article")).toContainText("10:30 AM");
    await page.getByRole("tab", { name: "Past (1)" }).click();
    await expect(page.getByRole("article").getByText("Cancelled", { exact: true })).toBeVisible();

    // complete the new reservation: shift its window into the past and run the sweeper functions
    const list = (await (await context.request.get("/api/me/reservations")).json()) as { id: string; status: string }[];
    const current = list.find((r) => r.status === "CONFIRMED")!;
    shiftReservation(current.id, "-3 hours", "-2 hours");
    runSweeper();

    await page.reload();
    await page.getByRole("tab", { name: /^Past/ }).click();
    await page.getByRole("button", { name: "Rate", exact: true }).click();
    await page.getByRole("dialog").getByRole("radio", { name: "5 stars" }).click();
    await page.getByLabel("Comment (optional)").fill("Lovely, thank you!");
    await page.getByRole("button", { name: "Submit rating" }).click();
    await expect(page.getByText("Thanks for your rating")).toBeVisible();
    await expect(page.getByText("You rated this")).toBeVisible();

    await page.goto(`/providers/${provider.slug}`);
    await expect(page.getByText("5.0")).toBeVisible();
    await expect(page.getByText("(1 rating)")).toBeVisible();
    await expect(page.getByText("Lovely, thank you!")).toBeVisible();
    await context.close();
    await pctx.close();
  });
});
