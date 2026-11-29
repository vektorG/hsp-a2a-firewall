import { useLayoutEffect, useRef, useState } from 'react';
import type {
  PaymentRecord,
  ScenarioId,
  TraceEvent,
} from '../types';
import {
  cn,
  formatAmount,
  formatTime,
  shortHash,
} from '../lib/format';

const TRACE_SCENARIOS: Array<{ id: ScenarioId; label: string }> = [
  { id: 'happy', label: 'Authorized payment' },
  { id: 'tampered-quote', label: 'Tampered quote' },
  { id: 'over-limit', label: 'Daily limit' },
];

const LIVE_EVIDENCE_FILES = import.meta.glob(
  '../../../data/live-evidence.json',
  { eager: true, import: 'default' },
) as Record<string, unknown>;

interface LivePaymentEvidence {
  txHash: string;
  explorerUrl?: string;
}

function firstString(
  source: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function readLivePayment(value: unknown): LivePaymentEvidence | null {
  if (!isRecord(value)) {
    return null;
  }

  const txHash = firstString(value, [
    'txHash',
    'tx_hash',
    'transactionHash',
    'transaction_hash',
    'txSignature',
    'tx_signature',
    'hash',
  ]);
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return null;
  }

  const explorerUrl = firstString(value, [
    'explorerUrl',
    'explorer_url',
    'txUrl',
    'tx_url',
    'url',
  ]);

  return { txHash, explorerUrl };
}

const LIVE_PAYMENT = readLivePayment(Object.values(LIVE_EVIDENCE_FILES)[0]);

interface TracePanelProps {
  record: PaymentRecord | null;
  activeScenario: ScenarioId | undefined;
  running: ScenarioId | null;
  onSelect: (scenario: ScenarioId) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function metaOf(event: TraceEvent): Record<string, unknown> {
  return isRecord(event.meta) ? event.meta : {};
}

function amountText(record: PaymentRecord, raw: unknown): string {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    return '—';
  }
  return `${formatAmount(raw, record.chain.token.decimals)} ${record.chain.token.symbol}`;
}

function decisionDetails(
  meta: Record<string, unknown>,
): Record<string, unknown> | undefined {
  for (const candidate of [meta.policy, meta.decision, meta.validation]) {
    if (isRecord(candidate) && isRecord(candidate.details)) {
      return candidate.details;
    }
  }
  return undefined;
}

function eventDetail(record: PaymentRecord, event: TraceEvent): string {
  const meta = metaOf(event);
  const reason =
    typeof meta.reason === 'string'
      ? meta.reason
      : event.toState === 'FAILED'
        ? record.outcome?.reason
        : undefined;

  if (event.toState === 'FAILED') {
    if (reason === 'POLICY_MISMATCH') {
      const expected =
        typeof meta.expected === 'string'
          ? meta.expected
          : record.request.amountRaw;
      const actual = typeof meta.actual === 'string' ? meta.actual : undefined;
      if (actual) {
        return `Quote ${amountText(record, actual)} did not match the approved ${amountText(record, expected)}.`;
      }
    }
    if (reason === 'EXCEEDS_DAILY_LIMIT') {
      const details = decisionDetails(meta);
      if (details) {
        return `Today ${amountText(record, details.spentToday)} of ${amountText(record, details.dailyLimit)} already spent, requested ${amountText(record, details.amount)}.`;
      }
    }
    return reason ? `Blocked with ${reason}.` : 'Blocked before the signer.';
  }

  if (event.toState === 'POLICY_CHECKED') {
    const decision = isRecord(meta.decision) ? meta.decision : undefined;
    if (decision && decision.allowed === false) {
      const denied = typeof decision.reason === 'string' ? decision.reason : 'POLICY_DENIED';
      return `Denied with ${denied}.`;
    }
    if (meta.phase === 'post_quote') {
      return `Quote matches the approved intent at ${amountText(record, meta.quotedTotalRaw)}.`;
    }
    const details = decision && isRecord(decision.details) ? decision.details : undefined;
    if (details) {
      return `Policy allowed ${amountText(record, details.amount)}.`;
    }
    return 'Policy check passed.';
  }

  switch (event.toState) {
    case 'ORDER_CREATED':
      return event.orderId ? `Order ${event.orderId} created.` : 'Order created.';
    case 'PREPARED':
      return `Quote prepared at ${amountText(record, meta.token_total_raw)}.`;
    case 'REQUOTING':
      return 'Quote expired, requesting a new one.';
    case 'SIGNED':
      return 'EIP-712 signature produced.';
    case 'FINALIZED':
      return 'Payment finalized.';
    case 'SUBMITTED':
      return 'Payment submitted to HSP.';
    case 'POLLING':
    case 'SAFE_AWAITING_FINALITY':
      return 'Awaiting finality.';
    case 'SETTLED':
      return 'Settled, attribution verified.';
    default:
      return 'State change recorded.';
  }
}

function TraceTable({
  record,
  animate,
}: {
  record: PaymentRecord;
  animate: boolean;
}) {
  return (
    <table key={record.id} className="trace-table">
      <thead>
        <tr>
          <th scope="col">Time</th>
          <th scope="col">From</th>
          <th scope="col">To</th>
          <th scope="col">Detail</th>
        </tr>
      </thead>
      <tbody>
        {record.trace.map((event, index) => {
          const failed = event.toState === 'FAILED';
          return (
            <tr
              key={`${event.timestamp}-${index}`}
              className={cn(animate && 'trace-row', failed && 'is-failure')}
              style={{ animationDelay: `${index * 120}ms` }}
            >
              <td data-label="Time" className="time">
                {formatTime(event.timestamp)}
              </td>
              <td data-label="From" className="mono">
                {event.fromState}
              </td>
              <td data-label="To">
                <span className="to-value">
                  {failed ? <span className="dot dot-bad" aria-hidden="true" /> : null}
                  <span className="mono">{event.toState}</span>
                </span>
              </td>
              <td data-label="Detail" className="detail">
                {eventDetail(record, event)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Evidence({ record }: { record: PaymentRecord }) {
  const registry = record.receipt.registryAddress;
  const registryHref = record.receipt.explorerUrl
    ? `${record.receipt.explorerUrl}/address/${registry}`
    : undefined;

  return (
    <aside className="evidence" aria-label="Run evidence">
      <h3>Evidence</h3>
      <dl className="evidence-list">
        <dt>Order</dt>
        <dd className="mono">{record.outcome?.orderId ?? 'Not created'}</dd>
        <dt>Flow</dt>
        <dd className="mono">{record.outcome?.flowId ?? 'Not created'}</dd>
        <dt>Payment</dt>
        <dd className="mono">{record.outcome?.paymentId ?? 'Not created'}</dd>
        <dt>Signature</dt>
        <dd className="mono">
          {record.outcome?.signature
            ? shortHash(record.outcome.signature, 10, 8)
            : 'Not signed'}
        </dd>
        <dt>Registry address</dt>
        <dd>
          {registryHref ? (
            <a className="hash" href={registryHref} target="_blank" rel="noreferrer">
              {shortHash(registry, 10, 8)}
            </a>
          ) : (
            <span className="mono">{shortHash(registry, 10, 8)}</span>
          )}
        </dd>
      </dl>
    </aside>
  );
}

function LivePayment({
  evidence,
  href,
}: {
  evidence: LivePaymentEvidence;
  href: string;
}) {
  return (
    <div className="live-payment">
      <h3>Live payment</h3>
      <dl className="live-payment-list">
        <dt>Transaction</dt>
        <dd>
          <a
            className="hash"
            href={href}
            target="_blank"
            rel="noreferrer"
            title={evidence.txHash}
          >
            {shortHash(evidence.txHash, 12, 10)}
          </a>
        </dd>
      </dl>
    </div>
  );
}

export function TracePanel({
  record,
  activeScenario,
  running,
  onSelect,
}: TracePanelProps) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const firstRecordId = useRef(record?.id);
  const [animate, setAnimate] = useState(false);
  const selectedScenario = activeScenario ?? TRACE_SCENARIOS[1].id;

  useLayoutEffect(() => {
    if (record?.id !== firstRecordId.current) {
      setAnimate(true);
    }
  }, [record?.id]);

  function selectAt(index: number): void {
    const next = (index + TRACE_SCENARIOS.length) % TRACE_SCENARIOS.length;
    tabRefs.current[next]?.focus();
    onSelect(TRACE_SCENARIOS[next].id);
  }

  const liveExplorer = LIVE_PAYMENT?.explorerUrl;
  const liveHref =
    LIVE_PAYMENT &&
    (liveExplorer && /^https?:\/\//.test(liveExplorer)
      ? liveExplorer
      : record
        ? `${record.chain.explorer_tx_url}${LIVE_PAYMENT.txHash}`
        : undefined);

  return (
    <>
      <div className="tabs" role="tablist" aria-label="Trace scenarios">
        {TRACE_SCENARIOS.map((scenario, index) => (
          <button
            key={scenario.id}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`trace-tab-${scenario.id}`}
            aria-selected={selectedScenario === scenario.id}
            aria-controls="trace-panel"
            tabIndex={selectedScenario === scenario.id ? 0 : -1}
            className="tab"
            disabled={running !== null && running !== scenario.id}
            onClick={() => onSelect(scenario.id)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') {
                event.preventDefault();
                selectAt(index + 1);
              } else if (event.key === 'ArrowLeft') {
                event.preventDefault();
                selectAt(index - 1);
              } else if (event.key === 'Home') {
                event.preventDefault();
                selectAt(0);
              } else if (event.key === 'End') {
                event.preventDefault();
                selectAt(TRACE_SCENARIOS.length - 1);
              }
            }}
          >
            {scenario.label}
          </button>
        ))}
      </div>

      {running ? (
        <p className="run-note">
          <span className="dot dot-muted" aria-hidden="true" />
          Running
        </p>
      ) : null}

      <div
        id="trace-panel"
        role="tabpanel"
        aria-labelledby={`trace-tab-${selectedScenario}`}
        className="trace-grid"
      >
        <div className="trace-main">
          {record ? (
            <>
              <TraceTable record={record} animate={animate} />
              <p className="footnote">
                Recorded trace. Payment and receipt hashes are fixtures; the
                registry deployment is a real HSK testnet transaction.
              </p>
            </>
          ) : (
            <p className="empty">
              Select a scenario above to see the trace.
            </p>
          )}
        </div>
        {record ? <Evidence record={record} /> : null}
      </div>

      {LIVE_PAYMENT && liveHref ? (
        <LivePayment evidence={LIVE_PAYMENT} href={liveHref} />
      ) : null}
    </>
  );
}
