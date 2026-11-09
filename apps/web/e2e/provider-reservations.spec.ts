import { expect, test } from "@playwright/test";
import { apiBook, instantAt, newConsumer, newProvider, utcDate } from "./helpers/api";
import { shiftReservation } from "./helpers/db";

test.describe("provider reservations", () => {
  test("no-show is offered once the reservation has started and marks it NO_SHOW", async ({ browser }) => {
    const { context: pctx, page, provider } = await newProvider(browser, { services: [{ title: "No-show cut", duration: 30 }] });
    const { context: cctx } = await newConsumer(browser, "Noah Noshow");
    const reservation = await apiBook(cctx, provider.slug, [provider.services[0].id], instantAt(utcDate(1), "09:00"));

    await page.goto("/dashboard/reservations");
    await page.getByRole("button", { name: "Actions for Noah Noshow" }).click();
    // not started yet: only Cancel is offered
    await expect(page.getByRole("menuitem", { name: "No-show" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // move the (future) window so it started 30 minutes ago and ends in 30 minutes
    shiftReservation(reservation.id, "-30 minutes", "30 minutes");
    await page.goto("/dashboard/reservations");
    // the list starts today (UTC); a window that began just before midnight is in yesterday
    await page.getByLabel("From").fill(utcDate(-1));
    await page.getByRole("button", { name: "Actions for Noah Noshow" }).click();
    await page.getByRole("menuitem", { name: "No-show" }).click();
    await expect(page.getByText("Marked as no-show")).toBeVisible();

    await page.getByRole("tab", { name: "No-show" }).click();
    await expect(page.getByText("Noah Noshow")).toBeVisible();
    await expect(page.getByText("No-show", { exact: true }).last()).toBeVisible();
    await cctx.close();
    await pctx.close();
  });
});
