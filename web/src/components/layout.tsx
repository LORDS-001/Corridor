import { Moon, Sun } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { passkeysWork } from "../lib/passkey.ts";
import { useWallet, type Wallet } from "../lib/wallet.tsx";
import { AddressTag, Button, ErrorNote } from "./ui.tsx";

const Mark = () => (
  <svg width={24} height={24} viewBox="0 0 32 32" aria-hidden>
    <g
      fill="none"
      stroke="var(--cor-primary-text)"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4.75 9h17M4.75 23h17" />
      <path d="M10.25 11.75l4.75 4.25-4.75 4.25" />
    </g>
    <circle cx={26.25} cy={16} r={2.25} fill="var(--cor-accent)" />
  </svg>
);

function ThemeButton() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? "dark");
  const next = theme === "dark" ? "light" : "dark";
  const toggle = () => {
    const { dataset, classList } = document.documentElement;
    dataset.theme = next;
    classList.replace(`sds-theme-${theme}`, `sds-theme-${next}`);
    localStorage.setItem("corridor.theme", next);
    setTheme(next);
  };
  return (
    <button
      type="button"
      className="icon-btn big"
      aria-label={`Use the ${next} theme`}
      onClick={toggle}
    >
      {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
    </button>
  );
}

type Way = "connect" | "createPasskey" | "signInWithPasskey" | "connectTest";

/** The ways in. Shown wherever a wallet is needed. A payee can also use a passkey. */
export function ConnectWallet({ payee = false }: { payee?: boolean }) {
  const wallet: Pick<Wallet, Way> = useWallet();
  const [busy, setBusy] = useState<Way>();
  const [error, setError] = useState<unknown>();
  const run = async (way: Way) => {
    setBusy(way);
    setError(undefined);
    try {
      await wallet[way]();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <div className="stack">
      <Button
        kind="primary"
        large
        full
        busy={busy === "connect" && "Waiting for your wallet"}
        disabled={!!busy}
        onClick={() => run("connect")}
      >
        Connect a Stellar wallet
      </Button>
      {payee && passkeysWork() && (
        <>
          <Button
            large
            full
            busy={busy === "createPasskey" && "Creating your account"}
            disabled={!!busy}
            onClick={() => run("createPasskey")}
          >
            Create an account with a passkey
          </Button>
          <p className="hint">
            No wallet needed. You approve with your fingerprint, face or PIN, and Corridor pays the
            network fees.{" "}
            <button
              type="button"
              className="inline"
              disabled={!!busy}
              onClick={() => run("signInWithPasskey")}
            >
              {busy === "signInWithPasskey" ? "Signing in" : "I already have a passkey"}
            </button>
          </p>
        </>
      )}
      <Button
        large
        full
        busy={busy === "connectTest" && "Preparing a test wallet"}
        disabled={!!busy}
        onClick={() => run("connectTest")}
      >
        Try it with a test wallet
      </Button>
      <p className="hint">
        The test wallet lives in this browser and only holds testnet money. Nothing to install.
      </p>
      <ErrorNote error={error} />
    </div>
  );
}

function WalletMenu() {
  const wallet = useWallet();
  if (!wallet.address) return null;
  return (
    <div className="row tight">
      {wallet.kind === "test" && <span className="badge">Test wallet</span>}
      {wallet.kind === "passkey" && <span className="badge">Passkey</span>}
      <AddressTag
        address={wallet.address}
        label={wallet.kind === "passkey" ? "payout account address" : "wallet address"}
      />
      <Button kind="ghost" onClick={wallet.disconnect}>
        {wallet.kind === "passkey" ? "Sign out" : "Disconnect"}
      </Button>
    </div>
  );
}

const NAV = [
  ["/app", "Requests"],
  ["/app/payouts", "Payouts"],
  ["/lab", "Attack lab"],
] as const;

export function Layout({ children }: { children: ReactNode }) {
  const [path] = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the page changes
  useEffect(() => {
    // In braces: Chrome returns a promise here, which React would take for a cleanup.
    window.scrollTo(0, 0);
  }, [path]);
  const current = path.startsWith("/app/payouts") ? "/app/payouts" : `/${path.split("/")[1]}`;
  return (
    <>
      <a className="sr" href="#main">
        Skip to content
      </a>
      <header className="header">
        <div>
          <Link href="/" className="brand" aria-label="Corridor home">
            <Mark /> corridor
          </Link>
          {/* A payer has one thing to do. */}
          {!path.startsWith("/pay") && (
            <nav aria-label="Main">
              {NAV.map(([href, label]) => (
                <Link key={href} href={href} aria-current={current === href ? "page" : undefined}>
                  {label}
                </Link>
              ))}
            </nav>
          )}
          <span className="spacer" />
          {(path.startsWith("/app") || path.startsWith("/pay")) && <WalletMenu />}
          <span
            className="badge gold"
            title="Corridor runs on Stellar testnet. No real money moves."
          >
            <span className="dot" aria-hidden /> Testnet
          </span>
          <ThemeButton />
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <footer className="footer">
        <div className="row between small muted">
          <span>
            Built on{" "}
            <a className="inline" href="https://stellar.org" target="_blank" rel="noreferrer">
              Stellar
            </a>
            . Runs on testnet with a test anchor, so no real money moves. The contracts are not
            audited.
          </span>
          <a
            className="inline"
            href="https://github.com/LORDS-001/Corridor"
            target="_blank"
            rel="noreferrer"
          >
            Source on GitHub
          </a>
        </div>
      </footer>
    </>
  );
}

/** A page's title, for the browser tab and for screen readers. */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · Corridor`;
  }, [title]);
}
