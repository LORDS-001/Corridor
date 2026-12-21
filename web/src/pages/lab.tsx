import { ShieldX } from "lucide-react";
import { useTitle } from "../components/layout.tsx";
import { AddressTag, TxLink } from "../components/ui.tsx";
import { deployment } from "../lib/corridor.ts";

/** Which contract raises an error, by its number. */
const gate = (code?: number) =>
  code === undefined
    ? "Rate floor"
    : code >= 201
      ? "Cash-out policy"
      : code >= 101
        ? "Price guard"
        : "Router";

export default function Lab() {
  useTitle("Attack lab");
  const { attacks, contracts } = deployment;
  return (
    <div className="page stack loose">
      <div className="stack tight">
        <h1>Attack lab</h1>
        <p className="lede">
          {attacks.length} ways to cheat a payment, tried against the live contracts. A normal
          wallet refuses to send these, so the lab signs and submits them anyway. Each one failed on
          the ledger, for the reason shown.
        </p>
      </div>
      <div className="card table-wrap" tabIndex={0} role="region" aria-label="Attacks">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Attempt</th>
              <th>Stopped by</th>
              <th>Result</th>
              <th>Error</th>
              <th>Transaction</th>
            </tr>
          </thead>
          <tbody>
            {attacks.map((a) => {
              const code = "code" in a ? a.code : undefined;
              return (
                <tr key={a.id}>
                  <td className="mono">{a.id}</td>
                  <td className="wrap">{a.attack}</td>
                  <td>{gate(code)}</td>
                  <td>
                    <span className={`badge ${code === undefined ? "gold" : "red"}`}>
                      <ShieldX size={13} aria-hidden />
                      {code === undefined ? "Held" : "Blocked"}
                    </span>
                  </td>
                  <td className="mono">
                    {code === undefined ? "No payout" : `${a.error} #${code}`}
                  </td>
                  <td>
                    <TxLink hash={a.hash} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="card stack">
        <h2>The contracts</h2>
        <dl className="facts">
          {(
            [
              ["Router", contracts.router.id],
              ["Price guard", contracts.priceGuard.id],
              ["Cash-out policy", contracts.cashoutPolicy.id],
            ] as const
          ).map(([name, id]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                <AddressTag address={id} label={`${name} contract`} />
              </dd>
            </div>
          ))}
        </dl>
        <p className="hint">
          The depeg and price attacks move our own test coin and test price feeds. The rest use the
          same contracts and money as every other payment here.
        </p>
      </div>
    </div>
  );
}
