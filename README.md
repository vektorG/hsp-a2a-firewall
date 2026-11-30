# A2A Payment Firewall — HSP Track 2 (team kolit_vlom)

Deterministic spending guardrails for autonomous agent-to-agent payments via HashKey Smart Payment (HSP) MCP.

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
| **Live HSP settlement** | Verified real USDC transfer on Ethereum Sepolia: `0xb1abecfc10be03f229acc5270c7649c43c7d2e24b4aae1d09379a1a0fa522101` |
| **On-chain receipt on HSK Chain** | `AgentReceiptRegistry` anchored transaction: `0xe8bcf1c8c4bccf605c1acf11126940f6be22123a9414f49f2c80964ca2cf55ed` |
| **Pre-sign tampered quote block (`POLICY_MISMATCH`)** | Scenario 2 in UI (`02-tampered-quote`) & `tests/quoteValidation.test.ts` |
| **Daily spend & per-tx policy enforcement** | Scenario 3 (`03-over-limit`) & `tests/policy.test.ts` / `tests/stateMachine.test.ts` |
| **Crash-safe checkpoint / double-spend guard (`PENDING_PAYMENT_EXISTS`)** | `tests/paymentState.test.ts` & `npm run resume` |
| **Automated test suite** | `npm test` (62 tests passing, covering core invariants & MCP wire adapters) |

---

## Problem
AI agents that pay other agents can hallucinate invoices, overspend, or sign tampered quotes. HSP executes payments; it does not decide whether an agent SHOULD pay. We add that decision layer — before any EIP-712 signature.

## Architecture
BuyerAgent -> PolicyFirewall -> QuoteCrossCheck -> EIP-712 Sign
  -> HSP MCP (create_order/prepare/finalize/submit/query)
  -> Settlement -> AgentReceiptRegistry (HashKey Chain Testnet)

## Why it is safe
- **Deterministic policy**: `maxTxAmount`, `dailyLimit` (persistent spend ledger), merchant & token allowlists.
- **Pre-sign cross-check**: Server EIP-712 payload validated against approved intent (amount, recipient, token, chainId); mismatch triggers `POLICY_MISMATCH`, never signing.
- **Verbatim EIP-712 signing**: Supports EIP-3009 and Permit2; no hardcoded chain IDs or token addresses.
- **Resilient orchestration**: 30043 re-quotes on the same order; payment timeout recovery without order recreation.
- **Gated receipts**: `SETTLED` only after payment finalization AND attribution verification (`attribution_verified=true`), anchored to `AgentReceiptRegistry`.

## Limitations
1. **Dual-Chain Testnet Setup**: Settlement occurs on Ethereum Sepolia USDC, while cryptographic payment receipts are anchored to HashKey Chain Testnet (chainId 133).
2. **HSP QA Gateway IP Restriction**: The live HSP QA gateway requires an allowlisted IP address. For public viewing without IP barriers, the static GitHub Pages UI replays verified recorded traces (`mode=static`).
3. **PoS Finality Latency**: Ethereum Sepolia Proof-of-Stake finality can occasionally outlast the QA gateway `10003` timeout window; our orchestrator uses robust `payment-safe` polling and on-chain receipt verification to handle this safely.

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
