import { expect, test } from "@playwright/test";
import { newProvider, utcDate } from "./helpers/api";

test.describe("provider setup", () => {
  test("settings: save, validation and persistence", async ({ browser }) => {
    const { context, page } = await newProvider(browser, { hours: false, services: [] });
    await page.goto("/dashboard/settings");
    await page.getByLabel("About you").fill("Friendly studio in the old town.");
    await page.getByLabel("Cancellation cutoff (minutes)").fill("90");
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect(page.getByText("Settings saved")).toBeVisible();

    await page.reload();
    await expect(page.getByLabel("About you")).toHaveValue("Friendly studio in the old town.");
    await expect(page.getByLabel("Cancellation cutoff (minutes)")).toHaveValue("90");

    await page.getByLabel("Cancellation cutoff (minutes)").fill("-5");
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect(page.getByText("Cannot be negative")).toBeVisible();
    await context.close();
  });

  test("services: create, edit, archive", async ({ browser }) => {
    const { context, page } = await newProvider(browser, { hours: false, services: [] });
    await page.goto("/dashboard/services");
    await expect(page.getByText("No services yet")).toBeVisible();

    await page.getByRole("button", { name: "New service" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Title").fill("Cut and style");
    await dialog.getByLabel("Price").fill("35.50");
    await dialog.getByLabel("Duration (minutes)").fill("45");
    await dialog.getByLabel("Buffer after (minutes)").fill("15");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Service created")).toBeVisible();
    const row = page.getByRole("listitem").filter({ hasText: "Cut and style" });
    await expect(row).toContainText("45 min + 15 min buffer");
    await expect(row).toContainText("€35.50");

    await page.getByRole("button", { name: "Actions for Cut and style" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await dialog.getByLabel("Title").fill("Cut and finish");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Service updated")).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "Cut and finish" })).toBeVisible();

    await page.getByRole("button", { name: "Actions for Cut and finish" }).click();
    await page.getByRole("menuitem", { name: "Archive" }).click();
    await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Archive" }).click();
    await expect(page.getByText('Archived "Cut and finish"')).toBeVisible();
    await expect(page.getByText("No services yet")).toBeVisible();

    await page.getByRole("button", { name: "Archived" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Cut and finish" })).toContainText("Archived");
    await context.close();
  });

  test("schedule: open a day, copy it to other days, save and reload", async ({ browser }) => {
    const { context, page } = await newProvider(browser, { hours: false, services: [] });
    await page.goto("/dashboard/schedule");

    await page.getByRole("switch", { name: "Monday is open" }).click();
    await page.getByLabel("Monday interval 1 start").fill("08:30");
    await page.getByLabel("Monday interval 1 end").fill("16:00");

    // an interval that ends before it starts blocks saving
    await page.getByLabel("Monday interval 1 end").fill("07:00");
    await expect(page.getByText("Each interval must start before it ends.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save schedule" })).toBeDisabled();
    await page.getByLabel("Monday interval 1 end").fill("16:00");

    await page.getByRole("button", { name: "More for Monday" }).click();
    await page.getByRole("menuitem", { name: "Copy to..." }).click();
    await page.getByRole("checkbox", { name: "Tuesday" }).click();
    await page.getByRole("checkbox", { name: "Wednesday" }).click();
    await page.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(page.getByLabel("Tuesday interval 1 start")).toHaveValue("08:30");

    await page.getByRole("button", { name: "Save schedule" }).click();
    await expect(page.getByText("Schedule saved")).toBeVisible();

    await page.reload();
    await expect(page.getByLabel("Wednesday interval 1 end")).toHaveValue("16:00");
    await expect(page.getByRole("switch", { name: "Thursday is open" })).not.toBeChecked();
    await context.close();
  });

  test("time off: a blackout removes today's slots, removing it brings them back", async ({ browser }) => {
    const { context, page, provider } = await newProvider(browser, { hours: { start: "00:00", end: "23:59" }, services: [{ title: "Quick", duration: 30 }] });
    // today may have no slots left late in the UTC day, so check tomorrow
    const target = utcDate(1);
    const slotsOn = async () => {
      const res = await page.request.get(`/api/providers/${provider.slug}/slots?serviceIds=${provider.services[0].id}&from=${target}&to=${target}&tz=UTC`);
      return ((await res.json()) as { slots: unknown[] }).slots.length;
    };
    expect(await slotsOn()).toBeGreaterThan(0);

    await page.goto("/dashboard/exceptions");
    await page.getByRole("button", { name: "Add time off" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("gridcell").or(dialog.getByRole("button")).filter({ hasText: new RegExp(`^${Number(target.slice(8))}$`) }).first().click();
    await dialog.getByLabel("Reason (optional)").fill("Public holiday");
    await dialog.getByRole("button", { name: "Add time off" }).click();
    await expect(page.getByText("Time off added")).toBeVisible();
    await expect(page.getByText("Public holiday")).toBeVisible();
    // the dialog starts on today; clicking tomorrow extends the range to "today to tomorrow"
    await expect(page.getByRole("listitem").filter({ hasText: "Public holiday" })).toContainText(" to ");
    expect(await slotsOn()).toBe(0);

    await page.getByRole("button", { name: "Time off actions" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Remove" }).click();
    await expect(page.getByText("Time off removed")).toBeVisible();
    expect(await slotsOn()).toBeGreaterThan(0);
    await context.close();
  });
});
