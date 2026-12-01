# A2A Payment Firewall — HSP Track 2 (team kolit_vlom)

Deterministic spending guardrails plus a pre-sign EIP-712 cross-check of the payment server for autonomous agent-to-agent payments via HashKey Smart Payment (HSP) MCP.

Demo video: `https://youtu.be/CaIgriUkDW0`

---

## Verified Live On-Chain Evidence

All seven settled runs and both policy-blocked runs are listed below. Six batch settlements plus both blocks are in [`evidence/tx/live-batch-summary.json`](evidence/tx/live-batch-summary.json); the original live run is preserved in `data/live-evidence.json`. Settled rows follow the two-path finality model described above. The two newest runs include full captured traces in the UI **Live Ledger**; earlier runs are explicitly labelled `batch summary only — trace not captured`.

| Run id | Amount | Verdict | Sepolia tx | HSK receipt tx |
| :--- | :--- | :--- | :--- | :--- |
| `live-legacy-001` | original live run | SETTLED (original live run) | [0xb1abecfc10be03f229acc5270c7649c43c7d2e24b4aae1d09379a1a0fa522101](https://sepolia.etherscan.io/tx/0xb1abecfc10be03f229acc5270c7649c43c7d2e24b4aae1d09379a1a0fa522101) | [0xe8bcf1c8c4bccf605c1acf11126940f6be22123a9414f49f2c80964ca2cf55ed](https://testnet-explorer.hskchain.net/tx/0xe8bcf1c8c4bccf605c1acf11126940f6be22123a9414f49f2c80964ca2cf55ed) |
| `live-valid-001-20261201112903109-01` | 0.001001 USDC | SETTLED (on-chain finality) | [0x6206313fd9a43b1074a31116eb9d11bf1d9d1b63a0d16b21390f37e203c2fd23](https://sepolia.etherscan.io/tx/0x6206313fd9a43b1074a31116eb9d11bf1d9d1b63a0d16b21390f37e203c2fd23) | [0x3a88a0273cd5539522dbce72673b2033ff142a9c46aaf32a64f33d2398c91c77](https://testnet-explorer.hskchain.net/tx/0x3a88a0273cd5539522dbce72673b2033ff142a9c46aaf32a64f33d2398c91c77) |
| `live-valid-002-20261201112903109-02` | 0.001501 USDC | SETTLED (on-chain finality) | [0x28b8ca98809692039b3cdf7db41e736920a6fd9678ebf3eb8bb8472a92da2e84](https://sepolia.etherscan.io/tx/0x28b8ca98809692039b3cdf7db41e736920a6fd9678ebf3eb8bb8472a92da2e84) | [0xf32915a37f1015350b98270293aef0b5194a86834ebd98eda67e7ddb8cbf21fa](https://testnet-explorer.hskchain.net/tx/0xf32915a37f1015350b98270293aef0b5194a86834ebd98eda67e7ddb8cbf21fa) |
| `live-valid-003-20261201112903109-03` | 0.002001 USDC | SETTLED (on-chain finality) | [0x7283f9a08aca1ccd186ec70dc37ee133dccc8a49c975693a617bbbfaa4143177](https://sepolia.etherscan.io/tx/0x7283f9a08aca1ccd186ec70dc37ee133dccc8a49c975693a617bbbfaa4143177) | [0xc39d1acd0bc15e290d2c7713f378868f1d157ab6b2ccc588f38e7e1acde00b1c](https://testnet-explorer.hskchain.net/tx/0xc39d1acd0bc15e290d2c7713f378868f1d157ab6b2ccc588f38e7e1acde00b1c) |
| `live-valid-004-20261201112903109-04` | 0.002501 USDC | SETTLED (on-chain finality) | [0x4d317e81d242cceccbccf1c813cdbe14f3bcc54bd2e9fa4a2848b2359e8f5ab3](https://sepolia.etherscan.io/tx/0x4d317e81d242cceccbccf1c813cdbe14f3bcc54bd2e9fa4a2848b2359e8f5ab3) | [0x40dcd18e3f4d638f27c2937283179ce018eb82e62ad91b62b70e5ff9b09cf958](https://testnet-explorer.hskchain.net/tx/0x40dcd18e3f4d638f27c2937283179ce018eb82e62ad91b62b70e5ff9b09cf958) |
| `live-trace-001-20261201132713601-05` | 0.0012 USDC | SETTLED (on-chain finality) | [0xaa5325c2ac7cfaae868258a2341a1b087ea7a872f9886094f875219681c5380a](https://sepolia.etherscan.io/tx/0xaa5325c2ac7cfaae868258a2341a1b087ea7a872f9886094f875219681c5380a) | [0x1fea09f57edfc0a4a9b04e47fd0fa259bb5716e210adb651fb81e5bbfbb0431e](https://testnet-explorer.hskchain.net/tx/0x1fea09f57edfc0a4a9b04e47fd0fa259bb5716e210adb651fb81e5bbfbb0431e) |
| `live-trace-002-20261201132713601-06` | 0.0013 USDC | SETTLED (on-chain finality) | [0xa4ff5d9c27bbfe462891f67801eed17ec6ef86a698a2283237a36de33e985a53](https://sepolia.etherscan.io/tx/0xa4ff5d9c27bbfe462891f67801eed17ec6ef86a698a2283237a36de33e985a53) | [0x260d0386cfe3f87102775e1fab4c3889f904806460ed0a0784db2601c30d991a](https://testnet-explorer.hskchain.net/tx/0x260d0386cfe3f87102775e1fab4c3889f904806460ed0a0784db2601c30d991a) |
| `live-block-over-max-20261201112903109-05` | 1.000001 USDC | POLICY_BLOCKED (EXCEEDS_MAX_TX) | — | — |
| `live-block-untrusted-merchant-20261201112903109-06` | 0.001 USDC | POLICY_BLOCKED (UNTRUSTED_MERCHANT) | — | — |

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
