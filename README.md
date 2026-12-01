# A2A Payment Firewall — HSP Track 2 (team kolit_vlom)

Deterministic spending guardrails plus a pre-sign EIP-712 cross-check of the payment server for autonomous agent-to-agent payments via HashKey Smart Payment (HSP) MCP.

Demo video: `https://youtu.be/CaIgriUkDW0`

---

## Verified Live On-Chain Evidence

We have completed a real, live end-to-end A2A payment on the live HSP QA server (`mcp-qa.hashkeymerchant.com`) and recorded the immutable receipt on HashKey Chain Testnet:

- **Live HSP Payment (Ethereum Sepolia, USDC, EIP-3009):**
  - Tx Hash: `0xb1abecfc10be03f229acc5270c7649c43c7d2e24b4aae1d09379a1a0fa522101`
  - Explorer: [Etherscan Sepolia Transaction](https://sepolia.etherscan.io/tx/0xb1abecfc10be03f229acc5270c7649c43c7d2e24b4aae1d09379a1a0fa522101)

- **Live On-Chain Receipt (`AgentReceiptRegistry`, HashKey Chain Testnet, chainId 133):**
  - Tx Hash: `0xe8bcf1c8c4bccf605c1acf11126940f6be22123a9414f49f2c80964ca2cf55ed`
  - Explorer: [HashKey Chain Testnet Explorer TX](https://testnet-explorer.hskchain.net/tx/0xe8bcf1c8c4bccf605c1acf11126940f6be22123a9414f49f2c80964ca2cf55ed)

- **Deployed Contract (`AgentReceiptRegistry`, HashKey Chain Testnet):**
  - Address: `0x5a2e50040dd7242231ee593cf61f5d34e15ef121`
  - Explorer: [HashKey Chain Testnet Contract Explorer](https://testnet-explorer.hskchain.net/address/0x5a2e50040dd7242231ee593cf61f5d34e15ef121)

---

## Claim → How to Verify

| Claim | Verification Method / Artifact |
| :--- | :--- |
| **Live HSP settlements** | Full run table above, the UI **Live Ledger**, and raw runs in [`evidence/tx/live-batch-summary.json`](evidence/tx/live-batch-summary.json). |
| **On-chain receipts on HSK Chain** | Each settled row links the real `AgentReceiptRegistry` transaction on the HSK Testnet explorer; raw receipts are in the same batch summary. |
| **Two-path finality** | Each run records `finality` and `attribution`; on-chain-fallback runs contain a `reconciled=ONCHAIN_VERIFIED` trace event with `verified_events: [Transfer, AuthorizationUsed]`. |
| **Captured live traces** | `data/live-evidence.json` stores the real `TraceEvent[]`; click a row with `view trace` in the **Live Ledger** to render it in the Trace table. Earlier runs say `batch summary only — trace not captured`. |
| **Pre-sign tampered quote block (`POLICY_MISMATCH`)** | Scenario 2 in UI (`02-tampered-quote`) & `tests/quoteValidation.test.ts` |
| **Daily spend & per-tx policy enforcement** | Scenario 3 (`03-over-limit`) & `tests/policy.test.ts` / `tests/stateMachine.test.ts` |
| **Crash-safe checkpoint / double-spend guard (`PENDING_PAYMENT_EXISTS`)** | `tests/paymentState.test.ts` & `npm run resume` |
| **Automated test suite** | `npm test` (62 tests passing, covering core invariants & MCP wire adapters) |

---

## Problem
AI agents that pay other agents can hallucinate invoices, overspend, or sign tampered quotes. Agent-side guardrails get most of the attention because the agent is an obvious failure point.

But the payment server is in the trust path too. A compromised or faulty gateway can inflate the quote, swap the recipient, or return a different token after the agent has already decided to pay — and an agent-side guardrail will happily sign it, because the agent never sees anything but the server's quote.

HSP executes payments; it does not decide whether an agent SHOULD pay, and it does not prove the server's quote matches the approved intent. We add both checks — before any EIP-712 signature.

## Threat model

| Threat | Typical agent-side guardrails | A2A Payment Firewall |
| :--- | :--- | :--- |
| Rogue agent overspends | Yes | Yes (policy gate + daily ledger) |
| Compromised server inflates quote or swaps recipient | No | Yes (pre-sign EIP-712 cross-check) |
| Crash mid-payment causes double-spend | Rarely | Yes (checkpoint guard) |

## Why not just an agent-side guardrail
An agent-side guardrail runs inside the same trust boundary as the agent. It can stop a confused agent from overspending, but it still trusts whatever quote the payment server returns. If that server is compromised, faulty, or simply buggy, the guardrail sees a plausible-looking EIP-712 payload and signs it.

A2A Payment Firewall sits between the agent and the gateway and re-derives what was approved. Before signing, it cross-checks the server's EIP-712 quote — amount, recipient, token and chain id — against the approved intent, and fails closed with `POLICY_MISMATCH` instead of submitting a signature. The daily spend ledger and checkpoint guard cover the failure modes that agent-side code alone cannot observe.

## Architecture
BuyerAgent -> PolicyFirewall -> QuoteCrossCheck -> EIP-712 Sign
  -> HSP MCP (create_order/prepare/finalize/submit/query)
  -> Settlement -> AgentReceiptRegistry (HashKey Chain Testnet)

## Why it is safe
- **Deterministic policy**: `maxTxAmount`, `dailyLimit` (persistent spend ledger), merchant & token allowlists.
- **Pre-sign cross-check**: Server EIP-712 payload validated against approved intent (amount, recipient, token, chainId); mismatch triggers `POLICY_MISMATCH`, never signing.
- **Verbatim EIP-712 signing**: Supports EIP-3009 and Permit2; no hardcoded chain IDs or token addresses.
- **Resilient orchestration**: 30043 re-quotes on the same order; payment timeout recovery without order recreation.
- **Gated receipts** — a receipt is anchored only after verified finality:
  - **Primary**: HSP `payment-finalized` AND `attribution_verified=true`.
  - **Fallback (documented)**: when the QA gateway returns `10003`/timeout, we verify the ERC-20 `Transfer` + `AuthorizationUsed` events on Sepolia via RPC before anchoring. Such runs are labeled `SETTLED` (on-chain finality) and gateway attribution is marked unavailable.

## Limitations
1. **Dual-Chain Testnet Setup**: Settlement occurs on Ethereum Sepolia USDC, while cryptographic payment receipts are anchored to HashKey Chain Testnet (chainId 133).
2. **HSP QA Gateway IP Restriction**: The live HSP QA gateway requires an allowlisted IP address. For public viewing without IP barriers, the static GitHub Pages UI replays verified recorded traces (`mode=static`).
3. **PoS Finality Latency**: Ethereum Sepolia Proof-of-Stake finality can occasionally outlast the QA gateway `10003` timeout window; our orchestrator uses robust `payment-safe` polling and on-chain receipt verification to handle this safely.
4. **Live finality vs. gateway attribution**: Some live settlements finalized on-chain while the QA gateway returned `10003` before attribution confirmation. Those runs are explicitly labeled `SETTLED (on-chain finality)` and their gateway attribution is recorded as unavailable. The fallback checks the Sepolia ERC-20 `Transfer` and `AuthorizationUsed` events via RPC before the HSK receipt is anchored; it does not invent or backfill gateway attribution.
5. **Trace provenance**: Earlier live runs were retained as batch summaries only. They are labelled `batch summary only — trace not captured` and are never given synthesized retroactive traces.

## Quickstart
```bash
cp .env.example .env               # configure keys & RPCs
npm install && npm test            # run 62 automated tests
npm run preflight -- --mock        # check balances and config
npm run demo-payment -- --mock     # run mock payment trace
# Live QA run (requires allowlisted IP):
npm run preflight && npm run demo-payment
```

## Team & Links
- **Team**: `kolit_vlom` (solo)
- **Website**: https://vektorg.github.io/hsp-a2a-firewall/
- **GitHub**: https://github.com/vektorG/hsp-a2a-firewall
- **X**: https://x.com/simon_zxc
