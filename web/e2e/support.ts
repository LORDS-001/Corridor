import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";
import deployment from "../../deployments.json" with { type: "json" };
import { Corridor, fromHex } from "../../sdk/src/index.ts";
import { Sponsor } from "../../service/src/sponsor.ts";

export { deployment };

/** With E2E_LIVE=1 the tests use the real service, and so the real test anchor. */
export const live = !!process.env.E2E_LIVE;

/**
 * Answers for the quote service. The service signs with a key that CI does not
 * have, so CI fakes the anchor's quote. Everything on Stellar stays real.
 */
export async function fakeService(page: Page, sponsor = "") {
  if (live) return;
  await page.route("**/v1/quotes?*", (route) => {
    const cents = Number(new URL(route.request().url()).searchParams.get("amount"));
    return route.fulfill({
      json: {
        id: "e2e",
        hash: "e2".repeat(32),
        anchor: {
          name: "testanchor.stellar.org",
          account: deployment.external.testAnchorAccount,
          simulated: true,
        },
        fiat: "USD",
        fiatAmount: cents,
        usdc: String(Math.ceil((cents / 100) * 1.05 * 1e7) + 1e7),
        fee: "1.00",
        rate: 0.8,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    });
  });
  await page.route("**/v1/config", (route) =>
    route.fulfill({
      json: {
        router: deployment.contracts.router.id,
        cashoutKey: deployment.cashoutKey,
        sponsor,
      },
    }),
  );
  await page.route("**/v1/requests/**", (route) => route.fulfill({ json: {} }));
}

/** The service's real sponsor, on a new test account, for payees with a passkey. */
export async function sponsorPasskeys(page: Page) {
  if (live) return;
  const corridor = new Corridor({ deployment });
  const key = Keypair.random();
  await corridor.network.server.fundAddress(key.publicKey());
  await fakeService(page, key.publicKey());
  const sponsor = new Sponsor(corridor, key, deployment.cashoutKey);
  await page.route("**/v1/accounts", async (route) => {
    const { credential_id: id, public_key: publicKey } = route.request().postDataJSON();
    const json = await sponsor.createAccount(fromHex(id), fromHex(publicKey));
    return route.fulfill({ json });
  });
  await page.route("**/v1/sponsor", async (route) =>
    route.fulfill({ json: await sponsor.sponsor(route.request().postDataJSON().xdr) }),
  );
}

/** Gives the page a device that makes passkeys and always recognises its owner. */
export async function addPasskeyDevice(page: Page) {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("WebAuthn.enable");
  await devtools.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

/** Fails on any WCAG 2.2 AA problem axe can find. */
export async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const found = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`);
  expect(found).toEqual([]);
}
