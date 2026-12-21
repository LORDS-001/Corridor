import { fromHex, NotEnough, type PaymentOption, type PaymentRequest } from "@corridor/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { useState } from "react";
import { Link } from "wouter";
import { ConnectWallet, useTitle } from "../components/layout.tsx";
import { SettlementRoute } from "../components/settlement.tsx";
import {
  AddressTag,
  Button,
  ErrorNote,
  Landed,
  Note,
  Skeleton,
  TxLink,
} from "../components/ui.tsx";
import { corridor, deployment } from "../lib/corridor.ts";
import { fiat, timeLeft, units } from "../lib/format.ts";
import { useLoad, useNow, useRequest } from "../lib/hooks.ts";
import { CHAINS } from "../lib/legs.ts";
import { acceptUsdc, getTestMoney, useWallet } from "../lib/wallet.tsx";

const keyOf = (o: PaymentOption) => `${o.chain}:${o.coin}`;
const amountOf = (o: PaymentOption) => `${units(o.amount, o.decimals)} ${o.coin}`;
const isTestCoin = (coin: string) => Object.hasOwn(deployment.coins, coin);

function Countdown({ until }: { until: Date }) {
  const now = useNow();
  return <span className="num">{timeLeft(until, now)}</span>;
}

function Options(props: {
  options: PaymentOption[];
  selected?: PaymentOption;
  onSelect(option: PaymentOption): void;
}) {
  return (
    <fieldset className="options">
      <legend>Pay with</legend>
      {props.options.map((o) => (
        <label key={keyOf(o)} className="option">
          <input
            type="radio"
            name="option"
            checked={props.selected === o}
            onChange={() => props.onSelect(o)}
          />
          <span className="grow">
            {o.coin}
            <span className="small muted">
              {" "}
              on {CHAINS[o.chain].name}
              {isTestCoin(o.coin) && ", our test coin"}
            </span>
          </span>
          <span className="num small">{units(o.amount, o.decimals)}</span>
        </label>
      ))}
    </fieldset>
  );
}

function StellarPayment({ request, option }: { request: PaymentRequest; option: PaymentOption }) {
  const wallet = useWallet();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<unknown>();
  const run = async (label: string, work: () => Promise<unknown>) => {
    setBusy(label);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(undefined);
    }
  };
  const { address } = wallet;
  if (!address) return <ConnectWallet />;
  const pay = async () => {
    // Prices move, so take the amount fresh.
    const amount = await corridor.coinAmount(option.contract, request.usdcRequired);
    await wallet.send(await corridor.pay(address, request, option.contract, amount));
  };
  return (
    <div className="stack">
      <Button
        kind="primary"
        large
        full
        disabled={!!busy}
        busy={busy === "pay" && "Paying"}
        onClick={() => run("pay", pay)}
      >
        Pay {amountOf(option)}
      </Button>
      <ErrorNote error={error} />
      {(error instanceof NotEnough || busy === "money") && (
        <Button
          full
          busy={busy === "money" && "Getting test money"}
          onClick={() => run("money", () => getTestMoney(wallet, option.coin))}
        >
          Add test {option.coin} to this wallet
        </Button>
      )}
    </div>
  );
}

function EvmPayment({ request, option }: { request: PaymentRequest; option: PaymentOption }) {
  const wallet = useWallet();
  const [typed, setTyped] = useState<string>();
  const [step, setStep] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [burn, setBurn] = useState<string>();
  const refundTo = (typed ?? wallet.address ?? "").trim();
  const valid = StrKey.isValidEd25519PublicKey(refundTo) || StrKey.isValidContract(refundTo);

  const pay = async () => {
    if (option.chain === "stellar") return;
    setError(undefined);
    setStep("Checking the refund address");
    try {
      if ((await corridor.balance(deployment.external.usdc, refundTo)) === undefined) {
        if (refundTo !== wallet.address) {
          throw new Error("That address cannot hold USDC yet. Add a USDC trustline to it first.");
        }
        setStep("Letting your Stellar wallet hold USDC");
        await acceptUsdc(wallet);
      }
      const { payFrom } = await import("../lib/evm.ts");
      const hash = await payFrom(
        option.chain,
        { requestId: fromHex(request.id), required: request.usdcRequired, refundTo },
        setStep,
      );
      setBurn(hash);
      await corridor.reportBurn(request.id, option.chain, hash).catch(() => undefined);
    } catch (e) {
      setError(e);
    } finally {
      setStep(undefined);
    }
  };
  const refundToTestWallet = async () => {
    setError(undefined);
    setStep("Preparing a test wallet");
    try {
      setTyped(await wallet.connectTest());
    } catch (e) {
      setError(e);
    } finally {
      setStep(undefined);
    }
  };

  if (burn) {
    return (
      <Note title="Payment sent">
        Circle is confirming it, which usually takes under a minute. You can close this page.{" "}
        <TxLink hash={burn} chain={option.chain} />
      </Note>
    );
  }
  return (
    <div className="stack">
      <div className="field">
        <label htmlFor="refund">Your Stellar address, for refunds</label>
        <div className={`input ${refundTo && !valid ? "bad" : ""}`}>
          <input
            id="refund"
            className="mono"
            autoComplete="off"
            spellCheck={false}
            placeholder="G…"
            value={typed ?? wallet.address ?? ""}
            aria-describedby="refund-hint"
            aria-invalid={!!refundTo && !valid}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
        <p id="refund-hint" className={`hint ${refundTo && !valid ? "bad" : ""}`}>
          {refundTo && !valid
            ? "This is not a valid Stellar address."
            : "If the request closes while your money is on its way, it comes back here."}
        </p>
      </div>
      {!wallet.address && !typed && (
        <Button full disabled={!!step} onClick={refundToTestWallet}>
          I have none, use a test wallet
        </Button>
      )}
      <Button kind="primary" large full disabled={!valid} busy={step} onClick={pay}>
        Pay {amountOf(option)}
      </Button>
      <ErrorNote error={error} />
    </div>
  );
}

function PayCard({ request }: { request: PaymentRequest }) {
  const { data, error } = useLoad(() => corridor.paymentOptions(request), [request.id], 20_000);
  const [choice, setChoice] = useState<string>();
  if (!data?.length) return error ? <ErrorNote error={error} /> : <Skeleton lines={4} />;
  const option = data.find((o) => keyOf(o) === choice) ?? data[0];
  return (
    <div className="stack loose">
      <Options options={data} selected={option} onSelect={(o) => setChoice(keyOf(o))} />
      {isTestCoin(option.coin) && (
        <p className="hint">
          {option.coin} is a test coin with a test price feed. Corridor checks its price, swaps it
          to USDC and returns what is left over.
        </p>
      )}
      {option.chain === "stellar" ? (
        <StellarPayment key={keyOf(option)} request={request} option={option} />
      ) : (
        <EvmPayment key={option.chain} request={request} option={option} />
      )}
    </div>
  );
}

export default function Checkout({ id }: { id: string }) {
  useTitle("Pay a request");
  const { data, error, loading } = useRequest(id);
  const now = useNow();
  if (!data) {
    return (
      <div className="page checkout stack">
        {loading ? (
          <Skeleton lines={5} />
        ) : error ? (
          <ErrorNote error={error} />
        ) : (
          <Note title="This request does not exist">
            Check the link with the person who sent it. No funds moved.
          </Note>
        )}
      </div>
    );
  }
  const { request, progress } = data;
  const late = request.status === "Open" && request.requestExpires.getTime() <= now;
  const open = request.status === "Open" && !late;
  const moving = !!progress?.burn && progress.burn.outcome !== "refunded";
  const code = request.fiatCode;
  return (
    <div className="page checkout">
      <div className="card lg stack loose">
        <div className="stack tight">
          <h1 style={{ fontSize: "1.125rem", lineHeight: "1.625rem" }}>
            {open ? "You are paying" : "Payment request"}
          </h1>
          <AddressTag address={request.payee} label="payee address" />
          <Landed cents={request.fiatAmount} code={code} />
          <p className="small muted">
            {open
              ? `They land this amount, and never less than ${fiat(request.fiatFloor)} ${code}.`
              : `Guaranteed at least ${fiat(request.fiatFloor)} ${code}.`}
          </p>
          {open && !moving && (
            <p className="small muted">
              This link closes in <Countdown until={request.requestExpires} />.
            </p>
          )}
        </div>
        {late || request.status === "Expired" ? (
          <Note title="This request has expired">Ask the payee for a new link.</Note>
        ) : request.status === "Cancelled" ? (
          <Note title="The payee cancelled this request">There is nothing to pay.</Note>
        ) : (
          <>
            {!open && <SettlementRoute known={data} />}
            {open && moving && <SettlementRoute known={data} />}
            {open && !moving && <PayCard request={request} />}
          </>
        )}
        {!open && !late && request.status !== "Cancelled" && request.status !== "Expired" && (
          <Link href={`/r/${id}`} className="btn secondary full">
            View the receipt
          </Link>
        )}
      </div>
    </div>
  );
}
