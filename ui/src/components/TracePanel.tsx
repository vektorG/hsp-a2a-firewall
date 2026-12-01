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
import {
  LiveLedger,
  liveRunToRecord,
  type LiveRun,
} from './LiveLedger';

const TRACE_SCENARIOS: Array<{ id: ScenarioId; label: string }> = [
  { id: 'happy', label: 'Authorized payment' },
  { id: 'tampered-quote', label: 'Tampered quote' },
  { id: 'over-limit', label: 'Daily limit' },
];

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

function mismatchAmounts(
  record: PaymentRecord,
): { expected: string; actual: string } | null {
  for (const event of record.trace) {
    const meta = metaOf(event);
    if (
      meta.reason === 'POLICY_MISMATCH' &&
      typeof meta.expected === 'string' &&
      typeof meta.actual === 'string' &&
      meta.expected !== meta.actual
    ) {
      return { expected: meta.expected, actual: meta.actual };
    }
  }
  return null;
}

function runDecisionDetails(
  record: PaymentRecord,
): Record<string, unknown> | undefined {
  for (const event of record.trace) {
    const details = decisionDetails(metaOf(event));
    if (details) {
      return details;
    }
  }
  return undefined;
}

function verdictSummary(record: PaymentRecord): string {
  if (record.status === 'running') {
    return 'Running: trace is streaming from the state machine.';
  }

  if (record.status === 'SETTLED') {
    return 'Settled: payment authorized, attributed and receipt anchored.';
  }

  const reason = record.outcome?.reason ?? 'BLOCKED';

  if (reason === 'POLICY_MISMATCH') {
    const mismatch = mismatchAmounts(record);
    if (mismatch) {
      return `Blocked before signing: quote ${amountText(record, mismatch.actual)} did not match the approved ${amountText(record, mismatch.expected)}.`;
    }
    return 'Blocked before signing: the server quote did not match the approved intent.';
  }

  if (reason === 'EXCEEDS_DAILY_LIMIT') {
    const details = runDecisionDetails(record);
    if (details) {
      return `Blocked before order creation: ${amountText(record, details.amount)} would exceed the ${amountText(record, details.dailyLimit)} daily limit.`;
    }
    return 'Blocked before order creation: the daily limit would be exceeded.';
  }

  return `Blocked before the signer: ${reason}.`;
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
      const mismatch = mismatchAmounts(record);
      if (mismatch) {
        return `Post-quote check detected the tampered ${amountText(record, mismatch.actual)} quote instead of the approved ${amountText(record, mismatch.expected)}, before signing.`;
      }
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
  const paymentTx = record.outcome?.txSignature ?? undefined;
  const receiptTx = record.outcome?.receiptTxHash;

  return (
    <aside className="evidence" aria-label="Run evidence">
      <h3>Evidence</h3>
      <dl className="evidence-list">
        <dt>Order ID</dt>
        <dd className="mono">{record.outcome?.orderId ?? 'Not created'}</dd>
        <dt>Flow</dt>
        <dd className="mono">{record.outcome?.flowId ?? 'Not created'}</dd>
        <dt>Payment</dt>
        <dd className="mono">{record.outcome?.paymentId ?? 'Not created'}</dd>
        <dt>Payment Tx</dt>
        <dd className="mono">
          {paymentTx ? (
            record.paymentExplorerUrl ? (
              <a
                className="hash"
                href={record.paymentExplorerUrl}
                target="_blank"
                rel="noreferrer"
                title={paymentTx}
              >
                {shortHash(paymentTx, 10, 8)}
              </a>
            ) : (
              shortHash(paymentTx, 10, 8)
            )
          ) : (
            'Not created'
          )}
        </dd>
        <dt>Receipt Tx</dt>
        <dd className="mono">
          {receiptTx ? (
            record.receiptExplorerUrl ? (
              <a
                className="hash"
                href={record.receiptExplorerUrl}
                target="_blank"
                rel="noreferrer"
                title={receiptTx}
              >
                {shortHash(receiptTx, 10, 8)}
              </a>
            ) : (
              shortHash(receiptTx, 10, 8)
            )
          ) : (
            'Not created'
          )}
        </dd>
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

export function TracePanel({
  record,
  activeScenario,
  running,
  onSelect,
}: TracePanelProps) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const firstRecordId = useRef(record?.id);
  const [animate, setAnimate] = useState(false);
  const [liveRun, setLiveRun] = useState<LiveRun | null>(null);
  const selectedScenario = activeScenario ?? TRACE_SCENARIOS[1].id;
  const liveRecord = liveRun ? liveRunToRecord(liveRun) : null;
  const displayedRecord = liveRecord ?? record;

  useLayoutEffect(() => {
    if (record?.id !== firstRecordId.current) {
      setAnimate(true);
    }
  }, [record?.id]);

  function selectAt(index: number): void {
    const next = (index + TRACE_SCENARIOS.length) % TRACE_SCENARIOS.length;
    setLiveRun(null);
    tabRefs.current[next]?.focus();
    onSelect(TRACE_SCENARIOS[next].id);
  }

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
            onClick={() => {
              setLiveRun(null);
              onSelect(scenario.id);
            }}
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

      {liveRun ? (
        <p className="run-note">
          <span className="dot dot-ok" aria-hidden="true" />
          Live recorded run · {liveRun.id}
        </p>
      ) : null}

      <div
        id="trace-panel"
        role="tabpanel"
        aria-labelledby={`trace-tab-${selectedScenario}`}
        className="trace-grid"
      >
        <div className="trace-main">
          {displayedRecord ? (
            <>
              <p
                className={cn(
                  'verdict',
                  displayedRecord.status === 'FAILED' ||
                    displayedRecord.status === 'POLICY_BLOCKED'
                    ? 'verdict-bad'
                    : displayedRecord.status === 'SETTLED'
                      ? 'verdict-ok'
                      : 'verdict-accent',
                )}
              >
                {verdictSummary(displayedRecord)}
              </p>
              <TraceTable record={displayedRecord} animate={animate} />
              <p className="footnote">
                {liveRun
                  ? 'Live recorded trace captured from a real HSP QA run on Sepolia. No fixture events.'
                  : 'Recorded trace. Payment and receipt hashes are fixtures; the registry deployment is a real HSK testnet transaction.'}
              </p>
            </>
          ) : (
            <p className="empty">
              Select a scenario above to see the trace.
            </p>
          )}
        </div>
        {displayedRecord ? <Evidence record={displayedRecord} /> : null}
      </div>

      <LiveLedger onSelectRun={setLiveRun} />
    </>
  );
}
