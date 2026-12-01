import 'dotenv/config';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  createPublicClient,
  defineChain,
  formatUnits,
  http,
  parseUnits,
} from 'viem';
import { createAccountSigner } from '../src/core/eip712.js';
import { SpendLedger } from '../src/core/ledger.js';
import { PolicyEngine, type PolicyConfig } from '../src/core/policy.js';
import {
  createViemReceiptRecorder,
  type ReceiptRecorder,
} from '../src/core/receipt.js';
import {
  PaymentOrchestrator,
  type PaymentOutcome,
  type PaymentRequest,
  type TraceEvent,
} from '../src/core/stateMachine.js';
import {
  MockHspMcpClient,
  type IHspMcpClient,
} from '../src/mcp/client.js';
import { createLiveHspMcpClient } from '../src/mcp/liveClient.js';
import type { GetChainConfigOutput } from '../src/mcp/schemas.js';
import {
  ROOT,
  closeClient,
  explorerTxUrl,
  hasFlag,
  isMockMode,
  merchantName,
  mockHash,
  payerAccount,
  payerPrivateKey,
  readPolicy,
  requireAddress,
  requireEnv,
  resolveToken,
  sellerAddress,
  writeJsonFile,
} from './lib/common.js';

const EVIDENCE_PATH =
  process.env.HSP_LIVE_EVIDENCE_PATH?.trim() ||
  path.join(ROOT, 'data', 'live-evidence.json');
const SUMMARY_PATH =
  process.env.HSP_LIVE_BATCH_SUMMARY_PATH?.trim() ||
  path.join(ROOT, 'evidence', 'tx', 'live-batch-summary.json');
const CHECKPOINT_DIR =
  process.env.HSP_LIVE_BATCH_CHECKPOINT_DIR?.trim() ||
  path.join(ROOT, 'data', 'live-batch-checkpoints');
const LEDGER_PATH =
  process.env.HSP_LIVE_BATCH_LEDGER_PATH?.trim() ||
  path.join(ROOT, 'data', 'spend-ledger.json');
const HSK_EXPLORER_URL =
  process.env.HSK_EXPLORER_URL?.trim() ||
  'https://testnet-explorer.hskchain.net';
const SEPOLIA_RPC_URL =
  process.env.SEPOLIA_RPC_URL?.trim() ||
  'https://ethereum-sepolia-rpc.publicnode.com';

const VALID_AMOUNTS_USDC = ['0.001', '0.0015', '0.002', '0.0025'] as const;

type ScenarioKind = 'valid' | 'over-max' | 'untrusted-merchant';

interface Scenario {
  id: string;
  kind: ScenarioKind;
  merchantName: string;
  amountRaw: string;
  amountLabel: string;
  note: string;
}

interface BatchRun {
  id: string;
  intent: {
    merchantName: string;
    token: string;
    amountRaw: string;
    amountLabel: string;
    payTo: string;
    note: string;
  };
  verdict: 'SETTLED' | 'POLICY_BLOCKED';
  mode: 'live' | 'mock';
  paymentTxHash?: string;
  receiptTxHash?: string;
  sepoliaExplorerUrl?: string;
  hskExplorerUrl?: string;
  timestamp: string;
}

interface DetailedRun extends BatchRun {
  reason?: string;
  states: string[];
  sessionCounters: Record<string, number>;
  trace: TraceEvent[];
  outcome: PaymentOutcome;
}

interface LiveEvidenceDocument {
  txHash?: string;
  explorerUrl?: string;
  chainName?: string;
  receiptTxHash?: string;
  receiptExplorerUrl?: string;
  receiptChainName?: string;
  runs?: BatchRun[];
  [key: string]: unknown;
}

function mockReceiptRecorder(): ReceiptRecorder {
  return {
    async record(params) {
      return {
        txHash: mockHash(
          `receipt:${params.paymentRequestId}:${params.merchantName}`,
        ),
      };
    },
  };
}

function liveReceiptRecorder(): ReceiptRecorder {
  const receiptChainId = Number(
    process.env.RECEIPT_CHAIN_ID?.trim() || requireEnv('CHAIN_ID'),
  );

  if (!Number.isSafeInteger(receiptChainId) || receiptChainId <= 0) {
    throw new Error('CHAIN_ID (receipt chain) must be a positive safe integer');
  }

  return createViemReceiptRecorder({
    chain: defineChain({
      id: receiptChainId,
      name: process.env.RECEIPT_CHAIN_NAME?.trim() || 'HashKey Chain Testnet',
      nativeCurrency: { name: 'Native', symbol: 'NATIVE', decimals: 18 },
      rpcUrls: {
        default: {
          http: [process.env.RECEIPT_RPC_URL?.trim() || requireEnv('RPC_URL')],
        },
      },
    }),
    rpcUrl: process.env.RECEIPT_RPC_URL?.trim() || requireEnv('RPC_URL'),
    privateKey: payerPrivateKey(),
    registryAddress: requireAddress('RECEIPT_REGISTRY_ADDRESS'),
  });
}

async function verifyOnChainPayment(txHash: string): Promise<void> {
  const publicClient = createPublicClient({
    transport: http(SEPOLIA_RPC_URL, { timeout: 20_000 }),
  });
  const receipt = await publicClient.getTransactionReceipt({
    hash: txHash as `0x${string}`,
  });

  if (receipt.status !== 'success') {
    throw new Error(`Sepolia payment transaction reverted: ${txHash}`);
  }
}

function buildScenarios(
  tokenDecimals: number,
  policy: PolicyConfig,
  trustedMerchant: string,
): Scenario[] {
  const valid = VALID_AMOUNTS_USDC.map<Scenario>((amount, index) => ({
    id: `live-valid-${String(index + 1).padStart(3, '0')}`,
    kind: 'valid',
    merchantName: trustedMerchant,
    amountRaw: parseUnits(amount, tokenDecimals).toString(),
    amountLabel: `${amount} USDC`,
    note: `Valid micro-payment #${index + 1}`,
  }));

  const overMaxRaw = policy.maxTxAmount + 1n;

  return [
    ...valid,
    {
      id: 'live-block-over-max',
      kind: 'over-max',
      merchantName: trustedMerchant,
      amountRaw: overMaxRaw.toString(),
      amountLabel: `${formatUnits(overMaxRaw, tokenDecimals)} USDC`,
      note: 'Amount is one base unit above maxTxAmount',
    },
    {
      id: 'live-block-untrusted-merchant',
      kind: 'untrusted-merchant',
      merchantName: 'untrusted_merchant',
      amountRaw: parseUnits('0.001', tokenDecimals).toString(),
      amountLabel: '0.001 USDC',
      note: 'Merchant is not present in allowedMerchants',
    },
  ];
}

function observeClient(
  client: IHspMcpClient,
  counters: Record<string, number>,
): IHspMcpClient {
  const count = <T>(name: string, call: () => Promise<T>): Promise<T> => {
    counters[name] = (counters[name] ?? 0) + 1;
    return call();
  };

  return {
    get_chain_config: (input) =>
      count('get_chain_config', () => client.get_chain_config(input)),
    create_order: (input) =>
      count('create_order', () => client.create_order(input)),
    get_order: (input) => count('get_order', () => client.get_order(input)),
    prepare_payment: (input) =>
      count('prepare_payment', () => client.prepare_payment(input)),
    finalize_payment: (input) =>
      count('finalize_payment', () => client.finalize_payment(input)),
    estimate_fee: (input) =>
      count('estimate_fee', () => client.estimate_fee(input)),
    submit_payment: (input) =>
      count('submit_payment', () => client.submit_payment(input)),
    query_payment: (input) =>
      count('query_payment', () => client.query_payment(input)),
    close: async () => {
      await client.close?.();
    },
  };
}

function readEvidence(): LiveEvidenceDocument {
  try {
    const parsed = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8')) as unknown;

    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const document = parsed as LiveEvidenceDocument;
      return {
        ...document,
        runs: Array.isArray(document.runs) ? document.runs : [],
      };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  return { runs: [] };
}

function seedLegacyRun(document: LiveEvidenceDocument): BatchRun[] {
  const runs = [...(document.runs ?? [])];

  if (
    runs.length === 0 &&
    typeof document.txHash === 'string' &&
    typeof document.receiptTxHash === 'string'
  ) {
    runs.push({
      id: 'live-legacy-001',
      intent: {
        merchantName: 'kolit_vlom',
        token: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
        amountRaw: 'unknown',
        amountLabel: 'original live run',
        payTo: '0xb61e063d4E31b8A75716980161172162e8bc4B14',
        note: 'Original first live run preserved from the legacy evidence fields.',
      },
      verdict: 'SETTLED',
      mode: 'live',
      paymentTxHash: document.txHash,
      receiptTxHash: document.receiptTxHash,
      sepoliaExplorerUrl: document.explorerUrl,
      hskExplorerUrl: document.receiptExplorerUrl,
      timestamp: '2026-11-29T17:07:03.000Z',
    });
  }

  return runs;
}

function writeEvidence(runs: BatchRun[]): void {
  const existing = readEvidence();
  writeJsonFile(EVIDENCE_PATH, {
    ...existing,
    runs,
  });
}

function writeSummary(summary: {
  generatedAt: string;
  mode: 'live' | 'mock';
  config: GetChainConfigOutput;
  token: { address: string; symbol: string; decimals: number };
  payer: string;
  policy: {
    maxTxAmount: string;
    dailyLimit: string;
    allowedMerchants: string[];
    allowedTokens: string[];
  };
  totals: {
    runs: number;
    settled: number;
    policyBlocked: number;
    failed: number;
  };
  runs: DetailedRun[];
}): void {
  writeJsonFile(SUMMARY_PATH, summary);
}

function sepoliaTxUrl(
  config: GetChainConfigOutput,
  hash: string | undefined,
): string | undefined {
  const fromConfig = explorerTxUrl(config, hash);

  if (fromConfig || !hash) {
    return fromConfig;
  }

  return Number(config.chain_id) === 11155111
    ? `https://sepolia.etherscan.io/tx/${hash}`
    : undefined;
}

function shortHash(hash: string | undefined, head = 10, tail = 8): string {
  if (!hash) {
    return '—';
  }
  return hash.length <= head + tail + 1
    ? hash
    : `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

function printSummaryTable(
  rows: BatchRun[],
  files: { evidence: string; summary: string },
): void {
  const headers = [
    'ID',
    'VERDICT',
    'AMOUNT',
    'MERCHANT',
    'PAYMENT TX',
    'RECEIPT TX',
  ];
  const values = rows.map((run) => [
    run.id,
    run.verdict,
    run.intent.amountLabel,
    run.intent.merchantName,
    shortHash(run.paymentTxHash),
    shortHash(run.receiptTxHash),
  ]);
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...values.map((row) => row[index].length)),
  );
  const format = (row: string[]): string =>
    row.map((value, index) => value.padEnd(widths[index])).join('  ');

  console.log('');
  console.log(format(headers));
  console.log(widths.map((width) => '─'.repeat(width)).join('  '));
  for (const row of values) {
    console.log(format(row));
  }
  console.log('');
  console.log(`Evidence: ${files.evidence}`);
  console.log(`Raw summary: ${files.summary}`);
}

function expectedBlockReason(kind: ScenarioKind): string {
  return kind === 'over-max' ? 'EXCEEDS_MAX_TX' : 'UNTRUSTED_MERCHANT';
}

async function main(): Promise<void> {
  const mock = isMockMode();
  const mode: 'live' | 'mock' = mock ? 'mock' : 'live';
  const client: IHspMcpClient = mock
    ? new MockHspMcpClient({
        scenario: 'happy',
        merchantName: merchantName(),
        profile: 'sepolia',
      })
    : createLiveHspMcpClient();

  try {
    const config = await client.get_chain_config({});
    const token = resolveToken(config);
    const payer = payerAccount(mock);
    const policyFile = readPolicy();

    if (
      !policyFile.allowedTokens.some(
        (allowed) => allowed.toLowerCase() === token.address.toLowerCase(),
      )
    ) {
      throw new Error(
        `Token ${token.address} is not in data/policy.json allowedTokens`,
      );
    }

    const policy: PolicyConfig = {
      maxTxAmount: BigInt(policyFile.maxTxAmount),
      dailyLimit: BigInt(policyFile.dailyLimit),
      allowedMerchants: policyFile.allowedMerchants,
      allowedTokens: policyFile.allowedTokens,
    };
    const policyEngine = new PolicyEngine(policy);
    const ledger = new SpendLedger({ filePath: LEDGER_PATH });
    const receiptRecorder = mock
      ? mockReceiptRecorder()
      : liveReceiptRecorder();
    const scenarios = buildScenarios(
      token.decimals,
      policy,
      merchantName(),
    );
    const payTo = sellerAddress(mock);
    const existing = readEvidence();
    const runs = seedLegacyRun(existing);
    const detailedRuns: DetailedRun[] = [];
    const completedScenarios = new Set<string>();

    for (const run of runs) {
      for (const scenario of scenarios) {
        if (run.id.startsWith(`${scenario.id}-`)) {
          completedScenarios.add(scenario.id);
        }
      }
    }

    const batchTimestamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
    mkdirSync(CHECKPOINT_DIR, { recursive: true });

    const parallel =
      hasFlag('--parallel') ||
      process.env.HSP_LIVE_BATCH_PARALLEL?.trim() === '1';
    const activeScenarios = scenarios
      .map((scenario, index) => ({ scenario, index }))
      .filter(({ scenario }) => !completedScenarios.has(scenario.id));

    // Receipts all use the same HSK account, so serialise them to avoid
    // nonce collisions when valid payments settle in parallel.
    const serialRecorder: ReceiptRecorder = {
      record(params) {
        const result = receiptChain.then(() => receiptRecorder.record(params));
        receiptChain = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    };
    let receiptChain: Promise<void> = Promise.resolve();
    let persistChain: Promise<void> = Promise.resolve();

    const persistRun = (run: BatchRun, detail: DetailedRun): Promise<void> => {
      persistChain = persistChain.then(() => {
        runs.push(run);
        detailedRuns.push(detail);
        // Persist after every run so a later failure never loses evidence.
        writeEvidence(runs);
        console.log(
          `${run.id} -> ${run.verdict}` +
            (detail.reason ? ` (${detail.reason})` : ''),
        );
      });
      return persistChain;
    };

    const runScenario = async (
      scenario: Scenario,
      index: number,
    ): Promise<void> => {
      const counters: Record<string, number> = {};
      const trace: TraceEvent[] = [];
      const request: PaymentRequest = {
        merchantName: scenario.merchantName,
        token: token.address,
        amountRaw: scenario.amountRaw,
        payTo,
        metadata: {
          mode,
          source: 'live-batch',
          scenario: scenario.id,
          note: scenario.note,
        },
      };
      const checkpointPath = path.join(
        CHECKPOINT_DIR,
        `${scenario.id}-${batchTimestamp}.json`,
      );
      const scenarioLedger = parallel
        ? new SpendLedger({
            filePath: path.join(
              ROOT,
              'data',
              'live-batch-ledgers',
              `${scenario.id}-${batchTimestamp}.json`,
            ),
          })
        : ledger;
      const orchestrator = new PaymentOrchestrator({
        client: observeClient(client, counters),
        policy: policyEngine,
        ledger: scenarioLedger,
        signer: createAccountSigner(payer),
        merchantName: scenario.merchantName,
        receiptRecorder: serialRecorder,
        lastPaymentPath: checkpointPath,
        force: hasFlag('--force'),
        onTrace(event) {
          trace.push(event);
        },
      });

      let outcome = await orchestrator.execute(request);
      const failedEvent = trace.find((event) => event.toState === 'FAILED');
      const failureMessage =
        typeof failedEvent?.meta?.error === 'string'
          ? failedEvent.meta.error
          : '';
      const timeoutFailure =
        outcome.state !== 'SETTLED' &&
        (outcome.reason === 'POLL_TIMEOUT' ||
          /(?:10003|payment timeout)/i.test(failureMessage));

      // The QA gateway can return 10003 once Sepolia finality outlasts its own
      // wait window even though the transfer already succeeded on-chain. Prove
      // the payment with the Sepolia receipt, then anchor the HSK receipt.
      if (scenario.kind === 'valid' && timeoutFailure && outcome.txSignature) {
        if (!mock) {
          await verifyOnChainPayment(outcome.txSignature);
        }

        let amountRaw = scenario.amountRaw;

        try {
          const record = JSON.parse(
            readFileSync(checkpointPath, 'utf8'),
          ) as { token_total_raw?: unknown };
          if (typeof record.token_total_raw === 'string') {
            amountRaw = record.token_total_raw;
          }
        } catch {
          // Keep the planned amount if the checkpoint is unavailable.
        }

        const receipt = await serialRecorder.record({
          paymentRequestId: outcome.paymentRequestId ?? '',
          merchantName: scenario.merchantName,
          token: token.address as `0x${string}`,
          amount: BigInt(amountRaw),
        });
        const reconciledTrace: TraceEvent = {
          timestamp: new Date().toISOString(),
          fromState: 'FAILED',
          toState: 'SETTLED',
          meta: {
            reconciled: 'ONCHAIN_VERIFIED',
            gateway_error: failureMessage || 'gateway timeout',
            tx_signature: outcome.txSignature,
          },
        };
        trace.push(reconciledTrace);
        outcome = {
          ...outcome,
          state: 'SETTLED',
          reason: undefined,
          txSignature: outcome.txSignature,
          receiptTxHash: receipt.txHash,
          amountRaw,
          trace: [...trace],
        };
      }

      const states = trace.map((event) => event.toState);
      const paymentTxHash = outcome.txSignature ?? undefined;
      const receiptTxHash = outcome.receiptTxHash ?? undefined;
      const timestamp = new Date().toISOString();
      const run: BatchRun = {
        id: `${scenario.id}-${batchTimestamp}-${String(index + 1).padStart(2, '0')}`,
        intent: {
          merchantName: scenario.merchantName,
          token: token.address,
          amountRaw: scenario.amountRaw,
          amountLabel: scenario.amountLabel,
          payTo,
          note: scenario.note,
        },
        verdict:
          scenario.kind === 'valid' ? 'SETTLED' : 'POLICY_BLOCKED',
        mode,
        ...(paymentTxHash ? { paymentTxHash } : {}),
        ...(receiptTxHash ? { receiptTxHash } : {}),
        ...(sepoliaTxUrl(config, paymentTxHash)
          ? { sepoliaExplorerUrl: sepoliaTxUrl(config, paymentTxHash) }
          : {}),
        ...(receiptTxHash
          ? { hskExplorerUrl: `${HSK_EXPLORER_URL.replace(/\/+$/, '')}/tx/${receiptTxHash}` }
          : {}),
        timestamp,
      };

      if (scenario.kind === 'valid') {
        if (outcome.state !== 'SETTLED') {
          throw new Error(
            `${scenario.id} expected SETTLED, got ${outcome.state}${
              outcome.reason ? ` (${outcome.reason})` : ''
            }`,
          );
        }
        if (!paymentTxHash) {
          throw new Error(`${scenario.id} settled without a payment tx hash`);
        }
        if (!receiptTxHash) {
          throw new Error(
            `${scenario.id} settled without a receipt tx hash${
              outcome.receiptError ? `: ${outcome.receiptError}` : ''
            }`,
          );
        }
      } else {
        const expectedReason = expectedBlockReason(scenario.kind);
        if (outcome.state !== 'FAILED' || outcome.reason !== expectedReason) {
          throw new Error(
            `${scenario.id} expected ${expectedReason}, got ${outcome.state}${
              outcome.reason ? ` (${outcome.reason})` : ''
            }`,
          );
        }
        if ((counters.create_order ?? 0) !== 0) {
          throw new Error(
            `${scenario.id} called create_order before being policy-blocked`,
          );
        }
        if (paymentTxHash || receiptTxHash) {
          throw new Error(
            `${scenario.id} was blocked but produced an on-chain transaction`,
          );
        }
      }

      run.verdict =
        scenario.kind === 'valid' ? 'SETTLED' : 'POLICY_BLOCKED';

      await persistRun(run, {
        ...run,
        reason: outcome.reason,
        states,
        sessionCounters: counters,
        trace,
        outcome,
      });
    };

    for (const scenario of scenarios) {
      if (completedScenarios.has(scenario.id)) {
        console.log(`${scenario.id} -> already in evidence, skipped`);
      }
    }

    if (parallel) {
      const results = await Promise.allSettled(
        activeScenarios.map(({ scenario, index }) =>
          runScenario(scenario, index),
        ),
      );
      const failure = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );

      if (failure !== undefined) {
        throw failure.reason;
      }
    } else {
      for (const { scenario, index } of activeScenarios) {
        await runScenario(scenario, index);
      }
    }

    await persistChain;

    const generatedAt = new Date().toISOString();
    const evidenceRuns = (readEvidence().runs ?? runs).filter(
      (run) => !run.id.startsWith('live-legacy-'),
    );
    const detailedById = new Map(
      detailedRuns.map((run) => [run.id, run] as const),
    );
    const summaryRuns: DetailedRun[] = evidenceRuns.map((run) => {
      const detailed = detailedById.get(run.id);

      if (detailed !== undefined) {
        return detailed;
      }

      return {
        ...run,
        ...(run.verdict === 'POLICY_BLOCKED'
          ? { reason: 'POLICY_BLOCKED' }
          : {}),
        states: [],
        sessionCounters: {},
        trace: [],
        outcome: {
          state: run.verdict === 'SETTLED' ? 'SETTLED' : 'FAILED',
          trace: [],
        },
      };
    });

    writeSummary({
      generatedAt,
      mode,
      config,
      token: {
        address: token.address,
        symbol: token.symbol,
        decimals: token.decimals,
      },
      payer: payer.address,
      policy: {
        maxTxAmount: policy.maxTxAmount.toString(),
        dailyLimit: policy.dailyLimit.toString(),
        allowedMerchants: [...policy.allowedMerchants],
        allowedTokens: [...policy.allowedTokens],
      },
      totals: {
        runs: summaryRuns.length,
        settled: summaryRuns.filter((run) => run.verdict === 'SETTLED')
          .length,
        policyBlocked: summaryRuns.filter(
          (run) => run.verdict === 'POLICY_BLOCKED',
        ).length,
        failed: summaryRuns.filter(
          (run) =>
            run.verdict !== 'SETTLED' && run.verdict !== 'POLICY_BLOCKED',
        ).length,
      },
      runs: summaryRuns,
    });

    printSummaryTable(runs, {
      evidence: EVIDENCE_PATH,
      summary: SUMMARY_PATH,
    });

    if (mock) {
      console.log(
        'mode=mock: no transaction was broadcast and no real receipt was recorded.',
      );
    }
  } finally {
    await closeClient(client);
  }
}

main().catch((error: unknown) => {
  console.error(
    'Live batch failed:',
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
});
