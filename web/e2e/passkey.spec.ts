import { expect, test } from "@playwright/test";
import { addPasskeyDevice, expectAccessible, sponsorPasskeys } from "./support.ts";

test("a payee with only a passkey creates and cancels a request, live on testnet", async ({
  page,
}) => {
  await sponsorPasskeys(page);
  await addPasskeyDevice(page);
  await page.goto("/app/new");
  await expectAccessible(page);
  await page.getByRole("button", { name: "Create an account with a passkey" }).click();

  // The account is ready: there is no wallet to fund and no set-up step.
  await page.getByLabel("You want to land").fill("5.00");
  await expect(page.getByText("The payer sends", { exact: true })).toBeVisible();
  await expect(page.getByText("Passkey", { exact: true })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Create request" }).click();
  await page.waitForURL(/\/app\/r\/[0-9a-f]{64}$/);
  const id = page.url().split("/").at(-1)!;

  // Signing in again needs only the passkey. The ledger knows the rest.
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/app");
  await page.getByRole("button", { name: "I already have a passkey" }).click();
  await page.locator(`a[href="/app/r/${id}"]`).click();
  await page.getByRole("button", { name: "Cancel this request" }).click();
  await expect(page.getByText("Cancelled", { exact: true }).first()).toBeVisible();

  // The address shown is the payout account itself, so it is no place to withdraw to.
  await page.goto("/app/payouts");
  await expect(page.getByLabel("Send to")).toHaveValue("");
  await expectAccessible(page);
});
