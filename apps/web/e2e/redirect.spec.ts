import { expect, test } from "@playwright/test";
import { safeNext } from "../features/account/routes";

// Pure function, no browser: `?next=` must only ever resolve to a path on this site.
test.describe("safeNext", () => {
  test("keeps same-site paths", () => {
    for (const ok of ["/", "/dashboard", "/providers/mila-studio?x=1#top", "/me/reservations"]) {
      expect(safeNext(ok), ok).toBe(ok);
    }
  });

  test("rejects anything that could leave the site", () => {
    const bad = [
      null,
      undefined,
      "",
      "dashboard",
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r/evil.example",
      "/\u0000/evil.example",
      "/ok\\..\\evil",
      "javascript:alert(1)",
    ];
    for (const value of bad) expect(safeNext(value as string | null | undefined), JSON.stringify(value)).toBeNull();
  });
});
