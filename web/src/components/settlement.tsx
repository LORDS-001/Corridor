import { Check, Circle, Loader2, Pause } from "lucide-react";
import { coinName } from "../lib/corridor.ts";
import { fiat, fiatString } from "../lib/format.ts";
import { type Known, type LegState, legs, unquoted } from "../lib/legs.ts";
import { TxLink, When } from "./ui.tsx";

const STATES: Record<LegState, [word: string, Icon: typeof Check]> = {
  done: ["Done", Check],
  active: ["In progress", Loader2],
  pending: ["Not started", Circle],
  stopped: ["Stopped", Pause],
};

function Node({ state }: { state: LegState }) {
  const [word, Icon] = STATES[state];
  return (
    <span className="node">
      <Icon
        size={state === "pending" ? 9 : 13}
        className={state === "active" ? "spin" : undefined}
        aria-hidden
      />
      <span className="sr">{word}: </span>
    </span>
  );
}

/** Every step of a payment, each with the transaction that proves it. */
export function SettlementRoute({ known }: { known: Known }) {
  const { request, receipt, progress } = known;
  const landed = request.status === "CashedOut";
  const reported = progress?.cashout?.landed;
  const code = request.fiatCode;
  return (
    <ol className="route" aria-label="Settlement steps">
      {legs(known, receipt && coinName(receipt.assetIn)).map((leg) => (
        <li key={leg.key} className={`leg ${leg.state}`}>
          <Node state={leg.state} />
          <div>
            <div className="title">{leg.title}</div>
            <div className="small muted">{leg.detail}</div>
            {(leg.hash || leg.at) && (
              <div className="proof small muted">
                {leg.hash && <TxLink hash={leg.hash} chain={leg.chain} />}
                {leg.at && <When date={leg.at} />}
              </div>
            )}
          </div>
        </li>
      ))}
      {!(request.status === "Paid" && unquoted(request)) && (
        <li className={`leg end ${landed ? "done" : "pending"}`}>
          <Node state={landed ? "done" : "pending"} />
          <div>
            <div className="title num">
              {fiat(request.fiatAmount)} {code} {landed ? "landed" : "to land"}
            </div>
            <div className="small muted">
              {landed && reported
                ? `The test anchor reports paying out ${fiatString(reported)} ${code}`
                : `At least ${fiat(request.fiatFloor)} ${code}, or the payee keeps the USDC`}
            </div>
          </div>
        </li>
      )}
    </ol>
  );
}
