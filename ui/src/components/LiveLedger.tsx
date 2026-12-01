import { useEffect, useMemo, useState } from 'react';
import {
  createPublicClient,
  http,
  parseAbiItem,
  type Address,
  type Hex,
} from 'viem';
import { cn, shortHash } from '../lib/format';
import type { PaymentRecord, TraceEvent } from '../types';
import { staticConfig, STATIC_RECEIPT } from '../staticPreview';

const REGISTRY_ADDRESS =
  '0x5a2e50040dd7242231ee593cf61f5d34e15ef121' as const;
const REGISTRY_EXPLORER =
  'https://testnet-explorer.hskchain.net/address/0x5a2e50040dd7242231ee593cf61f5d34e15ef121';
const RPC_URL = 'https://testnet.hsk.xyz';
const SEPOLIA_TX_URL = 'https://sepolia.etherscan.io/tx/';
const HSK_TX_URL = 'https://testnet-explorer.hskchain.net/tx/';

/**
 * Deployment block for AgentReceiptRegistry (tx
 * 0xddec5941b902b99f7139338ac79562d261d6762230f327d4d88bfcb56c5e623f).
 * Used only as a lower bound when the chain is younger than the RPC window.
 */
const DEPLOYMENT_BLOCK = 36_244_481n;

/**
 * HSK Testnet's public RPC rejects wide eth_getLogs ranges. 4,999 blocks stays
 * under its limit and covers fresh receipts; known evidence receipts are also
 * read at their exact block so older runs are not missed.
 */
const RPC_BLOCK_WINDOW = 4_999n;

const RECEIPT_RECORDED = parseAbiItem(
  'event ReceiptRecorded(bytes32 indexed orderIdHash, address indexed payer, string merchantName, address token, uint256 amount, uint64 settledAt)',
);

const EVIDENCE_FILES = import.meta.glob('../../../data/live-evidence.json', {
  eager: true,
  import: 'default',
}) as Record<string, unknown>;

const TRACE_NOT_CAPTURED = 'batch summary only — trace not captured';
const ONCHAIN_FINALITY_TOOLTIP =
  'Gateway returned 10003/timeout before attribution. Finality was verified from the Sepolia ERC-20 Transfer + AuthorizationUsed events via RPC before the HSK receipt was anchored; gateway attribution is unavailable.';

export interface LiveRun {
  id: string;
  merchantName: string;
  token: string;
  amountRaw: string;
  amountLabel: string;
  verdict: string;
  paymentTxHash?: string;
  receiptTxHash?: string;
  sepoliaExplorerUrl?: string;
  hskExplorerUrl?: string;
  timestamp?: string;
  outcomeState?: 'SETTLED' | 'FAILED' | 'POLICY_BLOCKED';
  reason?: string;
  finality?: 'gateway' | 'onchain';
  attribution?: 'verified' | 'unavailable';
  trace: TraceEvent[];
  traceCaptured: boolean;
  traceNote?: string;
}

interface ChainReceipt {
  txHash: Hex;
  blockNumber: bigint;
  payer: Address;
  merchantName: string;
  token: Address;
  amount: bigint;
  settledAt: bigint;
}

type LedgerState =
  | { kind: 'loading' }
  | { kind: 'live'; receipts: ChainReceipt[] }
  | { kind: 'fallback' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function validHash(value: string | undefined): value is string {
  return Boolean(value && /^0x[0-9a-fA-F]{64}$/.test(value));
}

function readTrace(value: unknown): TraceEvent[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry) => {
    if (!isRecord(entry)) {
      return [];
    }
    const timestamp = text(entry.timestamp);
    const fromState = text(entry.fromState);
    const toState = text(entry.toState);
    if (!timestamp || !fromState || !toState) {
      return [];
    }
    return [
      {
        timestamp,
        fromState: fromState as TraceEvent['fromState'],
        toState: toState as TraceEvent['toState'],
        ...(text(entry.orderId) ? { orderId: text(entry.orderId) } : {}),
        ...(isRecord(entry.meta) ? { meta: entry.meta } : {}),
      },
    ];
  });
}

function readRuns(value: unknown): LiveRun[] {
  if (!isRecord(value) || !Array.isArray(value.runs)) {
    return [];
  }

  return value.runs.flatMap((entry) => {
    if (!isRecord(entry) || !isRecord(entry.intent)) {
      return [];
    }

    const id = text(entry.id);
    const verdict = text(entry.verdict);
    if (!id || !verdict) {
      return [];
    }

    const paymentTxHash = text(entry.paymentTxHash);
    const receiptTxHash = text(entry.receiptTxHash);
    const amountRaw = text(entry.intent.amountRaw) ?? '';
    const trace = readTrace(entry.trace);
    const outcomeState = text(entry.outcomeState);
    const finality = text(entry.finality);
    const attribution = text(entry.attribution);

    return [
      {
        id,
        merchantName: text(entry.intent.merchantName) ?? '—',
        token: text(entry.intent.token) ?? '—',
        amountRaw,
        amountLabel:
          text(entry.intent.amountLabel) ??
          (/^\d+$/.test(amountRaw) ? amountRaw : '—'),
        verdict,
        paymentTxHash: validHash(paymentTxHash) ? paymentTxHash : undefined,
        receiptTxHash: validHash(receiptTxHash) ? receiptTxHash : undefined,
        sepoliaExplorerUrl: validHash(paymentTxHash)
          ? text(entry.sepoliaExplorerUrl) ?? `${SEPOLIA_TX_URL}${paymentTxHash}`
          : undefined,
        hskExplorerUrl: validHash(receiptTxHash)
          ? text(entry.hskExplorerUrl) ?? `${HSK_TX_URL}${receiptTxHash}`
          : undefined,
        timestamp: text(entry.timestamp),
        outcomeState:
          outcomeState === 'SETTLED' ||
          outcomeState === 'FAILED' ||
          outcomeState === 'POLICY_BLOCKED'
            ? outcomeState
            : undefined,
        reason: text(entry.reason),
        finality:
          finality === 'gateway' || finality === 'onchain'
            ? finality
            : undefined,
        attribution:
          attribution === 'verified' || attribution === 'unavailable'
            ? attribution
            : undefined,
        trace,
        traceCaptured: trace.length > 0 || entry.traceCaptured === true,
        traceNote: text(entry.traceNote),
      },
    ];
  });
}

/** Builds a PaymentRecord so a real live trace uses the same Trace table. */
export function liveRunToRecord(run: LiveRun): PaymentRecord {
  const settled = run.verdict === 'SETTLED';
  const state: 'SETTLED' | 'POLICY_BLOCKED' | 'FAILED' = settled
    ? 'SETTLED'
    : run.outcomeState === 'POLICY_BLOCKED'
      ? 'POLICY_BLOCKED'
      : 'FAILED';
  const chain = staticConfig('sepolia').chain;
  const reason =
    run.reason ??
    (settled ? undefined : run.outcomeState ?? 'POLICY_BLOCKED');

  const metaText = (key: string): string | undefined => {
    for (const event of run.trace) {
      const value = isRecord(event.meta) ? event.meta[key] : undefined;
      const label = text(value);
      if (label) {
        return label;
      }
    }
    return undefined;
  };

  const orderId = run.trace.find((event) => event.orderId)?.orderId;
  const flowId = metaText('flow_id');
  const paymentRequestId = metaText('payment_request_id');
  const paymentId = metaText('payment_id');

  return {
    id: run.id,
    scenario: 'happy',
    label: 'Live recorded run',
    note: 'Captured from a live HSP QA run.',
    verdict: settled ? 'allowed' : 'blocked',
    status: state,
    request: {
      merchantName: run.merchantName,
      token: run.token,
      amountRaw: run.amountRaw,
      metadata: { mode: 'live', source: 'live-batch' },
    },
    chain,
    receipt: STATIC_RECEIPT,
    outcome: {
      state: state === 'SETTLED' ? 'SETTLED' : state,
      ...(reason ? { reason } : {}),
      ...(orderId ? { orderId } : {}),
      ...(flowId ? { flowId } : {}),
      ...(paymentRequestId ? { paymentRequestId } : {}),
      ...(paymentId ? { paymentId } : {}),
      txSignature: run.paymentTxHash ?? null,
      amountRaw: run.amountRaw,
      ...(run.receiptTxHash ? { receiptTxHash: run.receiptTxHash } : {}),
      trace: run.trace,
    },
    trace: run.trace,
    calls: {
      get_chain_config: 0,
      create_order: 0,
      get_order: 0,
      prepare_payment: 0,
      finalize_payment: 0,
      estimate_fee: 0,
      submit_payment: 0,
      query_payment: 0,
    },
    createdAt: run.timestamp ?? '',
    finishedAt: run.timestamp,
    paymentExplorerUrl: run.sepoliaExplorerUrl,
    receiptExplorerUrl: run.hskExplorerUrl,
  };
}

const LIVE_RUNS = readRuns(Object.values(EVIDENCE_FILES)[0]);

function runLabel(id: string): string {
  return id
    .replace(/^live-/, '')
    .replace(/-\d{17}(?:-\d+)?$/, '');
}

interface ReceiptArgs {
  payer?: Address;
  merchantName?: string;
  token?: Address;
  amount?: bigint;
  settledAt?: bigint;
}

async function readReceiptsFromChain(
  knownReceiptHashes: Hex[],
): Promise<ChainReceipt[]> {
  const client = createPublicClient({ transport: http(RPC_URL) });
  const latest = await client.getBlockNumber();

  // Read the exact block of each verified evidence receipt so all historical
  // runs are covered, then scan a safe recent window for newly recorded ones.
  const receiptResults = await Promise.allSettled(
    knownReceiptHashes.map((hash) =>
      client.getTransactionReceipt({ hash }),
    ),
  );

  const blocks = new Set<bigint>();
  for (const result of receiptResults) {
    if (result.status === 'fulfilled') {
      blocks.add(result.value.blockNumber);
    }
  }

  const ranges: Array<{ fromBlock: bigint; toBlock: bigint }> = [
    ...blocks,
  ].map((blockNumber) => ({ fromBlock: blockNumber, toBlock: blockNumber }));

  const recentFrom =
    latest > RPC_BLOCK_WINDOW ? latest - RPC_BLOCK_WINDOW : DEPLOYMENT_BLOCK;

  ranges.push({
    fromBlock:
      recentFrom < DEPLOYMENT_BLOCK ? DEPLOYMENT_BLOCK : recentFrom,
    toBlock: latest,
  });

  const logResults = await Promise.allSettled(
    ranges.map((range) =>
      client.getLogs({
        address: REGISTRY_ADDRESS,
        event: RECEIPT_RECORDED,
        ...range,
      }),
    ),
  );

  const seen = new Set<string>();
  const receipts: ChainReceipt[] = [];
  let anyLogSucceeded = false;

  for (const result of logResults) {
    if (result.status !== 'fulfilled') {
      continue;
    }
    anyLogSucceeded = true;

    for (const log of result.value) {
      const args = log.args as ReceiptArgs;
      const transactionHash = log.transactionHash;
      if (!transactionHash || !args.merchantName || !args.payer) {
        continue;
      }

      const key = `${transactionHash}:${log.logIndex}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);

      receipts.push({
        txHash: transactionHash,
        blockNumber: log.blockNumber,
        payer: args.payer,
        merchantName: args.merchantName,
        token: (args.token ?? '0x0000000000000000000000000000000000000000') as Address,
        amount: args.amount ?? 0n,
        settledAt: args.settledAt ?? 0n,
      });
    }
  }

  if (!anyLogSucceeded) {
    throw new Error('HSK Testnet RPC rejected every getLogs range.');
  }

  return receipts;
}

interface LiveLedgerProps {
  onSelectRun?: (run: LiveRun) => void;
}

export function LiveLedger({ onSelectRun }: LiveLedgerProps = {}) {
  const knownHashes = useMemo(
    () =>
      LIVE_RUNS.flatMap((run) =>
        validHash(run.receiptTxHash) ? [run.receiptTxHash as Hex] : [],
      ),
    [],
  );
  const [state, setState] = useState<LedgerState>({ kind: 'loading' });

  function openTrace(run: LiveRun): void {
    if (!onSelectRun) {
      return;
    }
    onSelectRun(run);
    document
      .getElementById('trace')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });

    readReceiptsFromChain(knownHashes)
      .then((receipts) => {
        if (!cancelled) {
          setState({ kind: 'live', receipts });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({ kind: 'fallback' });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [knownHashes]);

  const matched = useMemo(() => {
    if (state.kind !== 'live') {
      return new Set<string>();
    }
    return new Set(
      state.receipts.map((receipt) => receipt.txHash.toLowerCase()),
    );
  }, [state]);

  const ordered = useMemo(
    () =>
      [...LIVE_RUNS].sort((left, right) => {
        const leftRank = left.verdict === 'SETTLED' ? 0 : 1;
        const rightRank = right.verdict === 'SETTLED' ? 0 : 1;
        return leftRank - rightRank;
      }),
    [],
  );

  const settledCount = ordered.filter(
    (run) => run.verdict === 'SETTLED',
  ).length;
  const matchedCount = ordered.filter(
    (run) =>
      run.receiptTxHash && matched.has(run.receiptTxHash.toLowerCase()),
  ).length;

  const statusText =
    state.kind === 'loading'
      ? 'Reading ReceiptRecorded events from HSK Testnet RPC…'
      : state.kind === 'live'
        ? `Live RPC · ${matchedCount}/${settledCount} receipts matched · ${state.receipts.length} ReceiptRecorded event${state.receipts.length === 1 ? '' : 's'}`
        : 'Synced from verified on-chain runs';

  return (
    <section className="ledger" aria-label="Live on-chain ledger">
      <div className="ledger-head">
        <div>
          <h3>Live on-chain ledger</h3>
          <p className="panel-note">
            AgentReceiptRegistry{' '}
            <a
              className="hash"
              href={REGISTRY_EXPLORER}
              target="_blank"
              rel="noreferrer"
            >
              {shortHash(REGISTRY_ADDRESS, 10, 8)}
            </a>{' '}
            on HSK Testnet.
          </p>
        </div>
        <p className="ledger-status">
          <span
            className={
              state.kind === 'live' ? 'dot dot-ok' : 'dot dot-muted'
            }
            aria-hidden="true"
          />
          {statusText}
        </p>
      </div>

      <table className="trace-table ledger-table">
        <thead>
          <tr>
            <th scope="col">Run</th>
            <th scope="col">Merchant</th>
            <th scope="col">Amount</th>
            <th scope="col">Verdict</th>
            <th scope="col">Sepolia payment</th>
            <th scope="col">HSK receipt</th>
          </tr>
        </thead>
        <tbody>
          {ordered.map((run) => {
            const settled = run.verdict === 'SETTLED';
            const onChain = Boolean(
              run.receiptTxHash &&
                matched.has(run.receiptTxHash.toLowerCase()),
            );
            const settledOnChain = settled && run.finality === 'onchain';
            const selectable = run.trace.length > 0 && onSelectRun !== undefined;

            return (
              <tr
                key={run.id}
                className={cn(
                  settled ? undefined : 'is-failure',
                  selectable && 'ledger-row-clickable',
                )}
                tabIndex={selectable ? 0 : undefined}
                role={selectable ? 'button' : undefined}
                aria-label={
                  selectable ? `Open captured trace for ${run.id}` : undefined
                }
                title={
                  run.trace.length > 0
                    ? 'Open the captured live trace'
                    : TRACE_NOT_CAPTURED
                }
                onClick={(event) => {
                  if (!selectable) {
                    return;
                  }
                  const target = event.target as HTMLElement;
                  if (target.closest('a, button')) {
                    return;
                  }
                  openTrace(run);
                }}
                onKeyDown={(event) => {
                  if (!selectable || event.target !== event.currentTarget) {
                    return;
                  }
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    openTrace(run);
                  }
                }}
              >
                <td
                  data-label="Run"
                  className="mono ledger-run"
                  title={run.id}
                >
                  <span className="ledger-run-id">{runLabel(run.id)}</span>
                  {run.trace.length > 0 ? (
                    <span className="ledger-tag ledger-trace-open">
                      view trace
                    </span>
                  ) : (
                    <span className="ledger-tag ledger-trace-missing">
                      {run.traceNote ?? TRACE_NOT_CAPTURED}
                    </span>
                  )}
                </td>
                <td data-label="Merchant">{run.merchantName}</td>
                <td
                  data-label="Amount"
                  className="amount ledger-amount"
                >
                  {run.amountLabel}
                </td>
                <td data-label="Verdict">
                  <span
                    className={
                      settled ? 'ledger-verdict-ok' : 'ledger-verdict-bad'
                    }
                    title={
                      settledOnChain ? ONCHAIN_FINALITY_TOOLTIP : undefined
                    }
                  >
                    {settledOnChain ? 'SETTLED on-chain' : run.verdict}
                  </span>
                  {onChain && !settledOnChain ? (
                    <span className="ledger-tag">on-chain</span>
                  ) : null}
                </td>
                <td data-label="Sepolia payment">
                  {run.paymentTxHash && run.sepoliaExplorerUrl ? (
                    <a
                      className="hash"
                      href={run.sepoliaExplorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      title={run.paymentTxHash}
                    >
                      {shortHash(run.paymentTxHash, 10, 8)}
                    </a>
                  ) : (
                    <span className="ledger-muted">—</span>
                  )}
                </td>
                <td data-label="HSK receipt">
                  {run.receiptTxHash && run.hskExplorerUrl ? (
                    <a
                      className="hash"
                      href={run.hskExplorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      title={run.receiptTxHash}
                    >
                      {shortHash(run.receiptTxHash, 10, 8)}
                    </a>
                  ) : (
                    <span className="ledger-muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="ledger-note">
        {state.kind === 'fallback'
          ? 'The public RPC is unavailable from this browser (CORS or rate limit). Hashes above come from verified HSP QA runs, not a live log read.'
          : 'Receipt hashes are read from AgentReceiptRegistry events; explorer links open the real HSK Testnet and Sepolia transactions.'}
        {' '}
        Select a run with a captured trace to read its real recorded events.
        Rows without one are labelled batch summary only — trace not captured.
      </p>
    </section>
  );
}
