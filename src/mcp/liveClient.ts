import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { Address } from 'viem';
import { HspMcpError, isHspMcpError, type IHspMcpClient } from './client.js';
import {
  HSP_ERROR_CODES,
  hspToolSchemas,
  type CreateOrderInput,
  type CreateOrderOutput,
  type EstimateFeeInput,
  type EstimateFeeOutput,
  type FinalizePaymentInput,
  type FinalizePaymentOutput,
  type GetChainConfigInput,
  type GetChainConfigOutput,
  type GetOrderInput,
  type NetworkConfig,
  type GetOrderOutput,
  type HspToolName,
  type PreparePaymentInput,
  type PreparePaymentOutput,
  type QueryPaymentInput,
  type QueryPaymentOutput,
  type SubmitPaymentInput,
  type SubmitPaymentOutput,
  type TokenConfig,
} from './schemas.js';

export const DEFAULT_HSP_MCP_URL = 'https://mcp-qa.hashkeymerchant.com/';
export const DEFAULT_CALL_TIMEOUT_MS = 30_000;
export const DEFAULT_READ_RETRIES = 2;
export const DEFAULT_RETRY_BACKOFF_MS = 250;

/**
 * The live QA catalogue advertises several networks. Normalization defaults to
 * Ethereum Sepolia (11155111) and USDC, matching the official QA rail.
 */
export const DEFAULT_LIVE_CHAIN_ID = 11155111;
export const DEFAULT_LIVE_TOKEN_SYMBOL = 'USDC';

export interface ChainConfigSelection {
  /** Overrides `process.env.HSP_CHAIN_ID`. */
  chainId?: number | string;
  /** Overrides `process.env.HSP_TOKEN_SYMBOL`. */
  tokenSymbol?: string;
}

function parseChainId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();

    if (/^0x[0-9a-fA-F]+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed.slice(2), 16);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }

    if (/^[0-9]+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return undefined;
}

/**
 * Normalizes `get_chain_config` into the internal single-chain `ChainConfig`
 * shape.
 *
 * - Legacy `{ chain_id, token }` payloads are returned unchanged (with the
 *   `tokens[0] -> token` convenience fallback preserved).
 * - Live `{ networks, tokens }` catalogues select the target chain from
 *   `selection.chainId` / `HSP_CHAIN_ID` (default 11155111) and the token from
 *   `selection.tokenSymbol` / `HSP_TOKEN_SYMBOL` (default USDC).
 */
export function normalizeChainConfigOutput(
  raw: unknown,
  selection: ChainConfigSelection = {},
): GetChainConfigOutput {
  if (!isRecord(raw)) {
    throw new HspMcpError(
      'PARSE_ERROR',
      'HSP MCP get_chain_config returned a non-object payload',
      { raw },
    );
  }

  const tokens = Array.isArray(raw.tokens)
    ? raw.tokens.filter(isRecord)
    : [];
  const hasCatalogShape =
    raw.token === undefined && 'networks' in raw && tokens.length > 0;

  if (!hasCatalogShape) {
    if (raw.token !== undefined) {
      return raw as GetChainConfigOutput;
    }
    if (tokens.length > 0) {
      return { ...raw, token: tokens[0] } as GetChainConfigOutput;
    }

    throw new HspMcpError(
      'PARSE_ERROR',
      'HSP MCP get_chain_config did not advertise a token',
      { raw },
    );
  }

  const networks = Array.isArray(raw.networks)
    ? raw.networks.filter(isRecord)
    : [];

  const requestedChainId =
    parseChainId(selection.chainId) ??
    parseChainId(process.env.HSP_CHAIN_ID) ??
    DEFAULT_LIVE_CHAIN_ID;
  const requestedSymbol = (
    selection.tokenSymbol ??
    process.env.HSP_TOKEN_SYMBOL ??
    DEFAULT_LIVE_TOKEN_SYMBOL
  ).toUpperCase();

  const network =
    networks.find(
      (candidate) => parseChainId(candidate.chain_id) === requestedChainId,
    ) ?? networks[0];

  const selectedChainId =
    parseChainId(network?.chain_id) ?? requestedChainId;

  const chainTokens = tokens.filter(
    (candidate) => parseChainId(candidate.chain_id) === selectedChainId,
  );
  const candidatePool = chainTokens.length > 0 ? chainTokens : tokens;
  const token =
    candidatePool.find(
      (candidate) =>
        typeof candidate.symbol === 'string' &&
        candidate.symbol.toUpperCase() === requestedSymbol,
    ) ??
    chainTokens[0] ??
    tokens.find(
      (candidate) =>
        typeof candidate.symbol === 'string' &&
        candidate.symbol.toUpperCase() === requestedSymbol,
    ) ??
    tokens[0];

  if (token === undefined) {
    throw new HspMcpError(
      'PARSE_ERROR',
      'HSP MCP get_chain_config catalogue did not contain a usable token',
      { raw },
    );
  }

  const effectiveChainId = parseChainId(token.chain_id) ?? selectedChainId;
  const sameChainTokens = tokens.filter(
    (candidate) => parseChainId(candidate.chain_id) === effectiveChainId,
  );
  const orderedTokens = [
    token,
    ...sameChainTokens.filter((candidate) => candidate !== token),
  ];

  const paymentProtocol =
    typeof token.payment_protocol === 'string'
      ? token.payment_protocol
      : undefined;
  const usesPermit2 =
    paymentProtocol !== undefined &&
    paymentProtocol.toLowerCase().includes('permit2');
  const permit2Spender =
    typeof token.permit2_spender === 'string'
      ? token.permit2_spender
      : undefined;

  const normalizedNetworks: NetworkConfig[] | undefined =
    networks.length > 0 ? (networks as NetworkConfig[]) : undefined;

  return {
    ...raw,
    chain_id: effectiveChainId,
    chain_name:
      (typeof network?.display_name === 'string'
        ? network.display_name
        : undefined) ??
      (typeof network?.name === 'string' ? network.name : undefined) ??
      `chain-${effectiveChainId}`,
    token,
    tokens: orderedTokens,
    networks: normalizedNetworks ?? [],
    ...(permit2Spender !== undefined ? { permit2_spender: permit2Spender } : {}),
    ...(usesPermit2 && permit2Spender !== undefined
      ? { permit2: permit2Spender }
      : {}),
    ...(paymentProtocol !== undefined
      ? { payment_protocol: paymentProtocol }
      : {}),
  } as GetChainConfigOutput;
}

/**
 * Tools that are safe to retry. Everything that creates an order, prepares a
 * signature payload or submits a payment is NEVER auto-retried (a retry could
 * duplicate an order or a transfer).
 */
export const READ_ONLY_TOOLS: readonly HspToolName[] = [
  'get_chain_config',
  'get_order',
  'query_payment',
  'estimate_fee',
];

/** The raw shape returned by a transport's `callTool` (MCP CallToolResult). */
export interface McpToolResult {
  content?: Array<{ type?: string; text?: string; [key: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
  [key: string]: unknown;
}

/**
 * Minimal transport seam. The default implementation wraps the official
 * `@modelcontextprotocol/sdk` Client + StreamableHTTPClientTransport; tests
 * inject an in-memory mock so no live gateway call is ever made.
 */
export interface HspMcpTransport {
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<McpToolResult>;
  close?(): Promise<void>;
}

export interface LiveHspMcpClientOptions {
  /** Defaults to `HSP_MCP_URL` or the QA gateway. */
  url?: string;
  /** Test seam: bypass the SDK with a mock transport. */
  transport?: HspMcpTransport;
  /** Per-call timeout. Defaults to 30s. */
  timeoutMs?: number;
  /** Retries for idempotent reads only. Defaults to 2. */
  maxReadRetries?: number;
  /** Exponential backoff base. Defaults to 250ms. */
  retryBackoffMs?: number;
  /** Injectable sleep for deterministic tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Overrides `HSP_CHAIN_ID` when normalizing the live catalogue. */
  chainId?: number | string;
  /** Overrides `HSP_TOKEN_SYMBOL` when normalizing the live catalogue. */
  tokenSymbol?: string;
}

type ErrorCode = HspMcpError['code'];

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Wraps the SDK client as the transport seam used by `LiveHspMcpClient`. */
function createSdkTransport(transport: Transport): HspMcpTransport {
  let clientPromise: Promise<Client> | null = null;

  const getClient = (): Promise<Client> => {
    clientPromise ??= (async () => {
      const client = new Client(
        { name: 'hsp-a2a-firewall', version: '0.1.0' },
        { capabilities: {} },
      );
      await client.connect(transport);
      return client;
    })();

    return clientPromise;
  };

  return {
    async callTool(name, args, options) {
      const client = await getClient();
      return client.callTool(
        { name, arguments: args },
        undefined,
        options,
      ) as Promise<McpToolResult>;
    },
    async close() {
      if (clientPromise !== null) {
        await (await clientPromise).close();
      }
    },
  };
}

/** Extracts the textual JSON payload from an MCP tool result. */
function extractPayload(result: McpToolResult): unknown {
  if (Array.isArray(result.content)) {
    for (const item of result.content) {
      if (
        item !== null &&
        typeof item === 'object' &&
        item.type === 'text' &&
        typeof item.text === 'string'
      ) {
        return item.text;
      }
    }
  }

  if (result.structuredContent !== undefined) {
    return result.structuredContent;
  }

  return undefined;
}

function parseJsonPayload(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Live wire adapters (`docs/live-schemas.json`)
// ---------------------------------------------------------------------------

/** The only method advertised by the live x402 rail. */
const LIVE_SUPPORTED_METHODS = 'https://www.x402.org/';

/** Default UTC lifetime of a locally generated CartMandate. */
const CART_EXPIRY_MS = 15 * 60_000;

const LIVE_STATUS_VALUES = new Set([
  'submitted',
  'verified',
  'processing',
  'included',
  'timeout',
  'payment-required',
  'payment-submitted',
  'payment-verified',
  'payment-processing',
  'payment-timeout',
  'payment-included',
  'payment-safe',
  'payment-finalized',
  'payment-failed',
]);

const DEFAULT_NETWORK_NAMES: Record<number, string> = {
  1: 'Ethereum',
  133: 'HSK Testnet',
  11155111: 'Ethereum Sepolia',
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The live Gateway may encode `eip712.domain.chainId` as a `0x`-hex string
 * (`"0xaa36a7"`). Signing and quote verification must always receive a number,
 * so normalize the domain while leaving the rest of the typed data untouched.
 */
function normalizeServerTypedDataChainId(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const typedData = asRecord(raw.eip712);
  const domain = typedData !== undefined ? asRecord(typedData.domain) : undefined;

  if (typedData === undefined || domain === undefined) {
    return raw;
  }

  const chainId = parseChainId(domain.chainId);

  if (chainId === undefined || chainId === domain.chainId) {
    return raw;
  }

  return {
    ...raw,
    eip712: {
      ...typedData,
      domain: { ...domain, chainId },
    },
  };
}

/** Copies only the keys the live schema allows, dropping every legacy field. */
function pick(
  source: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};

  for (const key of keys) {
    if (source[key] !== undefined) {
      picked[key] = source[key];
    }
  }

  return picked;
}

function normalizePaymentStatus(value: unknown): string | undefined {
  return typeof value === 'string' && LIVE_STATUS_VALUES.has(value)
    ? value
    : undefined;
}

/** Formats a base-unit integer string as a decimal string (no float math). */
function formatUnits(value: string | undefined, decimals: number): string {
  const raw = typeof value === 'string' && /^[0-9]+$/.test(value) ? value : '0';

  if (!Number.isInteger(decimals) || decimals <= 0) {
    return raw;
  }

  const padded = raw.padStart(decimals + 1, '0');
  const whole = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/, '');

  return fraction.length > 0 ? `${whole}.${fraction}` : whole;
}

/** Parses a decimal USD/token string back into base units without floats. */
function parseUnits(
  value: string | undefined,
  decimals: number,
): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();

  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(trimmed)) {
    return undefined;
  }

  const [whole = '0', fraction = ''] = trimmed.split('.');

  if (!Number.isInteger(decimals) || decimals <= 0) {
    return whole.replace(/^0+(?=\d)/, '') || '0';
  }

  if (fraction.length > decimals) {
    return undefined;
  }

  const padded = fraction.padEnd(decimals, '0');
  const raw = `${whole}${padded}`.replace(/^0+(?=\d)/, '');

  return raw.length > 0 ? raw : '0';
}

function rfc3339(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function envDecimals(): number | undefined {
  const raw = process.env.HSP_TOKEN_DECIMALS?.trim();

  if (raw === undefined || !/^[0-9]+$/.test(raw)) {
    return undefined;
  }

  const parsed = Number(raw);

  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

interface LiveOrderContext {
  orderId: string;
  paymentRequestId?: string;
  flowId?: string;
  merchantName?: string;
  token?: string;
  amountRaw?: string;
  tokenTotalRaw?: string;
  quoteExpiresAt?: string;
  payTo?: string;
  protocol?: string;
  cartMandate?: Record<string, unknown>;
}

interface LivePreparedContext {
  orderId?: string;
  flowId?: string;
  paymentRequestId?: string;
  merchantName?: string;
  cartHash?: string;
  paymentPayload?: Record<string, unknown>;
  paymentMandateContents?: Record<string, unknown>;
  payer?: string;
  payTo?: string;
  tokenTotalRaw?: string;
  quoteExpiresAt?: string;
}

interface LivePaymentContext {
  paymentId: string;
  paymentRequestId?: string;
  flowId?: string;
  orderId?: string;
  paymentMandateJson: string;
}

/** Pulls a server error code out of SDK/thrown error shapes. */
function extractServerCode(error: unknown): ErrorCode | undefined {
  if (isHspMcpError(error)) {
    return error.code;
  }

  if (!isRecord(error)) {
    return undefined;
  }

  if (isRecord(error.data)) {
    const nested = error.data.code;
    if (typeof nested === 'number') {
      return nested;
    }
    if (typeof nested === 'string' && /^[0-9]+$/.test(nested)) {
      return Number(nested);
    }
  }

  if (typeof error.code === 'number') {
    return error.code;
  }
  if (typeof error.code === 'string' && /^[0-9]+$/.test(error.code)) {
    return Number(error.code);
  }

  return undefined;
}

function extractMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (isRecord(error) && typeof error.message === 'string') {
    return error.message;
  }
  return fallback;
}

/**
 * Live HSP MCP client backed by the official MCP SDK.
 *
 * - Every result is a text JSON payload validated against `schemas.ts`.
 * - Validation failures raise `PARSE_ERROR` with the raw payload attached.
 * - Error `30043` maps to `QUOTE_EXPIRED` so the orchestrator's existing
 *   re-quote path is reused.
 * - 30s per-call timeout. Only idempotent reads retry (max 2, backoff).
 * - `get_chain_config` is cached for the lifetime of the client.
 */
export class LiveHspMcpClient implements IHspMcpClient {
  readonly url: string;

  readonly #transport: HspMcpTransport;
  readonly #timeoutMs: number;
  readonly #maxReadRetries: number;
  readonly #retryBackoffMs: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #chainSelection: ChainConfigSelection;
  #chainConfig?: GetChainConfigOutput;

  /** Live flow state used to translate the orchestrator's legacy calls. */
  readonly #pendingCarts = new Map<string, LiveOrderContext>();
  readonly #ordersByOrderId = new Map<string, LiveOrderContext>();
  readonly #ordersByFlow = new Map<string, LiveOrderContext>();
  readonly #ordersByPaymentRequest = new Map<string, LiveOrderContext>();
  readonly #preparedByFlow = new Map<string, LivePreparedContext>();
  readonly #preparedByPaymentRequest = new Map<string, LivePreparedContext>();
  readonly #paymentsByPaymentId = new Map<string, LivePaymentContext>();
  readonly #paymentsByOrderId = new Map<string, LivePaymentContext>();
  readonly #paymentsByPaymentRequest = new Map<string, LivePaymentContext>();
  #lastOrder?: LiveOrderContext;
  #lastPrepared?: LivePreparedContext;
  #lastPayment?: LivePaymentContext;

  constructor(options: LiveHspMcpClientOptions = {}) {
    this.url = options.url ?? process.env.HSP_MCP_URL ?? DEFAULT_HSP_MCP_URL;
    this.#transport =
      options.transport ??
      createSdkTransport(new StreamableHTTPClientTransport(new URL(this.url)));
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    this.#maxReadRetries = options.maxReadRetries ?? DEFAULT_READ_RETRIES;
    this.#retryBackoffMs =
      options.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
    this.#sleep = options.sleep ?? defaultSleep;
    this.#chainSelection = {
      chainId: options.chainId,
      tokenSymbol: options.tokenSymbol,
    };
  }

  // ---- Cached chain configuration (R5: runtime-only values). ------------

  get chain_id(): number | undefined {
    return this.#chainConfig?.chain_id;
  }

  get tokens(): TokenConfig[] {
    if (!this.#chainConfig) {
      return [];
    }

    const advertised = this.#chainConfig.tokens;
    if (advertised !== undefined && advertised.length > 0) {
      return advertised;
    }

    return [this.#chainConfig.token];
  }

  get payment_protocol(): string | undefined {
    return this.#chainConfig?.payment_protocol;
  }

  get gas_fee_advanced(): boolean | undefined {
    return this.#chainConfig?.gas_fee_advanced;
  }

  // ---- IHspMcpClient ---------------------------------------------------

  async get_chain_config(
    input: GetChainConfigInput = {},
  ): Promise<GetChainConfigOutput> {
    if (this.#chainConfig !== undefined) {
      return this.#chainConfig;
    }

    const config = (await this.#invoke(
      'get_chain_config',
      input,
    )) as GetChainConfigOutput;
    this.#chainConfig = config;
    return config;
  }

  async create_order(input: CreateOrderInput): Promise<CreateOrderOutput> {
    return (await this.#invoke('create_order', input)) as CreateOrderOutput;
  }

  async get_order(input: GetOrderInput): Promise<GetOrderOutput> {
    return (await this.#invoke('get_order', input)) as GetOrderOutput;
  }

  async prepare_payment(
    input: PreparePaymentInput,
  ): Promise<PreparePaymentOutput> {
    return (await this.#invoke(
      'prepare_payment',
      input,
    )) as PreparePaymentOutput;
  }

  async finalize_payment(
    input: FinalizePaymentInput,
  ): Promise<FinalizePaymentOutput> {
    return (await this.#invoke(
      'finalize_payment',
      input,
    )) as FinalizePaymentOutput;
  }

  async estimate_fee(input: EstimateFeeInput): Promise<EstimateFeeOutput> {
    return (await this.#invoke('estimate_fee', input)) as EstimateFeeOutput;
  }

  async submit_payment(
    input: SubmitPaymentInput,
  ): Promise<SubmitPaymentOutput> {
    return (await this.#invoke(
      'submit_payment',
      input,
    )) as SubmitPaymentOutput;
  }

  async query_payment(input: QueryPaymentInput): Promise<QueryPaymentOutput> {
    return (await this.#invoke(
      'query_payment',
      input,
    )) as QueryPaymentOutput;
  }

  /** Generic entry point; named methods delegate here. */
  async callTool(
    name: HspToolName,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    return this.#invoke(name, args);
  }

  async close(): Promise<void> {
    await this.#transport.close?.();
  }

  // ---- Internals -------------------------------------------------------

  async #invoke(
    name: HspToolName,
    input: unknown,
  ): Promise<unknown> {
    const args = this.#adaptInput(name, input);
    const isRead = READ_ONLY_TOOLS.includes(name);
    const maxAttempts = isRead ? this.#maxReadRetries + 1 : 1;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const validated = await this.#callOnce(name, args);
        return this.#adaptOutput(name, input, validated);
      } catch (error) {
        lastError = this.#normalizeError(error);

        if (attempt >= maxAttempts) {
          throw lastError;
        }

        if (!this.#isRetryable(lastError)) {
          throw lastError;
        }

        await this.#sleep(this.#retryBackoffMs * 2 ** (attempt - 1));
      }
    }

    throw lastError;
  }

  // ---- Request adapters: internal/legacy -> exact live input -----------

  #adaptInput(
    name: HspToolName,
    input: unknown,
  ): Record<string, unknown> {
    const raw = isRecord(input) ? input : {};

    switch (name) {
      case 'get_chain_config':
        // The live tool has no arguments and rejects any extra property.
        return {};
      case 'create_order':
        return this.#adaptCreateOrderInput(raw);
      case 'get_order':
        return this.#adaptGetOrderInput(raw);
      case 'prepare_payment':
        return this.#adaptPreparePaymentInput(raw);
      case 'finalize_payment':
        return this.#adaptFinalizePaymentInput(raw);
      case 'submit_payment':
        return this.#adaptSubmitPaymentInput(raw);
      case 'query_payment':
        return this.#adaptQueryPaymentInput(raw);
      case 'estimate_fee':
        return this.#adaptEstimateFeeInput(raw);
      default:
        return raw;
    }
  }

  #adaptCreateOrderInput(
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const merchantName = asString(raw.merchant_name);
    const payTo = asString(raw.pay_to);

    // Already in live shape: forward only the live properties.
    if (merchantName !== undefined && payTo !== undefined && isRecord(raw.cart_mandate)) {
      const context = this.#contextFromCart(raw.cart_mandate, {
        merchantName,
        payTo,
      });

      if (context !== undefined) {
        this.#pendingCarts.set(
          context.paymentRequestId ?? context.orderId,
          context,
        );
      }

      return pick(raw, [
        'merchant_name',
        'pay_to',
        'cart_mandate',
        'redirect_url',
      ]);
    }

    // Legacy orchestrator input: synthesize a live CartMandate.
    const token = asString(raw.token);
    const amount = asString(raw.amount);

    if (
      merchantName !== undefined &&
      payTo !== undefined &&
      token !== undefined &&
      amount !== undefined
    ) {
      const context = this.#buildCart(merchantName, token, amount, payTo);
      this.#pendingCarts.set(
        context.paymentRequestId ?? context.orderId,
        context,
      );

      return {
        merchant_name: merchantName,
        pay_to: payTo,
        cart_mandate: context.cartMandate,
        ...(asString(raw.redirect_url) !== undefined
          ? { redirect_url: raw.redirect_url }
          : {}),
      };
    }

    return raw;
  }

  #adaptGetOrderInput(
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const flowId = asString(raw.flow_id);

    if (flowId !== undefined) {
      return { flow_id: flowId };
    }

    const orderId = asString(raw.order_id);
    const context =
      orderId !== undefined ? this.#ordersByOrderId.get(orderId) : undefined;

    if (context?.flowId !== undefined) {
      return { flow_id: context.flowId };
    }

    // The live tool only accepts `flow_id`; an untracked legacy order id is
    // the best available value.
    return orderId !== undefined ? { flow_id: orderId } : raw;
  }

  #adaptPreparePaymentInput(
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const flowId = asString(raw.flow_id);
    const payer = asString(raw.payer);
    const protocol =
      asString(raw.protocol) ??
      (flowId !== undefined
        ? this.#ordersByFlow.get(flowId)?.protocol
        : undefined) ??
      this.#chainConfig?.payment_protocol ??
      this.#chainConfig?.token.payment_protocol;

    if (flowId !== undefined && payer !== undefined && protocol !== undefined) {
      return { flow_id: flowId, payer, protocol };
    }

    return raw;
  }

  #adaptFinalizePaymentInput(
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const prepared = this.#findPrepared(raw);
    const signature = asString(raw.signature);
    const paymentPayload =
      asRecord(raw.payment_payload) ?? prepared?.paymentPayload;
    const mandateContents =
      asRecord(raw.payment_mandate_contents) ??
      prepared?.paymentMandateContents;
    const cartHash = asString(raw.cart_hash) ?? prepared?.cartHash;

    if (
      signature !== undefined &&
      paymentPayload !== undefined &&
      mandateContents !== undefined &&
      cartHash !== undefined
    ) {
      return {
        signature,
        payment_payload: paymentPayload,
        payment_mandate_contents: mandateContents,
        cart_hash: cartHash,
      };
    }

    return raw;
  }

  #adaptSubmitPaymentInput(
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const direct = asString(raw.payment_mandate_json);

    if (direct !== undefined) {
      return { payment_mandate_json: direct };
    }

    const payment =
      (asString(raw.payment_id) !== undefined
        ? this.#paymentsByPaymentId.get(String(raw.payment_id))
        : undefined) ??
      (asString(raw.order_id) !== undefined
        ? this.#paymentsByOrderId.get(String(raw.order_id))
        : undefined) ??
      this.#lastPayment;

    if (payment !== undefined) {
      return { payment_mandate_json: payment.paymentMandateJson };
    }

    throw new HspMcpError(
      HSP_ERROR_CODES.INVALID_REQUEST,
      'submit_payment requires the payment_mandate_json returned by finalize_payment',
      { input: raw },
    );
  }

  #adaptQueryPaymentInput(
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const expectedMerchantName = asString(raw.expected_merchant_name);
    const paymentRequestId = asString(raw.payment_request_id);
    const flowId = asString(raw.flow_id);

    if (expectedMerchantName === undefined) {
      return raw;
    }

    if (paymentRequestId !== undefined) {
      return {
        payment_request_id: paymentRequestId,
        expected_merchant_name: expectedMerchantName,
      };
    }

    if (flowId !== undefined) {
      return {
        flow_id: flowId,
        expected_merchant_name: expectedMerchantName,
      };
    }

    const paymentId = asString(raw.payment_id);
    const payment =
      paymentId !== undefined
        ? this.#paymentsByPaymentId.get(paymentId)
        : undefined;
    const resolvedPaymentRequestId =
      payment?.paymentRequestId ??
      (paymentId !== undefined && paymentId.startsWith('pay_')
        ? paymentId.slice(4)
        : paymentId);

    if (resolvedPaymentRequestId !== undefined) {
      return {
        payment_request_id: resolvedPaymentRequestId,
        expected_merchant_name: expectedMerchantName,
      };
    }

    return raw;
  }

  #adaptEstimateFeeInput(
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    if (
      asString(raw.payment_request_id) !== undefined &&
      asString(raw.payment_payload) !== undefined &&
      asString(raw.merchant_name) !== undefined
    ) {
      return pick(raw, [
        'payment_request_id',
        'payment_payload',
        'merchant_name',
      ]);
    }

    return raw;
  }

  // ---- Response adapters: exact live output -> orchestrator shape -------

  #adaptOutput(
    name: HspToolName,
    input: unknown,
    output: unknown,
  ): unknown {
    const raw = asRecord(output);

    if (raw === undefined) {
      return output;
    }

    switch (name) {
      case 'get_chain_config':
        return output;
      case 'create_order':
        return this.#adaptCreateOrderOutput(input, raw);
      case 'get_order':
        return this.#adaptGetOrderOutput(input, raw);
      case 'prepare_payment':
        return this.#adaptPreparePaymentOutput(input, raw);
      case 'finalize_payment':
        return this.#adaptFinalizePaymentOutput(input, raw);
      case 'submit_payment':
        return this.#adaptSubmitPaymentOutput(input, raw);
      case 'query_payment':
        return this.#adaptQueryPaymentOutput(input, raw);
      case 'estimate_fee':
        return this.#adaptEstimateFeeOutput(raw);
      default:
        return output;
    }
  }

  #adaptCreateOrderOutput(
    input: unknown,
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    // Legacy/mock output already carries the orchestrator fields.
    if (
      asString(raw.order_id) !== undefined &&
      asString(raw.token) !== undefined &&
      asString(raw.token_total_raw) !== undefined
    ) {
      return raw;
    }

    const inputRecord = isRecord(input) ? input : {};
    const paymentRequestId =
      asString(raw.payment_request_id) ??
      asString(inputRecord.payment_request_id);
    const flowId = asString(raw.flow_id);
    const context =
      this.#takePendingCart(paymentRequestId) ??
      this.#contextFromCart(
        isRecord(inputRecord.cart_mandate) ? inputRecord.cart_mandate : {},
        {
          merchantName: asString(raw.merchant_name),
          payTo: asString(inputRecord.pay_to),
        },
      );

    if (context !== undefined) {
      context.paymentRequestId =
        paymentRequestId ?? context.paymentRequestId;
      context.flowId = flowId ?? context.flowId;
      this.#rememberOrder(context);
    }

    const orderId =
      context?.orderId ?? paymentRequestId ?? `order-${randomUUID()}`;
    const token =
      context?.token ??
      asString(inputRecord.token) ??
      '0x0000000000000000000000000000000000000000';
    const amountRaw =
      context?.amountRaw ?? asString(inputRecord.amount) ?? '0';

    return {
      ...raw,
      order_id: orderId,
      flow_id: flowId ?? context?.flowId ?? paymentRequestId ?? orderId,
      payment_request_id:
        paymentRequestId ?? context?.paymentRequestId ?? orderId,
      merchant_name:
        asString(raw.merchant_name) ??
        context?.merchantName ??
        asString(inputRecord.merchant_name) ??
        '',
      token,
      amount_raw: amountRaw,
      token_total_raw: context?.tokenTotalRaw ?? amountRaw,
      quote_expires_at:
        context?.quoteExpiresAt ??
        rfc3339(new Date(Date.now() + CART_EXPIRY_MS)),
      ...(context?.cartMandate !== undefined
        ? { cart_mandate: context.cartMandate }
        : {}),
    };
  }

  #adaptGetOrderOutput(
    input: unknown,
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    if (asString(raw.order_id) !== undefined) {
      return raw;
    }

    const inputRecord = isRecord(input) ? input : {};
    const flowId = asString(raw.flow_id) ?? asString(inputRecord.flow_id);
    const paymentRequestId = asString(raw.payment_request_id);
    const context =
      (flowId !== undefined ? this.#ordersByFlow.get(flowId) : undefined) ??
      (paymentRequestId !== undefined
        ? this.#ordersByPaymentRequest.get(paymentRequestId)
        : undefined) ??
      this.#lastOrder;
    const cart = isRecord(raw.cartmandate)
      ? raw.cartmandate
      : context?.cartMandate;
    const fromCart =
      cart !== undefined
        ? this.#contextFromCart(cart, {
            merchantName: asString(raw.merchant_name),
            payTo: context?.payTo,
          })
        : undefined;
    const resolved = context ?? fromCart;
    const amountRaw = resolved?.amountRaw ?? '0';

    return {
      ...raw,
      ...(isRecord(raw.cartmandate)
        ? { cart_mandate: raw.cartmandate }
        : {}),
      order_id: resolved?.orderId ?? paymentRequestId ?? flowId ?? '',
      flow_id: flowId ?? resolved?.flowId ?? '',
      payment_request_id:
        paymentRequestId ?? resolved?.paymentRequestId ?? '',
      merchant_name:
        asString(raw.merchant_name) ?? resolved?.merchantName ?? '',
      token: resolved?.token ?? '0x0000000000000000000000000000000000000000',
      amount_raw: amountRaw,
      token_total_raw: resolved?.tokenTotalRaw ?? amountRaw,
      quote_expires_at:
        resolved?.quoteExpiresAt ??
        rfc3339(new Date(Date.now() + CART_EXPIRY_MS)),
      status: asString(raw.status) ?? 'payment-required',
    };
  }

  #adaptPreparePaymentOutput(
    input: unknown,
    output: Record<string, unknown>,
  ): Record<string, unknown> {
    const raw = normalizeServerTypedDataChainId(output);
    const inputRecord = isRecord(input) ? input : {};
    const flowId = asString(raw.flow_id) ?? asString(inputRecord.flow_id);
    const paymentRequestId =
      asString(raw.payment_request_id) ??
      asString(inputRecord.payment_request_id);
    const context = this.#prepareContext(inputRecord, raw);

    context.orderId =
      asString(inputRecord.order_id) ??
      (flowId !== undefined ? this.#ordersByFlow.get(flowId)?.orderId : undefined) ??
      (paymentRequestId !== undefined
        ? this.#ordersByPaymentRequest.get(paymentRequestId)?.orderId
        : undefined) ??
      paymentRequestId;
    context.flowId = flowId;
    context.paymentRequestId = paymentRequestId;
    this.#rememberPrepared(context);

    // Legacy/mock output already carries the orchestrator fields.
    if (
      asString(raw.order_id) !== undefined &&
      asString(raw.token_total_raw) !== undefined &&
      asString(raw.pay_to) !== undefined
    ) {
      return raw;
    }

    const order =
      (flowId !== undefined ? this.#ordersByFlow.get(flowId) : undefined) ??
      (paymentRequestId !== undefined
        ? this.#ordersByPaymentRequest.get(paymentRequestId)
        : undefined) ??
      this.#lastOrder;

    return {
      ...raw,
      order_id: context.orderId ?? order?.orderId ?? paymentRequestId ?? '',
      flow_id: flowId ?? order?.flowId ?? '',
      payment_request_id:
        paymentRequestId ?? order?.paymentRequestId ?? '',
      token_total_raw: asString(raw.token_total_raw) ?? '0',
      quote_expires_at:
        asString(raw.quote_expires_at) ??
        rfc3339(new Date(Date.now() + CART_EXPIRY_MS)),
      pay_to: asString(raw.pay_to) ?? order?.payTo ?? '',
    };
  }

  #adaptFinalizePaymentOutput(
    input: unknown,
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const inputRecord = isRecord(input) ? input : {};
    const prepared = this.#findPrepared(inputRecord) ?? this.#lastPrepared;
    const paymentRequestId =
      asString(inputRecord.payment_request_id) ??
      prepared?.paymentRequestId;
    const orderId = asString(inputRecord.order_id) ?? prepared?.orderId;
    const flowId = asString(inputRecord.flow_id) ?? prepared?.flowId;
    const paymentId = `pay_${paymentRequestId ?? orderId ?? randomUUID()}`;
    const mandateJson = asString(raw.payment_mandate_json);

    if (mandateJson !== undefined) {
      const context: LivePaymentContext = {
        paymentId,
        paymentRequestId,
        orderId,
        flowId,
        paymentMandateJson: mandateJson,
      };
      this.#rememberPayment(context);
    }

    // Legacy/mock output already carries the orchestrator fields.
    if (asString(raw.payment_id) !== undefined) {
      return raw;
    }

    return {
      ...raw,
      payment_id: paymentId,
      order_id: orderId ?? paymentRequestId ?? '',
      flow_id: flowId ?? '',
      payment_request_id: paymentRequestId ?? '',
      status:
        normalizePaymentStatus(raw.status) ?? 'payment-submitted',
      tx_signature: asString(raw.tx_signature) ?? null,
      tx_hash:
        asString(raw.tx_signature) ?? asString(raw.tx_hash) ?? null,
    };
  }

  #adaptSubmitPaymentOutput(
    input: unknown,
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const inputRecord = isRecord(input) ? input : {};

    if (asString(raw.payment_id) !== undefined) {
      return raw;
    }

    const payment =
      (asString(inputRecord.payment_id) !== undefined
        ? this.#paymentsByPaymentId.get(String(inputRecord.payment_id))
        : undefined) ??
      (asString(inputRecord.order_id) !== undefined
        ? this.#paymentsByOrderId.get(String(inputRecord.order_id))
        : undefined) ??
      this.#lastPayment;
    const data = asRecord(raw.data) ?? {};
    const status =
      normalizePaymentStatus(data.status) ??
      normalizePaymentStatus(data.payment_status) ??
      normalizePaymentStatus(raw.status) ??
      'payment-submitted';
    const txSignature =
      asString(data.tx_signature) ??
      asString(data.tx_hash) ??
      asString(data.transaction_hash) ??
      asString(data.hash) ??
      asString(raw.tx_signature) ??
      asString(raw.tx_hash) ??
      null;
    const paymentId =
      asString(inputRecord.payment_id) ??
      payment?.paymentId ??
      `pay_${asString(data.payment_request_id) ?? asString(data.request_id) ?? randomUUID()}`;

    return {
      ...raw,
      payment_id: paymentId,
      order_id:
        asString(inputRecord.order_id) ??
        payment?.orderId ??
        asString(data.payment_request_id) ??
        '',
      payment_request_id:
        payment?.paymentRequestId ??
        asString(data.payment_request_id) ??
        asString(data.request_id) ??
        '',
      status,
      tx_signature: txSignature,
      tx_hash: txSignature,
    };
  }

  #adaptQueryPaymentOutput(
    input: unknown,
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const inputRecord = isRecord(input) ? input : {};

    // Legacy/mock output already carries the orchestrator fields.
    if (
      asString(raw.payment_id) !== undefined &&
      raw.payment === undefined
    ) {
      return raw;
    }

    const payment = asRecord(raw.payment);
    const txSignature =
      asString(payment?.tx_signature) ??
      asString(payment?.tx_hash) ??
      asString(raw.tx_signature) ??
      asString(raw.tx_hash) ??
      null;
    const paymentId =
      asString(inputRecord.payment_id) ??
      asString(raw.payment_id) ??
      asString(raw.payment_request_id) ??
      asString(raw.flow_id) ??
      '';

    return {
      ...raw,
      payment_id: paymentId,
      status: normalizePaymentStatus(raw.status) ?? raw.status,
      tx_signature: txSignature,
      tx_hash: txSignature,
      attribution_verified:
        typeof raw.attribution_verified === 'boolean'
          ? raw.attribution_verified
          : undefined,
      attribution_merchant_name:
        asString(raw.merchant_name) ??
        asString(raw.attribution_merchant_name),
      status_reason:
        asString(payment?.status_reason) ?? asString(raw.status_reason),
    };
  }

  #adaptEstimateFeeOutput(
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    // Legacy/mock output already carries the orchestrator fields.
    if (
      asString(raw.token) !== undefined &&
      asString(raw.total_raw) !== undefined
    ) {
      return raw;
    }

    const tokenTotalRaw = asString(raw.token_total_raw) ?? '0';

    return {
      ...raw,
      token:
        this.#lastOrder?.token ??
        '0x0000000000000000000000000000000000000000',
      amount_raw: tokenTotalRaw,
      fee_raw: '0',
      total_raw: tokenTotalRaw,
    };
  }

  // ---- Live flow bookkeeping -------------------------------------------

  #buildCart(
    merchantName: string,
    tokenAddress: string,
    amountRaw: string,
    payTo: string,
  ): LiveOrderContext {
    const config = this.#chainConfig;
    const tokens =
      config?.tokens !== undefined && config.tokens.length > 0
        ? config.tokens
        : config?.token !== undefined
          ? [config.token]
          : [];
    const token = tokens.find(
      (candidate) =>
        candidate.address.toLowerCase() === tokenAddress.toLowerCase(),
    );
    const chainId =
      parseChainId(token?.chain_id) ??
      parseChainId(config?.chain_id) ??
      parseChainId(process.env.HSP_CHAIN_ID) ??
      DEFAULT_LIVE_CHAIN_ID;
    const network =
      config?.networks?.find(
        (candidate) => parseChainId(candidate.chain_id) === chainId,
      )?.name ??
      config?.chain_name ??
      process.env.HSP_CHAIN_NAME?.trim() ??
      DEFAULT_NETWORK_NAMES[chainId] ??
      `chain-${chainId}`;
    const coin =
      token?.symbol ??
      process.env.HSP_TOKEN_SYMBOL?.trim() ??
      DEFAULT_LIVE_TOKEN_SYMBOL;
    const decimals =
      typeof token?.decimals === 'number'
        ? token.decimals
        : (envDecimals() ?? 6);
    const protocol =
      token?.payment_protocol ??
      config?.payment_protocol;
    const orderId = `order-${randomUUID()}`;
    const paymentRequestId = `payment-${randomUUID()}`;
    const quoteExpiresAt = rfc3339(new Date(Date.now() + CART_EXPIRY_MS));
    const value = formatUnits(amountRaw, decimals);
    const cartMandate: Record<string, unknown> = {
      contents: {
        id: orderId,
        user_cart_confirmation_required: true,
        cart_expiry: quoteExpiresAt,
        payment_request: {
          method_data: [
            {
              supported_methods: LIVE_SUPPORTED_METHODS,
              data: {
                x402Version: 2,
                network,
                chain_id: chainId,
                contract_address: tokenAddress,
                pay_to: payTo,
                coin,
              },
            },
          ],
          details: {
            id: paymentRequestId,
            display_items: [
              {
                label: 'Item',
                amount: { currency: 'USD', value },
              },
            ],
            total: {
              label: 'Total',
              amount: { currency: 'USD', value },
            },
          },
        },
      },
    };

    return {
      orderId,
      paymentRequestId,
      merchantName,
      token: tokenAddress,
      amountRaw,
      tokenTotalRaw: amountRaw,
      quoteExpiresAt,
      payTo,
      protocol,
      cartMandate,
    };
  }

  #contextFromCart(
    cart: Record<string, unknown>,
    fallback: { merchantName?: string; payTo?: string } = {},
  ): LiveOrderContext | undefined {
    const contents = asRecord(cart.contents);
    const paymentRequest = asRecord(contents?.payment_request);
    const details = asRecord(paymentRequest?.details);
    const methodData = Array.isArray(paymentRequest?.method_data)
      ? paymentRequest.method_data.filter(isRecord)
      : [];
    const method = methodData[0];
    const data = asRecord(method?.data);
    const orderId =
      asString(contents?.id) ?? `order-${randomUUID()}`;
    const paymentRequestId = asString(details?.id);
    const tokenAddress = asString(data?.contract_address);
    const total = asRecord(details?.total);
    const totalAmount = asRecord(total?.amount);
    const value = asString(totalAmount?.value);
    const config = this.#chainConfig;
    const token = config
      ? (config.tokens ?? [config.token]).find(
          (candidate) =>
            tokenAddress !== undefined &&
            candidate.address.toLowerCase() === tokenAddress.toLowerCase(),
        )
      : undefined;
    const decimals =
      typeof token?.decimals === 'number'
        ? token.decimals
        : (envDecimals() ?? 6);
    const amountRaw = parseUnits(value, decimals);

    return {
      orderId,
      paymentRequestId,
      merchantName: fallback.merchantName,
      token: tokenAddress,
      amountRaw,
      tokenTotalRaw: amountRaw,
      quoteExpiresAt: asString(contents?.cart_expiry),
      payTo: fallback.payTo ?? asString(data?.pay_to),
      protocol: token?.payment_protocol ?? config?.payment_protocol,
      cartMandate: cart,
    };
  }

  #takePendingCart(
    paymentRequestId?: string,
  ): LiveOrderContext | undefined {
    if (paymentRequestId !== undefined) {
      const exact = this.#pendingCarts.get(paymentRequestId);

      if (exact !== undefined) {
        this.#pendingCarts.delete(paymentRequestId);
        return exact;
      }
    }

    const [key, value] = this.#pendingCarts.entries().next().value ?? [];

    if (key !== undefined) {
      this.#pendingCarts.delete(key);
    }

    return value;
  }

  #rememberOrder(context: LiveOrderContext): void {
    this.#ordersByOrderId.set(context.orderId, context);

    if (context.flowId !== undefined) {
      this.#ordersByFlow.set(context.flowId, context);
    }
    if (context.paymentRequestId !== undefined) {
      this.#ordersByPaymentRequest.set(context.paymentRequestId, context);
    }

    this.#lastOrder = context;
  }

  #prepareContext(
    input: Record<string, unknown>,
    raw: Record<string, unknown>,
  ): LivePreparedContext {
    return {
      orderId: asString(input.order_id),
      flowId: asString(input.flow_id) ?? asString(raw.flow_id),
      paymentRequestId:
        asString(input.payment_request_id) ??
        asString(raw.payment_request_id),
      merchantName: asString(input.merchant_name) ?? asString(raw.merchant_name),
      cartHash: asString(raw.cart_hash),
      paymentPayload: asRecord(raw.payment_payload),
      paymentMandateContents: asRecord(raw.payment_mandate_contents),
      payer: asString(raw.payer) ?? asString(input.payer),
      payTo: asString(raw.pay_to),
      tokenTotalRaw: asString(raw.token_total_raw),
      quoteExpiresAt: asString(raw.quote_expires_at),
    };
  }

  #rememberPrepared(context: LivePreparedContext): void {
    if (context.flowId !== undefined) {
      this.#preparedByFlow.set(context.flowId, context);
    }
    if (context.paymentRequestId !== undefined) {
      this.#preparedByPaymentRequest.set(
        context.paymentRequestId,
        context,
      );
    }

    this.#lastPrepared = context;
  }

  #findPrepared(
    input: Record<string, unknown>,
  ): LivePreparedContext | undefined {
    const flowId = asString(input.flow_id);
    const paymentRequestId = asString(input.payment_request_id);
    const orderId = asString(input.order_id);
    const order =
      orderId !== undefined ? this.#ordersByOrderId.get(orderId) : undefined;

    return (
      (paymentRequestId !== undefined
        ? this.#preparedByPaymentRequest.get(paymentRequestId)
        : undefined) ??
      (flowId !== undefined
        ? this.#preparedByFlow.get(flowId)
        : undefined) ??
      (order?.flowId !== undefined
        ? this.#preparedByFlow.get(order.flowId)
        : undefined) ??
      (order?.paymentRequestId !== undefined
        ? this.#preparedByPaymentRequest.get(order.paymentRequestId)
        : undefined)
    );
  }

  #rememberPayment(context: LivePaymentContext): void {
    this.#paymentsByPaymentId.set(context.paymentId, context);

    if (context.orderId !== undefined) {
      this.#paymentsByOrderId.set(context.orderId, context);
    }
    if (context.paymentRequestId !== undefined) {
      this.#paymentsByPaymentRequest.set(
        context.paymentRequestId,
        context,
      );
    }

    this.#lastPayment = context;
  }

  async #callOnce(
    name: HspToolName,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const result = await this.#withTimeout((signal) =>
      this.#transport.callTool(name, args, { signal }),
    );

    const payload = extractPayload(result);

    if (result.isError === true) {
      throw this.#serverError(payload);
    }

    if (typeof payload === 'string') {
      const parsed = parseJsonPayload(payload);

      if (parsed === undefined) {
        throw new HspMcpError(
          'PARSE_ERROR',
          `HSP MCP ${name} returned non-JSON content: ${payload}`,
          { raw: payload },
        );
      }

      return this.#validate(name, parsed, payload);
    }

    if (payload === undefined) {
      throw new HspMcpError(
        'PARSE_ERROR',
        `HSP MCP ${name} returned no text or structured content`,
      );
    }

    return this.#validate(name, payload, JSON.stringify(payload));
  }

  #serverError(payload: unknown): HspMcpError {
    const parsed =
      typeof payload === 'string' ? parseJsonPayload(payload) : payload;

    if (isRecord(parsed)) {
      const code = parsed.code;
      if (typeof code === 'number') {
        return new HspMcpError(
          code,
          typeof parsed.message === 'string'
            ? parsed.message
            : `HSP MCP tool error ${code}`,
          parsed.data,
        );
      }
      if (typeof code === 'string' && /^[0-9]+$/.test(code)) {
        return new HspMcpError(
          Number(code),
          typeof parsed.message === 'string'
            ? parsed.message
            : `HSP MCP tool error ${code}`,
          parsed.data,
        );
      }
      if (typeof parsed.message === 'string') {
        return new HspMcpError('TOOL_ERROR', parsed.message, parsed.data);
      }
    }

    return new HspMcpError(
      'TOOL_ERROR',
      `HSP MCP tool error: ${
        typeof payload === 'string' ? payload : JSON.stringify(payload)
      }`,
      { raw: payload },
    );
  }

  #validate(
    name: HspToolName,
    parsed: unknown,
    raw: string,
  ): unknown {
    // Legacy gateways advertise `tokens[]` without a single `token` field.
    // Reconcile that into the single-token convenience field before
    // validation. The live `{ networks, tokens }` catalogue is left intact so
    // it can be normalized below.
    const candidate =
      name === 'get_chain_config' &&
      isRecord(parsed) &&
      parsed.token === undefined &&
      !('networks' in parsed) &&
      Array.isArray(parsed.tokens) &&
      parsed.tokens.length > 0
        ? { ...parsed, token: parsed.tokens[0] }
        : parsed;

    const schema = hspToolSchemas[name].output;
    const validated = schema.safeParse(candidate);

    if (!validated.success) {
      const issues = validated.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ');

      throw new HspMcpError(
        'PARSE_ERROR',
        `HSP MCP ${name} output failed schema validation (${issues}) raw=${raw}`,
        { raw, issues: validated.error.issues },
      );
    }

    if (name === 'get_chain_config') {
      return normalizeChainConfigOutput(
        validated.data,
        this.#chainSelection,
      );
    }

    return validated.data;
  }

  #normalizeError(error: unknown): unknown {
    if (isHspMcpError(error)) {
      return error;
    }

    const code = extractServerCode(error);

    if (code !== undefined) {
      const mapped =
        code === HSP_ERROR_CODES.QUOTE_EXPIRED
          ? HSP_ERROR_CODES.QUOTE_EXPIRED
          : code;
      return new HspMcpError(
        mapped,
        extractMessage(error, `HSP MCP error ${String(code)}`),
        isRecord(error) ? error.data : undefined,
      );
    }

    return new HspMcpError(
      'TRANSPORT_ERROR',
      extractMessage(error, 'HSP MCP transport error'),
    );
  }

  #isRetryable(error: unknown): boolean {
    if (!isHspMcpError(error)) {
      return true;
    }

    // Only transport-level failures are safe to retry. A PARSE_ERROR means the
    // server answered with an unexpected payload; retrying cannot fix that and
    // could hide a schema drift.
    return error.code === 'TRANSPORT_ERROR' || error.code === 'TIMEOUT';
  }

  async #withTimeout<T>(
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new HspMcpError(
            'TIMEOUT',
            `HSP MCP call timed out after ${this.#timeoutMs}ms`,
          ),
        );
      }, this.#timeoutMs);
    });

    try {
      return await Promise.race([operation(controller.signal), timeout]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}

/** Convenience factory used by the scripts. */
export function createLiveHspMcpClient(
  options: LiveHspMcpClientOptions = {},
): LiveHspMcpClient {
  return new LiveHspMcpClient(options);
}

/** Re-exported for scripts/tests that only import this module. */
export type { Address };
