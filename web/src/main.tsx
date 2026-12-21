import "./styles/design-system.css";
import "./styles/tokens.css";
import "./styles/app.css";
import { Component, lazy, type ReactNode, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { Route, Switch } from "wouter";
import { Layout } from "./components/layout.tsx";
import { Note, Skeleton } from "./components/ui.tsx";
import { WalletProvider } from "./lib/wallet.tsx";

// Each page is its own download, so a payer never loads the dashboard.
const Landing = lazy(() => import("./pages/landing.tsx"));
const Dashboard = lazy(() => import("./pages/dashboard.tsx"));
const NewRequest = lazy(() => import("./pages/new-request.tsx"));
const RequestPage = lazy(() => import("./pages/request.tsx"));
const Payouts = lazy(() => import("./pages/payouts.tsx"));
const Checkout = lazy(() => import("./pages/checkout.tsx"));
const ReceiptPage = lazy(() => import("./pages/receipt.tsx"));
const Lab = lazy(() => import("./pages/lab.tsx"));

// A page's file is gone when a new version went live since this tab opened.
window.addEventListener("vite:preloadError", () => window.location.reload());

class CrashScreen extends Component<{ children: ReactNode }, { crashed: boolean }> {
  state = { crashed: false };
  static getDerivedStateFromError = () => ({ crashed: true });
  render() {
    if (!this.state.crashed) return this.props.children;
    return (
      <div className="page narrow">
        <Note kind="bad" title="This page stopped working">
          Reload it to continue. What is on the ledger is not affected.
        </Note>
      </div>
    );
  }
}

const NotFound = () => (
  <div className="page narrow stack">
    <h1>This page does not exist</h1>
    <p className="muted">Check the link, or start from the home page.</p>
  </div>
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CrashScreen>
      <WalletProvider>
        <Layout>
          <Suspense
            fallback={
              <div className="page">
                <Skeleton />
              </div>
            }
          >
            <Switch>
              <Route path="/" component={Landing} />
              <Route path="/app" component={Dashboard} />
              <Route path="/app/new" component={NewRequest} />
              <Route path="/app/payouts" component={Payouts} />
              <Route path="/app/r/:id">{({ id }) => <RequestPage key={id} id={id} />}</Route>
              <Route path="/pay/:id">{({ id }) => <Checkout key={id} id={id} />}</Route>
              <Route path="/r/:id">{({ id }) => <ReceiptPage key={id} id={id} />}</Route>
              <Route path="/lab" component={Lab} />
              <Route component={NotFound} />
            </Switch>
          </Suspense>
        </Layout>
      </WalletProvider>
    </CrashScreen>
  </StrictMode>,
);
