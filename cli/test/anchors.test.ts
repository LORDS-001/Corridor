import assert from "node:assert/strict";
import { test } from "node:test";
import { Networks } from "@stellar/stellar-sdk";
import { HOME } from "../src/anchor.ts";
import { anchorDirectory, type Published, rank, unsuitable } from "../src/anchors.ts";
import { external } from "../src/stellar.ts";

const USDC = `stellar:USDC:${external.usdcIssuer}`;

/** What SDF's test anchor publishes, in the parts Corridor reads. */
const testAnchor = (): Published => ({
  toml: {
    NETWORK_PASSPHRASE: Networks.TESTNET,
    CURRENCIES: [{ code: "USDC", issuer: external.usdcIssuer }],
    ANCHOR_QUOTE_SERVER: `https://${HOME}/sep38`,
    WEB_AUTH_FOR_CONTRACTS_ENDPOINT: `https://${HOME}/sep45/auth`,
    WEB_AUTH_CONTRACT_ID: external.testAnchorWebAuth,
    TRANSFER_SERVER_SEP0024: `https://${HOME}/sep24`,
  },
  quotes: [USDC, "iso4217:USD"],
});

test("the test anchor can be used", () => {
  assert.equal(unsuitable(HOME, testAnchor(), "USD"), undefined);
});

test("each missing piece rules an anchor out, with the reason", () => {
  const cases: [string, (p: Published) => void, RegExp][] = [
    ["mainnet", (p) => (p.toml.NETWORK_PASSPHRASE = Networks.PUBLIC), /not on testnet/],
    [
      "its own USDC",
      (p) =>
        (p.toml.CURRENCIES = [
          { code: "USDC", issuer: "GDQOE23CFSUMSVQK4Y5JHPPYK73VYCNHZHA7ENKCV37P6SUEO6XQBKPP" },
        ]),
      /another USDC/,
    ],
    ["no quotes", (p) => delete p.toml.ANCHOR_QUOTE_SERVER, /no firm quotes/],
    ["no dollars", (p) => (p.quotes = [USDC, "iso4217:CAD"]), /does not quote USDC to USD/],
    ["no sign-in", (p) => delete p.toml.WEB_AUTH_FOR_CONTRACTS_ENDPOINT, /no sign-in/],
    ["another contract", (p) => (p.toml.WEB_AUTH_CONTRACT_ID = "CXYZ"), /no sign-in/],
    ["no SEP-24", (p) => delete p.toml.TRANSFER_SERVER_SEP0024, /SEP-24/],
  ];
  for (const [name, change, reason] of cases) {
    const published = testAnchor();
    change(published);
    assert.match(unsuitable(HOME, published, "USD") ?? "usable", reason, name);
  }
  // Another anchor must say where withdrawals are paid.
  assert.match(unsuitable("other.example", testAnchor(), "USD") ?? "", /no account/);
});

test("an anchor with SEP-10 and no SEP-45 can be used, its form filled in by the payee", () => {
  const published = testAnchor();
  delete published.toml.WEB_AUTH_FOR_CONTRACTS_ENDPOINT;
  published.toml.WEB_AUTH_ENDPOINT = "https://other.example/auth";
  published.toml.SIGNING_KEY = "GCHLHDBOKG2JWMJQBTLSL5XG6NO7ESXI2TAQKZXCXWXB5WI2X6W233PR";
  published.toml.ACCOUNTS = [external.testAnchorAccount];
  assert.equal(unsuitable("other.example", published, "USD"), undefined);
});

test("quotes rank by the USDC it takes to land the amount, unusable anchors last", () => {
  const ranked = rank([
    { anchor: "no", unavailable: "it takes another USDC, not Circle's" },
    { anchor: "dear", usdc: "52000000", fee: "0.2" },
    { anchor: "cheap", usdc: "51000000", fee: "0.1" },
    { anchor: "broken", usdc: "1", unavailable: "down" },
  ]);
  assert.deepEqual(
    ranked.map((o) => o.anchor),
    ["cheap", "dear", "no", "broken"],
  );
});

test("each anchor is read once until the cache runs out", async () => {
  let reads = 0;
  const directory = anchorDirectory(async () => {
    reads++;
    return "its stellar.toml did not load";
  }, 50);
  await Promise.all([directory("a"), directory("a")]);
  assert.equal(reads, 1);
  await new Promise((resolve) => setTimeout(resolve, 60));
  await directory("a");
  assert.equal(reads, 2);
});
