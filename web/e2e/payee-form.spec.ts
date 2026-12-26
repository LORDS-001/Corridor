// A payout that waits for the payee to fill in the anchor's own form, as a real
// anchor's does. Needs a service run with CASHOUT_FORM=payee, and the app built
// against it:
//
//   CASHOUT_FORM=payee CASHOUT_SIGN_IN=sep10 PORT=8788 node service/src/main.ts
//   E2E_PAYEE_FORM=1 E2E_LIVE=1 VITE_SERVICE_URL=http://localhost:8788 \
//     npx playwright test payee-form -w web
//
// The payee signs for the form in the app. The test then fills in the test
// anchor's form with test details, as the payee would in the tab it opens.
import { expect, type Page, test } from "@playwright/test";
import { fillTestForm, TEST_ANCHOR } from "../../cli/src/anchor.ts";
import { addPasskeyDevice, expectAccessible } from "./support.ts";

test.skip(!process.env.E2E_PAYEE_FORM, "needs a service run with CASHOUT_FORM=payee");

async function request(payee: Page) {
  await payee.getByLabel("You want to land").fill("5.00");
  await expect(payee.getByText("The payer sends", { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await payee.getByRole("button", { name: "Create request" }).click();
  await payee.waitForURL(/\/app\/r\/[0-9a-f]{64}$/);
  return payee.url().split("/").at(-1)!;
}

async function pay(payer: Page, id: string) {
  await payer.goto(`/pay/${id}`);
  await payer.getByRole("button", { name: "Try it with a test wallet" }).click();
  const pay = payer.getByRole("button", { name: /^Pay .* USDC$/ });
  await expect(pay).toBeEnabled();
  await pay.click();
  // A new test wallet is empty, so it gets test USDC first.
  await payer.getByRole("button", { name: "Add test USDC to this wallet" }).click();
  await expect(payer.getByRole("button", { name: /test USDC/ })).toBeHidden();
  await pay.click();
  await expect(payer.getByRole("link", { name: "View the receipt" })).toBeVisible();
}

/** The payee signs for the form, fills it in, and the payout finishes. */
async function fillAndFinish(payee: Page, payer: Page) {
  await expect(payee.getByRole("heading", { name: "The anchor needs your details" })).toBeVisible({
    timeout: 120_000,
  });
  await expectAccessible(payee);
  // The payer sees the step, but never the form.
  await payer.goto(payee.url().replace("/app/r/", "/r/"));
  await expect(payer.getByText("Waiting for the payee").first()).toBeVisible();
  await expect(payer.getByRole("link", { name: "Open the anchor's form" })).toHaveCount(0);

  await payee.getByRole("button", { name: "Sign to get the form" }).click();
  const link = payee.getByRole("link", { name: "Open the anchor's form" });
  const form = await link.getAttribute("href");
  expect(form).toMatch(/^https:\/\/anchor-ref-ui-testanchor\.stellar\.org[/?]/);
  const sends = await payee
    .locator("dt", { hasText: "The payer sends" })
    .locator("+ dd")
    .innerText();
  await fillTestForm(TEST_ANCHOR, form!, sends.replace(/[^\d.]/g, ""));

  await expect(payee.getByText("Cashed out", { exact: true }).first()).toBeVisible({
    timeout: 150_000,
  });
}

test("a payee with a wallet signs for the anchor's form, and is paid out", async ({ browser }) => {
  test.setTimeout(420_000);
  const payee = await (await browser.newContext()).newPage();
  await payee.goto("/app/new");
  await payee.getByRole("button", { name: "Try it with a test wallet" }).click();
  await payee.getByRole("button", { name: "Create the account" }).click();
  const id = await request(payee);
  const payer = await (await browser.newContext()).newPage();
  await pay(payer, id);
  await payee.goto(`/app/r/${id}`);
  await fillAndFinish(payee, payer);
});

test("a payee with only a passkey signs for the form with it", async ({ browser }) => {
  test.setTimeout(420_000);
  const payee = await (await browser.newContext()).newPage();
  await addPasskeyDevice(payee);
  await payee.goto("/app/new");
  await payee.getByRole("button", { name: "Create an account with a passkey" }).click();
  const id = await request(payee);
  const payer = await (await browser.newContext()).newPage();
  await pay(payer, id);
  await payee.goto(`/app/r/${id}`);
  await fillAndFinish(payee, payer);
});
