import assert from "node:assert/strict";
import { test } from "node:test";
import { Networks, type StellarToml } from "@stellar/stellar-sdk";
import { MAINNET_USDC, mainnetFit, TESTNET } from "../src/mainnet-anchors.ts";
import { external } from "../src/stellar.ts";

const USDC = `stellar:USDC:${MAINNET_USDC}`;

/** An anchor with everything Corridor needs, paying out Canadian dollars and euros. */
const ready = (): StellarToml.Api.StellarToml => ({
  NETWORK_PASSPHRASE: Networks.PUBLIC,
  CURRENCIES: [{ code: "USDC", issuer: MAINNET_USDC }],
  WEB_AUTH_ENDPOINT: "https://anchor.example/auth",
  SIGNING_KEY: "GCHLHDBOKG2JWMJQBTLSL5XG6NO7ESXI2TAQKZXCXWXB5WI2X6W233PR",
  ACCOUNTS: ["GBN4NNCDGJO4XW4KQU3CBIESUJWFVBUZPOKUZHT7W7WRB7CWOA7BXVQF"],
  TRANSFER_SERVER_SEP0024: "https://anchor.example/sep24",
  ANCHOR_QUOTE_SERVER: "https://anchor.example/sep38",
});
const withdraws = { withdraw: { USDC: { enabled: true } } };
const quotes = [USDC, "iso4217:CAD", "iso4217:EUR"];

test("an anchor with every piece is ready, and lists its currencies", () => {
  assert.deepEqual(mainnetFit(ready(), withdraws, quotes), {
    currencies: ["CAD", "EUR"],
    missing: [],
  });
});

test("each missing piece is named", () => {
  const cases: [string, Parameters<typeof mainnetFit>, RegExp][] = [
    [
      "testnet",
      [{ ...ready(), NETWORK_PASSPHRASE: Networks.TESTNET }, withdraws, quotes],
      /public/,
    ],
    ["own coin", [{ ...ready(), CURRENCIES: [{ code: "QCAD" }] }, withdraws, quotes], /Circle/],
    ["SEP-10", [{ ...ready(), WEB_AUTH_ENDPOINT: undefined }, withdraws, quotes], /SEP-10/],
    ["no key", [{ ...ready(), SIGNING_KEY: undefined }, withdraws, quotes], /SEP-10/],
    ["no account", [{ ...ready(), ACCOUNTS: [] }, withdraws, quotes], /ACCOUNTS/],
    [
      "no SEP-24",
      [{ ...ready(), TRANSFER_SERVER_SEP0024: undefined }, withdraws, quotes],
      /SEP-24/,
    ],
    ["USDC off", [ready(), { withdraw: { USDC: { enabled: false } } }, quotes], /withdraw USDC/],
    ["no SEP-38", [{ ...ready(), ANCHOR_QUOTE_SERVER: undefined }, withdraws, quotes], /SEP-38/],
    ["other USDC", [ready(), withdraws, ["iso4217:CAD"]], /quote Circle USDC/],
  ];
  for (const [name, args, reason] of cases) {
    const { missing } = mainnetFit(...args);
    assert.equal(missing.length, 1, name);
    assert.match(missing[0], reason, name);
  }
});

test("SEP-45 is not needed: SEP-10 with a memo per payee will do", () => {
  const toml = ready();
  delete toml.WEB_AUTH_FOR_CONTRACTS_ENDPOINT;
  assert.deepEqual(mainnetFit(toml, withdraws, quotes).missing, []);
});

test("--testnet checks against testnet USDC", () => {
  const usdc = `stellar:USDC:${external.usdcIssuer}`;
  const toml = {
    ...ready(),
    NETWORK_PASSPHRASE: Networks.TESTNET,
    CURRENCIES: [{ code: "USDC", issuer: external.usdcIssuer }],
  };
  assert.deepEqual(mainnetFit(toml, withdraws, [usdc, "iso4217:CAD"], TESTNET), {
    currencies: ["CAD"],
    missing: [],
  });
  assert.match(mainnetFit(toml, withdraws, quotes).missing.join(), /public network/);
});

test("without Circle USDC quotes, no currency counts", () => {
  assert.deepEqual(mainnetFit(ready(), withdraws, ["iso4217:CAD"]).currencies, []);
});
