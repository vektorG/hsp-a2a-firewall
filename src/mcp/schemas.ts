import { z } from 'zod';

/**
 * Single source of truth for HSP MCP wire shapes.
 *
 * Everything in `src/` imports inferred TypeScript types from this module.
 * Raw token amounts are decimal integer strings in base units so that values
 * larger than Number.MAX_SAFE_INTEGER never lose precision in transit.
 *
 * The schemas intentionally accept TWO generations of the wire protocol:
 *
 *  - the legacy single-chain mock shape used by `MockHspMcpClient` and the
 *    orchestrator (`order_id` / `payment_id` / `token` / `amount`), and
 *  - the live HSP QA shape documented in `docs/live-schemas.json`
 *    (`flow_id` / `payment_request_id` / `cart_mandate` / `payment_payload`).
 *
 * Outputs are unions in Zod but the exported TypeScript types keep the legacy
 * fields required so existing callers stay type-safe; live-only fields are
 * exposed as optional properties.
 */

export const evmAddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'invalid EVM address');

export const bytes32Schema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'invalid bytes32 value');

export const hexDataSchema = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})*$/, 'invalid 0x-prefixed hex data');

export const signatureSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{130}$/, 'expected a 65-byte 0x-prefixed signature');

export const amountRawSchema = z
  .string()
  .regex(/^(?:0|[1-9][0-9]*)$/, 'amount must be an unsigned base-unit integer string');

export const isoDateTimeSchema = z.string().refine(
  (value) => !Number.isNaN(Date.parse(value)),
  'expected an ISO-8601 date-time string',
);

/**
 * Chain ids arrive either as numbers or as decimal/`0x`-hex strings. The live
 * QA `prepare_payment` payload uses `"0xaa36a7"` (11155111) inside
 * `eip712.domain.chainId`, so both encodings normalize to a number here.
 */
export const chainIdSchema = z
  .union([
    z.number().int().positive(),
    z.string().regex(/^(?:[1-9][0-9]*|0x[0-9a-fA-F]+)$/),
  ])
  .transform((value) => (typeof value === 'string' ? Number(value) : value))
  .refine(
    (value) => Number.isSafeInteger(value) && value > 0,
    'chain id must be a positive safe integer',
  );

/**
 * A 32-byte hex hash. The live Gateway returns `cart_hash` without the `0x`
 * prefix, while other payloads keep it, so both are accepted.
 */
export const hexHashSchema = z
  .string()
  .regex(/^(?:0x)?[0-9a-fA-F]{64}$/, 'expected a 32-byte hex hash');

export const paymentStatusSchema = z.enum([
  // Legacy mock statuses.
  'submitted',
  'verified',
  'processing',
  'included',
  'timeout',
  // Live Gateway statuses (docs/live-schemas.json).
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

export type PaymentStatus = z.infer<typeof paymentStatusSchema>;

/** Statuses that MUST continue polling (R3). */
export const POLLING_STATUSES = [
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
] as const satisfies readonly PaymentStatus[];

export const HSP_ERROR_CODES = {
  QUOTE_EXPIRED: 30043,
  INVALID_REQUEST: 40000,
  UNAUTHORIZED: 40100,
  ORDER_NOT_FOUND: 40400,
  CONFLICT: 40900,
  PAYMENT_REJECTED: 42200,
  INTERNAL_ERROR: 50000,
} as const;

export type HspErrorCode = (typeof HSP_ERROR_CODES)[keyof typeof HSP_ERROR_CODES];

export const hspErrorCodeSchema = z.union([
  z.literal(HSP_ERROR_CODES.QUOTE_EXPIRED),
  z.literal(HSP_ERROR_CODES.INVALID_REQUEST),
  z.literal(HSP_ERROR_CODES.UNAUTHORIZED),
  z.literal(HSP_ERROR_CODES.ORDER_NOT_FOUND),
  z.literal(HSP_ERROR_CODES.CONFLICT),
  z.literal(HSP_ERROR_CODES.PAYMENT_REJECTED),
  z.literal(HSP_ERROR_CODES.INTERNAL_ERROR),
]);

export const hspErrorResponseSchema = z.object({
  code: hspErrorCodeSchema,
  message: z.string(),
  data: z.unknown().optional(),
});

export type HspErrorResponse = z.infer<typeof hspErrorResponseSchema>;

/** An object whose contents are opaque and must be echoed back verbatim. */
export const opaqueObjectSchema = z.object({}).passthrough();

/** A JSON value that must be present, but whose shape is server-defined. */
export const requiredUnknownSchema = z.custom<unknown>(
  (value) => value !== undefined,
  { message: 'value is required' },
);

// ---------------------------------------------------------------------------
// EIP-712
// ---------------------------------------------------------------------------

export const typedDataFieldSchema = z
  .object({
    name: z.string(),
    type: z.string(),
  })
  .passthrough();

export const typedDataTypesSchema = z.record(
  z.string(),
  z.array(typedDataFieldSchema),
);

export const typedDataDomainSchema = z
  .object({
    name: z.string(),
    version: z.string().optional(),
    chainId: chainIdSchema,
    verifyingContract: evmAddressSchema,
    salt: bytes32Schema.optional(),
  })
  .passthrough();

/**
 * The exact object returned by `prepare_payment`. Production signing uses it
 * verbatim (R1); only the `EIP712Domain` type entry is stripped because viem
 * derives the domain separator from `domain`.
 */
export const serverTypedDataSchema = z
  .object({
    domain: typedDataDomainSchema,
    types: typedDataTypesSchema,
    primaryType: z.string().min(1),
    // A record already echoes every key the server sent.
    message: z.record(z.string(), z.unknown()),
  })
  .passthrough();

export type ServerTypedData = z.infer<typeof serverTypedDataSchema>;

// ---------------------------------------------------------------------------
// 1. get_chain_config
// ---------------------------------------------------------------------------

export const networkConfigSchema = z
  .object({
    chain_id: chainIdSchema,
    name: z.string(),
    display_name: z.string().optional(),
    is_testnet: z.boolean().optional(),
    icon_url: z.string().optional(),
  })
  .passthrough();

export type NetworkConfig = z.infer<typeof networkConfigSchema>;

export const tokenConfigSchema = z
  .object({
    /** Present on the live `tokens[]` catalog, absent from the legacy mock. */
    chain_id: chainIdSchema.optional(),
    address: evmAddressSchema,
    symbol: z.string(),
    decimals: z.number().int().min(0),
    name: z.string().optional(),
    /** EIP-712 domain version advertised by the live Gateway. */
    version: z.string().optional(),
    /** `eip3009` or `permit2` on the live Gateway. */
    payment_protocol: z.string().optional(),
    is_stablecoin: z.boolean().optional(),
    icon_url: z.string().optional(),
    /** Permit2 spender for this token (live Gateway only). */
    permit2_spender: evmAddressSchema.optional(),
  })
  .passthrough();

export type TokenConfig = z.infer<typeof tokenConfigSchema>;

export const getChainConfigInputSchema = z.object({});

/**
 * Legacy single-chain response: the shape the mock client and older gateways
 * return. `LiveHspMcpClient` normalizes the live catalog into this shape by
 * selecting one chain/token from the environment
 * (`HSP_CHAIN_ID`, `HSP_TOKEN_SYMBOL`).
 */
export const singleChainConfigOutputSchema = z
  .object({
    chain_id: chainIdSchema,
    chain_name: z.string().optional(),
    token: tokenConfigSchema,
    tokens: z.array(tokenConfigSchema).optional(),
    networks: z.array(networkConfigSchema).optional(),
    /** Permit2 contract address, when the chain uses Permit2. Runtime-only (R5). */
    permit2: evmAddressSchema.optional(),
    permit2_spender: evmAddressSchema.optional(),
    explorer_url: z.string().url().optional(),
    /** Settlement primitive advertised by the rail (e.g. EIP-3009, Permit2). */
    payment_protocol: z.string().optional(),
    /** True when the rail manages gas/fees on the payer's behalf. */
    gas_fee_advanced: z.boolean().optional(),
  })
  .passthrough();

/**
 * Live multi-network catalogue, exactly as dumped in docs/live-schemas.json.
 * `networks` and `tokens` are required but may be `null` on the wire.
 */
export const chainConfigCatalogOutputSchema = z
  .object({
    networks: z.array(networkConfigSchema).nullable(),
    tokens: z.array(tokenConfigSchema).nullable(),
  })
  .passthrough();

export const getChainConfigOutputSchema = z.union([
  singleChainConfigOutputSchema,
  chainConfigCatalogOutputSchema,
]);

export type GetChainConfigInput = z.infer<typeof getChainConfigInputSchema>;
/**
 * Normalized internal shape. `LiveHspMcpClient` always returns this shape,
 * even when the server sent the `{ networks, tokens }` catalogue.
 */
export type GetChainConfigOutput = z.infer<
  typeof singleChainConfigOutputSchema
> & {
  networks?: NetworkConfig[];
};

/** The internal single-chain configuration used by the rest of the app. */
export type ChainConfig = GetChainConfigOutput;

/** Explicit aliases for callers that want to distinguish the two wire shapes. */
export const getChainConfigSingleSchema = singleChainConfigOutputSchema;
export const getChainConfigCatalogSchema = chainConfigCatalogOutputSchema;

// ---------------------------------------------------------------------------
// 2. create_order
// ---------------------------------------------------------------------------

export const createOrderLegacyInputSchema = z.object({
  merchant_name: z.string().min(1),
  token: evmAddressSchema,
  amount: amountRawSchema,
  /** Merchant payout address, when the rail accepts it at order creation. */
  pay_to: evmAddressSchema.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

/** Live create_order input (docs/live-schemas.json). */
export const createOrderLiveInputSchema = z
  .object({
    merchant_name: z.string().min(1),
    pay_to: evmAddressSchema,
    cart_mandate: opaqueObjectSchema,
    redirect_url: z.string().optional(),
  })
  .passthrough();

export const createOrderInputSchema = z.union([
  createOrderLegacyInputSchema,
  createOrderLiveInputSchema,
]);

export const createOrderLegacyOutputSchema = z
  .object({
    order_id: z.string().min(1),
    flow_id: z.string().min(1),
    payment_request_id: z.string().min(1),
    merchant_name: z.string().optional(),
    token: evmAddressSchema,
    amount_raw: amountRawSchema,
    token_total_raw: amountRawSchema,
    quote_expires_at: isoDateTimeSchema,
  })
  .passthrough();

/** Live create_order output: order creation immediately returns a pay link. */
export const createOrderLiveOutputSchema = z
  .object({
    merchant_name: z.string(),
    payment_request_id: z.string().min(1),
    flow_id: z.string().min(1),
    payment_url: z.string(),
  })
  .passthrough();

export const createOrderOutputSchema = z.union([
  createOrderLegacyOutputSchema,
  createOrderLiveOutputSchema,
]);

export type CreateOrderLegacyInput = z.infer<
  typeof createOrderLegacyInputSchema
>;
export type CreateOrderLiveInput = z.infer<typeof createOrderLiveInputSchema>;
export type CreateOrderInput = z.infer<typeof createOrderInputSchema>;
export type CreateOrderOutput = z.infer<
  typeof createOrderLegacyOutputSchema
> &
  Partial<z.infer<typeof createOrderLiveOutputSchema>>;

// ---------------------------------------------------------------------------
// 3. get_order
// ---------------------------------------------------------------------------

export const getOrderLegacyInputSchema = z.object({
  order_id: z.string().min(1),
});

/** Live get_order input: the cashier `flow_id` from create_order. */
export const getOrderLiveInputSchema = z
  .object({
    flow_id: z.string().min(1),
  })
  .passthrough();

export const getOrderInputSchema = z.union([
  getOrderLegacyInputSchema,
  getOrderLiveInputSchema,
]);

export const getOrderLegacyOutputSchema = createOrderLegacyOutputSchema
  .extend({
    status: z.string(),
    created_at: isoDateTimeSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

/** Live get_order output (docs/live-schemas.json). */
export const getOrderLiveOutputSchema = z
  .object({
    payment_request_id: z.string().min(1),
    cart_mandate_id: z.string().min(1),
    merchant_name: z.string(),
    method_data: z.array(opaqueObjectSchema).nullable(),
    payment_amount: opaqueObjectSchema,
    status: z.string(),
    base_fee: z.string(),
    gas_fee_configs: z
      .array(
        z
          .object({
            network: z.string(),
            gas_fee_advanced: z.boolean(),
          })
          .passthrough(),
      )
      .nullable(),
    cartmandate: requiredUnknownSchema,
  })
  .passthrough();

export const getOrderOutputSchema = z.union([
  getOrderLegacyOutputSchema,
  getOrderLiveOutputSchema,
]);

export type GetOrderLegacyInput = z.infer<typeof getOrderLegacyInputSchema>;
export type GetOrderLiveInput = z.infer<typeof getOrderLiveInputSchema>;
export type GetOrderInput = z.infer<typeof getOrderInputSchema>;
export type GetOrderOutput = z.infer<typeof getOrderLegacyOutputSchema> &
  Partial<z.infer<typeof getOrderLiveOutputSchema>>;

// ---------------------------------------------------------------------------
// 4. prepare_payment
// ---------------------------------------------------------------------------

export const preparePaymentLegacyInputSchema = z.object({
  order_id: z.string().min(1),
  flow_id: z.string().min(1),
  payment_request_id: z.string().min(1),
  payer: evmAddressSchema,
});

/** Live prepare_payment input: flow + confirmed payer + protocol. */
export const preparePaymentLiveInputSchema = z
  .object({
    flow_id: z.string().min(1),
    payer: evmAddressSchema,
    /** `eip3009` or `permit2`. */
    protocol: z.string().min(1),
  })
  .passthrough();

export const preparePaymentInputSchema = z.union([
  preparePaymentLegacyInputSchema,
  preparePaymentLiveInputSchema,
]);

/** Opaque server payloads that must be echoed back to `finalize_payment`. */
export const opaquePayloadSchema = z.object({}).passthrough();

export const preparePaymentLegacyOutputSchema = z
  .object({
    order_id: z.string().min(1),
    flow_id: z.string().min(1),
    payment_request_id: z.string().min(1),
    eip712: serverTypedDataSchema,
    token_total_raw: amountRawSchema,
    quote_expires_at: isoDateTimeSchema,
    pay_to: evmAddressSchema,
    permit2: evmAddressSchema.optional(),
    /** Echoed verbatim to finalize_payment when the live rail returns it. */
    payment_payload: opaquePayloadSchema.optional(),
    /** Echoed verbatim to finalize_payment when the live rail returns it. */
    payment_mandate_contents: opaquePayloadSchema.optional(),
  })
  .passthrough();

/** Live prepare_payment output (docs/live-schemas.json). */
export const preparePaymentLiveOutputSchema = z
  .object({
    eip712: serverTypedDataSchema,
    cart_hash: hexHashSchema,
    token_total_raw: amountRawSchema,
    quote_expires_at: isoDateTimeSchema,
    pay_to: evmAddressSchema,
    payer: evmAddressSchema,
    payment_request_id: z.string().min(1),
    payment_details_id: z.string().min(1),
    payment_details_total: z.string(),
    payment_payload: opaquePayloadSchema,
    payment_mandate_contents: opaquePayloadSchema,
  })
  .passthrough();

export const preparePaymentOutputSchema = z.union([
  preparePaymentLegacyOutputSchema,
  preparePaymentLiveOutputSchema,
]);

export type PreparePaymentLegacyInput = z.infer<
  typeof preparePaymentLegacyInputSchema
>;
export type PreparePaymentLiveInput = z.infer<
  typeof preparePaymentLiveInputSchema
>;
export type PreparePaymentInput = z.infer<typeof preparePaymentInputSchema>;
export type PreparePaymentOutput = z.infer<
  typeof preparePaymentLegacyOutputSchema
> &
  Partial<z.infer<typeof preparePaymentLiveOutputSchema>>;

// ---------------------------------------------------------------------------
// 5. finalize_payment
// ---------------------------------------------------------------------------

export const finalizePaymentLegacyInputSchema = z
  .object({
    order_id: z.string().min(1),
    payment_request_id: z.string().min(1),
    payer: evmAddressSchema,
    signature: signatureSchema,
    payment_payload: opaquePayloadSchema.optional(),
    payment_mandate_contents: opaquePayloadSchema.optional(),
  })
  .passthrough();

/** Live finalize_payment input: turn an EIP-712 signature into a mandate. */
export const finalizePaymentLiveInputSchema = z
  .object({
    signature: signatureSchema,
    payment_payload: opaquePayloadSchema,
    payment_mandate_contents: opaquePayloadSchema,
    cart_hash: hexHashSchema,
  })
  .passthrough();

export const finalizePaymentInputSchema = z.union([
  finalizePaymentLegacyInputSchema,
  finalizePaymentLiveInputSchema,
]);

export const finalizePaymentLegacyOutputSchema = z
  .object({
    payment_id: z.string().min(1),
    order_id: z.string().min(1),
    status: paymentStatusSchema,
    tx_signature: z.string().nullable().optional(),
  })
  .passthrough();

/** Live finalize_payment output (docs/live-schemas.json). */
export const finalizePaymentLiveOutputSchema = z
  .object({
    payment_mandate_json: z.string(),
    payment_hash: z.string(),
    cart_hash: hexHashSchema,
  })
  .passthrough();

export const finalizePaymentOutputSchema = z.union([
  finalizePaymentLegacyOutputSchema,
  finalizePaymentLiveOutputSchema,
]);

export type FinalizePaymentLegacyInput = z.infer<
  typeof finalizePaymentLegacyInputSchema
>;
export type FinalizePaymentLiveInput = z.infer<
  typeof finalizePaymentLiveInputSchema
>;
export type FinalizePaymentInput = z.infer<typeof finalizePaymentInputSchema>;
export type FinalizePaymentOutput = z.infer<
  typeof finalizePaymentLegacyOutputSchema
> &
  Partial<z.infer<typeof finalizePaymentLiveOutputSchema>>;

// ---------------------------------------------------------------------------
// 6. estimate_fee
// ---------------------------------------------------------------------------

export const estimateFeeLegacyInputSchema = z.object({
  token: evmAddressSchema,
  amount: amountRawSchema,
});

/** Live estimate_fee input: lock a quote for a payment request. */
export const estimateFeeLiveInputSchema = z
  .object({
    payment_request_id: z.string().min(1),
    /** Standard base64 x402 v2 JSON; signature may be empty for a quote. */
    payment_payload: z.string(),
    merchant_name: z.string().min(1),
  })
  .passthrough();

export const estimateFeeInputSchema = z.union([
  estimateFeeLegacyInputSchema,
  estimateFeeLiveInputSchema,
]);

export const estimateFeeLegacyOutputSchema = z
  .object({
    token: evmAddressSchema,
    amount_raw: amountRawSchema,
    fee_raw: amountRawSchema,
    fee_token: evmAddressSchema.optional(),
    total_raw: amountRawSchema,
    fee_breakdown: z
      .array(
        z
          .object({
            name: z.string(),
            amount_raw: amountRawSchema,
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

/** Live estimate_fee output (locked quote). */
export const estimateFeeLiveOutputSchema = z
  .object({
    merchant_name: z.string(),
    token_total_raw: amountRawSchema,
    quote_expires_at: isoDateTimeSchema,
    token_usd: z.string(),
    gas_fee: z.string(),
  })
  .passthrough();

export const estimateFeeOutputSchema = z.union([
  estimateFeeLegacyOutputSchema,
  estimateFeeLiveOutputSchema,
]);

export type EstimateFeeLegacyInput = z.infer<
  typeof estimateFeeLegacyInputSchema
>;
export type EstimateFeeLiveInput = z.infer<typeof estimateFeeLiveInputSchema>;
export type EstimateFeeInput = z.infer<typeof estimateFeeInputSchema>;
export type EstimateFeeOutput = z.infer<
  typeof estimateFeeLegacyOutputSchema
> &
  Partial<z.infer<typeof estimateFeeLiveOutputSchema>>;

// ---------------------------------------------------------------------------
// 7. submit_payment
// ---------------------------------------------------------------------------

export const submitPaymentLegacyInputSchema = z.object({
  order_id: z.string().min(1),
  payment_id: z.string().min(1),
  signature: signatureSchema,
});

/** Live submit_payment input: the complete mandate JSON from finalize. */
export const submitPaymentLiveInputSchema = z
  .object({
    payment_mandate_json: z.string().min(1),
  })
  .passthrough();

export const submitPaymentInputSchema = z.union([
  submitPaymentLegacyInputSchema,
  submitPaymentLiveInputSchema,
]);

export const submitPaymentLegacyOutputSchema = z
  .object({
    payment_id: z.string().min(1),
    status: paymentStatusSchema,
    /** Null until the transaction is broadcast (R3). */
    tx_signature: z.string().nullable().optional(),
  })
  .passthrough();

/** Live submit_payment output (docs/live-schemas.json). */
export const submitPaymentLiveOutputSchema = z
  .object({
    data: requiredUnknownSchema,
  })
  .passthrough();

export const submitPaymentOutputSchema = z.union([
  submitPaymentLegacyOutputSchema,
  submitPaymentLiveOutputSchema,
]);

export type SubmitPaymentLegacyInput = z.infer<
  typeof submitPaymentLegacyInputSchema
>;
export type SubmitPaymentLiveInput = z.infer<
  typeof submitPaymentLiveInputSchema
>;
export type SubmitPaymentInput = z.infer<typeof submitPaymentInputSchema>;
export type SubmitPaymentOutput = z.infer<
  typeof submitPaymentLegacyOutputSchema
> &
  Partial<z.infer<typeof submitPaymentLiveOutputSchema>>;

// ---------------------------------------------------------------------------
// 8. query_payment
// ---------------------------------------------------------------------------

export const queryPaymentLegacyInputSchema = z.object({
  payment_id: z.string().min(1),
  /** Sent on EVERY query (R3). */
  expected_merchant_name: z.string().min(1),
});

/** Live query_payment input: look up by payment_request_id or flow_id. */
export const queryPaymentLiveInputSchema = z
  .object({
    payment_request_id: z.string().min(1).optional(),
    flow_id: z.string().min(1).optional(),
    expected_merchant_name: z.string().min(1),
  })
  .passthrough();

export const queryPaymentInputSchema = z.union([
  queryPaymentLegacyInputSchema,
  queryPaymentLiveInputSchema,
]);

export const queryPaymentLegacyOutputSchema = z
  .object({
    payment_id: z.string().min(1),
    status: paymentStatusSchema,
    tx_signature: z.string().nullable().optional(),
    attribution_verified: z.boolean().optional(),
    attribution_merchant_name: z.string().optional(),
    status_reason: z.string().optional(),
  })
  .passthrough();

/** Live query_payment output (docs/live-schemas.json). */
export const queryPaymentLiveOutputSchema = z
  .object({
    merchant_name: z.string(),
    expected_merchant_name: z.string(),
    payment_request_id: z.string().min(1),
    flow_id: z.string().min(1),
    status: paymentStatusSchema,
    attribution_verified: z.boolean(),
    payment: z
      .object({
        gas_fee_advanced: z.boolean(),
      })
      .passthrough(),
  })
  .passthrough();

export const queryPaymentOutputSchema = z.union([
  queryPaymentLegacyOutputSchema,
  queryPaymentLiveOutputSchema,
]);

export type QueryPaymentLegacyInput = z.infer<
  typeof queryPaymentLegacyInputSchema
>;
export type QueryPaymentLiveInput = z.infer<
  typeof queryPaymentLiveInputSchema
>;
export type QueryPaymentInput = z.infer<typeof queryPaymentInputSchema>;
export type QueryPaymentOutput = z.infer<
  typeof queryPaymentLegacyOutputSchema
> &
  Partial<z.infer<typeof queryPaymentLiveOutputSchema>>;

export const hspToolSchemas = {
  get_chain_config: {
    input: getChainConfigInputSchema,
    output: getChainConfigOutputSchema,
  },
  create_order: {
    input: createOrderInputSchema,
    output: createOrderOutputSchema,
  },
  get_order: {
    input: getOrderInputSchema,
    output: getOrderOutputSchema,
  },
  prepare_payment: {
    input: preparePaymentInputSchema,
    output: preparePaymentOutputSchema,
  },
  finalize_payment: {
    input: finalizePaymentInputSchema,
    output: finalizePaymentOutputSchema,
  },
  estimate_fee: {
    input: estimateFeeInputSchema,
    output: estimateFeeOutputSchema,
  },
  submit_payment: {
    input: submitPaymentInputSchema,
    output: submitPaymentOutputSchema,
  },
  query_payment: {
    input: queryPaymentInputSchema,
    output: queryPaymentOutputSchema,
  },
} as const;

export type HspToolName = keyof typeof hspToolSchemas;
