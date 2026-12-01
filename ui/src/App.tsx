import { useEffect, useRef, useState } from 'react';
import { API_BASE, api } from './api';
import type {
  PaymentRecord,
  PolicyFile,
  ProfileId,
  ScenarioId,
  ServerConfig,
  StreamEvent,
} from './types';
import { formatAmount } from './lib/format';
import { ChainConfigPanel } from './components/ChainConfigPanel';
import { HowItWorks } from './components/HowItWorks';
import { PolicyPanel } from './components/PolicyPanel';
import { TracePanel } from './components/TracePanel';
import {
  GITHUB_URL,
  STATIC_PAYMENTS,
  staticConfig,
  staticPaymentForScenario,
  TEAM_NAME,
} from './staticPreview';

const DEFAULT_STATIC_SCENARIO: ScenarioId = 'tampered-quote';
const DEFAULT_STATIC_ID: string | null =
  staticPaymentForScenario(DEFAULT_STATIC_SCENARIO)?.id ?? null;

type Mode = 'loading' | 'live' | 'static';

const IS_GITHUB_PAGES =
  typeof window !== 'undefined' &&
  window.location.hostname.endsWith('github.io');

function sortPayments(payments: PaymentRecord[]): PaymentRecord[] {
  return [...payments].sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt),
  );
}

function upsertPayment(
  payments: PaymentRecord[],
  incoming: PaymentRecord,
): PaymentRecord[] {
  const existing = payments.some((payment) => payment.id === incoming.id);
  if (!existing) {
    return sortPayments([incoming, ...payments]);
  }
  return payments.map((payment) =>
    payment.id === incoming.id ? incoming : payment,
  );
}

function findTampered(payments: PaymentRecord[]): PaymentRecord | undefined {
  return (
    payments.find((payment) => payment.scenario === 'tampered-quote') ??
    STATIC_PAYMENTS.find((payment) => payment.scenario === 'tampered-quote')
  );
}

function mismatchFigures(record: PaymentRecord | undefined): {
  approved: string | undefined;
  quote: string | undefined;
  signerCalled: boolean;
  result: string;
} {
  let approved = record?.request.amountRaw;
  let quote: string | undefined;
  let result = record?.outcome?.reason ?? 'POLICY_MISMATCH';

  for (const event of record?.trace ?? []) {
    const meta = event.meta;
    if (!meta) {
      continue;
    }
    if (
      meta.reason === 'POLICY_MISMATCH' &&
      typeof meta.expected === 'string' &&
      typeof meta.actual === 'string'
    ) {
      approved = meta.expected;
      quote = meta.actual;
    }
  }

  const signerCalled = (record?.trace ?? []).some(
    (event) => event.toState === 'SIGNED',
  );

  return { approved, quote, signerCalled, result };
}

function amountWithSymbol(
  record: PaymentRecord | undefined,
  raw: string | undefined,
): string {
  if (!record || !raw || !/^\d+$/.test(raw)) {
    return '—';
  }
  return `${formatAmount(raw, record.chain.token.decimals)} ${record.chain.token.symbol}`;
}

export default function App() {
  const [mode, setMode] = useState<Mode>(() =>
    IS_GITHUB_PAGES ? 'static' : 'loading',
  );
  const [config, setConfig] = useState<ServerConfig | null>(() =>
    IS_GITHUB_PAGES ? staticConfig() : null,
  );
  const [payments, setPayments] = useState<PaymentRecord[]>(() =>
    IS_GITHUB_PAGES ? [...STATIC_PAYMENTS] : [],
  );
  const [activeId, setActiveId] = useState<string | null>(() =>
    IS_GITHUB_PAGES ? DEFAULT_STATIC_ID : null,
  );
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(!IS_GITHUB_PAGES);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<ScenarioId | null>(null);
  const [switching, setSwitching] = useState(false);
  const [scenario, setScenario] = useState<ScenarioId>(DEFAULT_STATIC_SCENARIO);
  const activeIdRef = useRef<string | null>(null);

  function enterStaticPreview(): void {
    setMode('static');
    setConfig(staticConfig());
    setPayments([...STATIC_PAYMENTS]);
    setActiveId(DEFAULT_STATIC_ID);
    setScenario(DEFAULT_STATIC_SCENARIO);
    setConnected(false);
    setError(null);
    setLoading(false);
  }

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  useEffect(() => {
    if (IS_GITHUB_PAGES) {
      return;
    }

    let cancelled = false;

    api
      .getConfig()
      .then((nextConfig) => {
        if (cancelled) {
          return;
        }
        setMode('live');
        setConfig(nextConfig);
        setLoading(false);

        void api
          .getPayments()
          .then((result) => {
            if (cancelled) {
              return;
            }
            const sorted = sortPayments(result.payments);
            setPayments(sorted);
            setActiveId((current) => current ?? sorted[0]?.id ?? null);
          })
          .catch(() => {
            // The live config loaded; an empty history is still a live UI.
          });
      })
      .catch(() => {
        if (!cancelled) {
          enterStaticPreview();
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (mode !== 'live') {
      return;
    }

    const source = new EventSource(`${API_BASE}/api/stream`);

    source.onopen = () => {
      setConnected(true);
    };

    source.onerror = () => {
      setConnected(false);
    };

    source.onmessage = (message) => {
      let event: StreamEvent;
      try {
        event = JSON.parse(message.data as string) as StreamEvent;
      } catch {
        return;
      }

      switch (event.type) {
        case 'hello':
          setConnected(true);
          break;
        case 'trace':
          setPayments((current) =>
            current.map((payment) =>
              payment.id === event.paymentId
                ? { ...payment, trace: [...payment.trace, event.event] }
                : payment,
            ),
          );
          break;
        case 'payment':
          setPayments((current) => upsertPayment(current, event.payment));
          if (event.payment.status === 'running') {
            setActiveId(event.payment.id);
          } else if (activeIdRef.current === null) {
            setActiveId(event.payment.id);
          }
          break;
        case 'policy':
          setConfig((current) =>
            current ? { ...current, policy: event.policy } : current,
          );
          break;
        case 'profile':
          setConfig(event.config);
          break;
      }
    };

    return () => {
      source.close();
    };
  }, [mode]);

  const active =
    payments.find((payment) => payment.id === activeId) ?? payments[0] ?? null;

  useEffect(() => {
    if (active?.scenario) {
      setScenario(active.scenario);
    }
    // Only follow a new record, not every SSE trace append.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  async function runScenario(next: ScenarioId): Promise<void> {
    setError(null);

    if (mode === 'static') {
      const record = staticPaymentForScenario(next);
      if (record) {
        setActiveId(record.id);
      }
      return;
    }

    setRunning(next);
    try {
      const record = await api.runDemo(next);
      setPayments((current) => upsertPayment(current, record));
      setActiveId(record.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRunning(null);
    }
  }

  async function selectScenario(next: ScenarioId): Promise<void> {
    setScenario(next);
    if (mode !== 'static' && active?.scenario === next) {
      return;
    }
    await runScenario(next);
  }

  async function savePolicy(policy: PolicyFile): Promise<PolicyFile> {
    if (mode === 'static') {
      setConfig((current) => (current ? { ...current, policy } : current));
      return policy;
    }

    const result = await api.savePolicy(policy);
    setConfig((current) =>
      current ? { ...current, policy: result.policy } : current,
    );
    return result.policy;
  }

  async function switchProfile(profile: ProfileId): Promise<void> {
    setSwitching(true);
    setError(null);

    if (mode === 'static') {
      setConfig((current) => {
        const next = staticConfig(profile);
        return { ...next, policy: current?.policy ?? next.policy };
      });
      setSwitching(false);
      return;
    }

    try {
      const nextConfig = await api.setProfile(profile);
      setConfig(nextConfig);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSwitching(false);
    }
  }

  if (loading && !config) {
    return (
      <div className="boot" id="top">
        <p className="wordmark">A2A Payment Firewall</p>
        <p className="boot-note">Connecting to trace server</p>
        {error ? (
          <p className="boot-note" role="alert">
            <span className="dot dot-bad" aria-hidden="true" />
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  const tampered = findTampered(payments);
  const figures = mismatchFigures(tampered);
  const heroReason = tampered?.outcome?.reason ?? figures.result;

  return (
    <div id="top" className="site">
      <header className="site-header">
        <div className="wrap header-inner">
          <a className="wordmark" href="#top">
            A2A Payment Firewall
          </a>
          <nav className="main-nav" aria-label="Sections">
            <a href="#trace">Trace</a>
            <a href="#policy">Policy</a>
            <a href="#how-it-works">How it works</a>
          </nav>
          <div className="header-right">
            <label className="sr-only" htmlFor="chain-select">
              Chain
            </label>
            <select
              id="chain-select"
              name="chain"
              className="chain-select"
              aria-label="Chain"
              title="Switch chain"
              value={config?.activeProfile ?? ''}
              disabled={switching || !config}
              onChange={(event) => {
                if (config && event.target.value !== config.activeProfile) {
                  void switchProfile(event.target.value as ProfileId);
                }
              }}
            >
              {(config?.profiles ?? []).map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.chainName} {profile.chainId}
                </option>
              ))}
            </select>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>
          </div>
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="wrap hero-grid">
            <div>
              <h1>
                We don&apos;t just constrain the agent. We verify the payment
                server before signing.
              </h1>
              <p className="hero-copy">
                Pre-sign cross-check of the gateway&apos;s EIP-712 quote against
                the approved intent — blocks compromised or faulty servers, not
                just rogue agents.
              </p>
              <div className="hero-links">
                <a className="button-primary" href="#trace">
                  See the trace
                </a>
                <a href={GITHUB_URL} target="_blank" rel="noreferrer">
                  GitHub
                </a>
              </div>
            </div>

            <div className="hero-panel" aria-label="Tampered quote result">
              <div className="hero-panel-head">
                <p className="hero-panel-kicker">Recorded run</p>
                <p className="hero-panel-title">Tampered quote</p>
              </div>
              <dl className="def-list">
                <div className="def-row">
                  <dt>Approved intent</dt>
                  <dd className="amount">
                    {amountWithSymbol(tampered, figures.approved)}
                  </dd>
                </div>
                <div className="def-row">
                  <dt>Server quote</dt>
                  <dd className="amount">
                    {amountWithSymbol(tampered, figures.quote)}
                  </dd>
                </div>
                <div className="def-row">
                  <dt>Signer called</dt>
                  <dd>{figures.signerCalled ? 'Yes' : 'No'}</dd>
                </div>
                <div className="def-row">
                  <dt>Result</dt>
                  <dd className="bad">{heroReason}</dd>
                </div>
              </dl>
            </div>
          </div>
        </section>

        <section id="trace" className="section">
          <div className="wrap">
            <div className="section-head">
              <h2>Trace</h2>
              <p className="section-note">
                One state machine, three representative runs.
              </p>
            </div>
            {error ? (
              <p className="error-note" role="alert">
                <span className="dot dot-bad" aria-hidden="true" />
                {error}
              </p>
            ) : null}
            <TracePanel
              record={active}
              activeScenario={scenario}
              running={running}
              onSelect={(next) => {
                void selectScenario(next);
              }}
            />
          </div>
        </section>

        <section id="policy" className="section">
          <div className="wrap">
            <div className="section-head policy-head">
              <h2>Policy</h2>
              <p className="section-note">
                Edit the spend limits, then inspect the chain values the server
                actually returns.
              </p>
            </div>
            {config ? (
              <div className="policy-grid">
                <PolicyPanel
                  policy={config.policy}
                  chainName={config.chain.chain_name ?? String(config.chain.chain_id)}
                  tokenSymbol={config.chain.token.symbol}
                  tokenDecimals={config.chain.token.decimals}
                  onSave={savePolicy}
                />
                <ChainConfigPanel
                  config={config}
                  mode={mode === 'static' ? 'static' : 'live'}
                />
              </div>
            ) : null}
          </div>
        </section>

        <HowItWorks />
      </main>

      <footer className="site-footer">
        <div className="wrap footer-inner">
          <div className="footer-meta">
            <span>Team {TEAM_NAME}</span>
            <span>HashKey Horizon Seoul, Track 2</span>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>
          </div>
          <span className="footer-demo">Static trace demo</span>
        </div>
        <span className="sr-only">
          {connected ? 'Live stream connected' : 'Live stream idle'}
        </span>
      </footer>
    </div>
  );
}
