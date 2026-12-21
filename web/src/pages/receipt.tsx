import { Printer } from "lucide-react";
import { useTitle } from "../components/layout.tsx";
import { SettlementRoute } from "../components/settlement.tsx";
import {
  AddressTag,
  Button,
  CopyButton,
  ErrorNote,
  Landed,
  Note,
  Skeleton,
  StatusBadge,
  When,
} from "../components/ui.tsx";
import { coinName } from "../lib/corridor.ts";
import { fiat, short, units } from "../lib/format.ts";
import { useRequest } from "../lib/hooks.ts";
import { CHAINS, chainOf } from "../lib/legs.ts";

export default function ReceiptPage({ id }: { id: string }) {
  useTitle(`Receipt ${short(id)}`);
  const { data, error, loading } = useRequest(id);
  if (!data) {
    return (
      <div className="page narrow stack">
        {loading ? (
          <Skeleton lines={5} />
        ) : error ? (
          <ErrorNote error={error} />
        ) : (
          <Note title="There is no such receipt">Check the link.</Note>
        )}
      </div>
    );
  }
  const { request, receipt } = data;
  const command = `npm run verify -- --id ${id}`;
  return (
    <div className="page narrow stack">
      <div className="card lg stack loose">
        <div className="stack tight">
          <div className="row between">
            <h1 style={{ fontSize: "1.125rem", lineHeight: "1.625rem" }}>Receipt</h1>
            <StatusBadge status={request.status} />
          </div>
          <span className="address">
            <span className="mono">{short(id)}</span>
            <CopyButton value={id} label="request ID" />
          </span>
          <Landed cents={request.fiatAmount} code={request.fiatCode} />
          <p className="small muted">
            Guaranteed at least {fiat(request.fiatFloor)} {request.fiatCode}
          </p>
        </div>
        <dl className="facts">
          <div>
            <dt>Paid to</dt>
            <dd>
              <AddressTag address={request.payee} label="payee address" />
            </dd>
          </div>
          {receipt ? (
            <>
              <div>
                <dt>{receipt.sourceDomain === 27 ? "Paid by" : "Refund address"}</dt>
                <dd>
                  <AddressTag address={receipt.payer} label="payer address" />
                </dd>
              </div>
              <div>
                <dt>Sent</dt>
                <dd className="num">
                  {units(receipt.amountIn)} {coinName(receipt.assetIn)}
                  {receipt.sourceDomain !== 27 &&
                    ` from ${CHAINS[chainOf(receipt.sourceDomain)].name}`}
                </dd>
              </div>
              <div>
                <dt>Received by the payee</dt>
                <dd className="num">{units(request.usdcRequired)} USDC</dd>
              </div>
              {receipt.refund > 0n && (
                <div>
                  <dt>Returned to the payer</dt>
                  <dd className="num">{units(receipt.refund)} USDC</dd>
                </div>
              )}
            </>
          ) : (
            <div>
              <dt>Payment</dt>
              <dd>Not received</dd>
            </div>
          )}
          {request.paidAt && (
            <div>
              <dt>Paid at</dt>
              <dd>
                <When date={request.paidAt} />
              </dd>
            </div>
          )}
        </dl>
        <SettlementRoute known={data} />
        <div className="stack tight">
          <h2 style={{ fontSize: "1.125rem", lineHeight: "1.625rem" }}>Verify independently</h2>
          <p className="small muted">
            Checks this receipt against the public ledger. It needs no keys and does not ask
            Corridor.
          </p>
          <div className="well row between" style={{ flexWrap: "nowrap" }}>
            <code className="mono small" style={{ overflowWrap: "anywhere" }}>
              {command}
            </code>
            <CopyButton value={command} label="command" />
          </div>
        </div>
      </div>
      <div className="no-print">
        <Button onClick={() => window.print()}>
          <Printer size={16} aria-hidden /> Print or save as PDF
        </Button>
      </div>
    </div>
  );
}
