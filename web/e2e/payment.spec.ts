import { expect, test } from "@playwright/test";
import { expectAccessible, fakeService, live } from "./support.ts";

test("create, share, pay and read the receipt, live on testnet", async ({ browser }) => {
  // The payee asks for 5 USD.
  const payee = await (await browser.newContext()).newPage();
  await fakeService(payee);
  await payee.goto("/app/new");
  await payee.getByRole("button", { name: "Try it with a test wallet" }).click();
  await payee.getByRole("button", { name: "Create the account" }).click();
  await payee.getByLabel("You want to land").fill("5.00");
  await expect(payee.getByLabel("Never pay out less than")).toHaveValue("4.95");
  await expect(payee.getByText("The payer sends", { exact: true })).toBeVisible();
  await expectAccessible(payee);
  await payee.getByRole("button", { name: "Create request" }).click();
  await payee.waitForURL(/\/app\/r\/[0-9a-f]{64}$/);
  const id = payee.url().split("/").at(-1)!;
  await expect(payee.getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
  await expectAccessible(payee);

  // The payer opens the link in another browser, on a small phone.
  const phone = { viewport: { width: 320, height: 640 } };
  const payer = await (await browser.newContext(phone)).newPage();
  await fakeService(payer);
  await payer.goto(`/pay/${id}`);
  await payer.getByRole("button", { name: "Try it with a test wallet" }).click();
  const pay = payer.getByRole("button", { name: /^Pay .* USDC$/ });
  await expect(pay).toBeEnabled();
  await expectAccessible(payer);
  await pay.click();
  // An empty wallet gets a way forward, not a dead end.
  await payer.getByRole("button", { name: "Add test USDC to this wallet" }).click();
  await expect(payer.getByRole("button", { name: /test USDC/ })).toBeHidden();
  await pay.click();
  await payer.getByRole("link", { name: "View the receipt" }).click();
  await expect(payer.getByText("Received by the payee")).toBeVisible();
  await expectAccessible(payer);

  // The payee's page follows along by itself.
  await expect(payee.getByText(live ? "Cashed out" : "Paid", { exact: true }).first()).toBeVisible({
    timeout: 120_000,
  });
  await payee.goto("/app");
  await expect(payee.locator(`a[href="/app/r/${id}"]`)).toBeVisible();
  await expectAccessible(payee);
});
