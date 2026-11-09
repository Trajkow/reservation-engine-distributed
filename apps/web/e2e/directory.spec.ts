import { expect, test } from "@playwright/test";
import { apiOnboardProvider, uid } from "./helpers/api";

test.describe("directory", () => {
  test("search narrows the list and paging walks through more than one page", async ({ browser, page }) => {
    const tag = `dir${uid()}`;
    const ctxs = [];
    // page size is 12: create 13 matching Providers (+ one that must not match)
    for (let i = 1; i <= 13; i++) {
      const ctx = await browser.newContext();
      await apiOnboardProvider(ctx, { name: `${tag} Studio ${String(i).padStart(2, "0")}`, slug: `${tag}-s${String(i).padStart(2, "0")}`, services: [], hours: false });
      ctxs.push(ctx);
    }
    const other = await browser.newContext();
    await apiOnboardProvider(other, { name: "Unrelated Clinic", slug: `zz-${uid()}`, services: [], hours: false });
    ctxs.push(other);

    await page.goto("/providers");
    await page.getByLabel("Search providers").fill(tag);
    const links = page.getByRole("list").getByRole("link", { name: new RegExp(tag) });
    await expect(links).toHaveCount(12);
    await expect(page.getByText("Page 1 of 2")).toBeVisible();
    await expect(page.getByRole("link", { name: /Unrelated Clinic/ })).toHaveCount(0);

    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
    await expect(links).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Next", exact: true })).toBeDisabled();

    await page.getByRole("button", { name: "Previous", exact: true }).click();
    await expect(links).toHaveCount(12);

    // searching again returns to page 1, and a miss shows the empty state
    await page.getByLabel("Search providers").fill(`${tag}-s07`);
    await expect(links).toHaveCount(1);
    await page.getByLabel("Search providers").fill(`nothing-${uid()}`);
    await expect(page.getByText("No providers match your search")).toBeVisible();

    await page.getByLabel("Search providers").fill(`${tag}-s07`);
    await page.getByRole("link", { name: new RegExp(`${tag} Studio 07`) }).click();
    await expect(page).toHaveURL(new RegExp(`/providers/${tag}-s07$`));
    await expect(page.getByRole("heading", { name: new RegExp(`${tag} Studio 07`) })).toBeVisible();
    await Promise.all(ctxs.map((c) => c.close()));
  });
});
