import { expect, test, type Page } from "@playwright/test";
import { PASSWORD, apiOnboardConsumer, apiOnboardProvider, uid } from "./helpers/api";

async function signUpViaUi(page: Page, name: string, email: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
}

test.describe("sign-up, onboarding and guards", () => {
  test("a new account becomes a Provider, lands on the dashboard and can sign out", async ({ page }) => {
    const slug = `prov-${uid()}`;
    await signUpViaUi(page, "Pat Provider", `${uid()}@e2e.test`);

    await page.getByRole("button", { name: /I offer services/ }).click();
    // an invalid slug is rejected inline
    await page.getByLabel("Slug").fill("A");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(/Use 3-40 characters/)).toBeVisible();
    await page.getByLabel("Slug").fill(slug);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);

    // a Provider cannot open Consumer pages, nor onboarding again
    await page.goto("/me/reservations");
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto("/onboarding");
    await expect(page).toHaveURL(/\/dashboard$/);

    await signOut(page);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fdashboard$/);
  });

  test("a new account becomes a Consumer and is kept out of the dashboard", async ({ page }) => {
    await signUpViaUi(page, "Casey Consumer", `${uid()}@e2e.test`);
    await page.getByRole("button", { name: /I want to book/ }).click();
    await page.getByRole("button", { name: "Continue as a Consumer" }).click();
    await expect(page).toHaveURL(/\/providers$/);

    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/providers$/);
    await page.goto("/me/reservations");
    await expect(page).toHaveURL(/\/me\/reservations$/);
    await expect(page.getByRole("tab", { name: /Upcoming/ })).toBeVisible();

    await signOut(page);
    await page.goto("/me/reservations");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fme%2Freservations$/);
  });

  test("signing in with a wrong password fails; the right one honours ?next=", async ({ browser, page }) => {
    const ctx = await browser.newContext();
    const provider = await apiOnboardProvider(ctx, { services: [{ title: "Massage" }] });
    await ctx.close();

    await page.goto("/sign-in?next=%2Fdashboard%2Fservices");
    await page.getByLabel("Email").fill(provider.email);
    await page.getByLabel("Password").fill("wrong-password-1");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("Invalid email or password")).toBeVisible();

    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/dashboard\/services$/);
    await expect(page.getByText("Massage")).toBeVisible();
  });

  test("an off-site ?next= is ignored after sign-in", async ({ browser, page }) => {
    const ctx = await browser.newContext();
    const consumer = await apiOnboardConsumer(ctx);
    await ctx.close();
    await page.goto("/sign-in?next=%2F%09%2Fevil.example%2Fx");
    await page.getByLabel("Email").fill(consumer.email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/providers$/);
    expect(new URL(page.url()).origin).toBe(new URL(test.info().project.use.baseURL ?? page.url()).origin);
  });
});
