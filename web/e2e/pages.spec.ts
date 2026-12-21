import { expect, test } from "@playwright/test";
import { deployment, expectAccessible, fakeService } from "./support.ts";

const landed = deployment.cashouts!.find((c) => c.outcome === "landed")!.request;
const held = deployment.cashouts!.find((c) => c.outcome === "held")!.request;
const refunded = deployment.cctp!.find((c) => c.outcome === "refunded")!.request;

const PAGES = [
  ["home", "/", "A real testnet payment"],
  ["receipt", `/r/${landed}`, "Received by the payee"],
  ["held receipt", `/r/${held}`, "Received by the payee"],
  ["closed checkout", `/pay/${refunded}`, "Payment request"],
  ["attack lab", "/lab", "Stopped by"],
  ["dashboard", "/app", "Your payment requests"],
  ["new request", "/app/new", "New payment request"],
  ["payouts", "/app/payouts", "Payouts"],
] as const;

for (const [name, path, text] of PAGES) {
  test(`${name} is accessible in both themes and fits a 320px screen`, async ({ page }) => {
    await fakeService(page);
    await page.goto(path);
    await expect(page.locator("main").getByText(text).first()).toBeVisible();
    await expectAccessible(page);
    await page.getByRole("button", { name: "Use the light theme" }).click();
    await expectAccessible(page);

    await page.setViewportSize({ width: 320, height: 640 });
    const overflow = await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return scrollWidth - clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

for (const id of ["0".repeat(64), "not-an-id"]) {
  test(`a wrong link (${id.slice(0, 9)}) says so, and that no money moved`, async ({ page }) => {
    await fakeService(page);
    await page.goto(`/pay/${id}`);
    await expect(page.getByText("This request does not exist")).toBeVisible();
    await expect(page.getByText("No funds moved")).toBeVisible();
  });
}
