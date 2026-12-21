import type { PaymentRequest, Progress, Receipt, RequestEvent } from "@corridor/sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { corridor, deployment } from "./corridor.ts";
import type { Known } from "./legs.ts";

export interface Loaded<T> {
  data?: T;
  error?: unknown;
  loading: boolean;
  reload(): void;
}

/** Runs `load` now and again every `everyMs`. Keeps the last good answer. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], everyMs?: number): Loaded<T> {
  const [state, setState] = useState<Omit<Loaded<T>, "reload">>({ loading: true });
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the caller lists them
  const run = useCallback(load, deps);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` asks for a reload
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState((s) => ({ ...s, loading: true }));
    const tick = async () => {
      try {
        const data = await run();
        if (live) setState({ data, loading: false });
      } catch (error) {
        if (live) setState((s) => ({ ...s, error, loading: false }));
      }
      if (live && everyMs) timer = setTimeout(tick, everyMs);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [run, everyMs, round]);
  return { ...state, reload: () => setRound((n) => n + 1) };
}

const FINAL = ["CashedOut", "Expired", "Cancelled"];

/** Follows one request. The ledger is the source, the service adds the payout. */
export function useRequest(id: string) {
  const events = useRef<{ status?: string; found: RequestEvent[] }>({ found: [] });
  return useLoad<Known | undefined>(
    async () => {
      if (!/^[0-9a-f]{64}$/.test(id)) return undefined;
      const [request, receipt, progress] = await Promise.all([
        corridor.request(id) as Promise<PaymentRequest | undefined>,
        corridor.receipt(id) as Promise<Receipt | undefined>,
        corridor.progress(id).catch((): Progress | undefined => undefined),
      ]);
      const known = { ...recorded(id), ...progress };
      if (!request) return undefined;
      // Events only change when the status does, and reading them is slow.
      if (events.current.status !== request.status) {
        const found = await corridor.history(id, receipt?.ledger).catch(() => undefined);
        if (found) events.current = { status: request.status, found };
      }
      return { request, receipt, progress: known, events: events.current.found };
    },
    [id],
    3_000,
  );
}

/** What deployments.json knows about the demo's own requests. */
function recorded(id: string): Progress {
  const paid = deployment.cctp.find((p) => p.request === id && p.outcome === "settled");
  const payout = deployment.cashouts.find((c) => c.request === id && c.outcome === "landed");
  return {
    burn: paid && {
      source: paid.source,
      hash: paid.burn,
      relay: paid.relay,
      outcome: paid.outcome,
    },
    cashout: payout && {
      state: "completed",
      payment: payout.payout,
      anchorTransaction: payout.anchor_transaction,
      landed: payout.anchor_paid,
      attempts: 1,
    },
  };
}
export const isFinal = (request: PaymentRequest) => FINAL.includes(request.status);

/** The time, refreshed every second, for countdowns. */
export function useNow() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
