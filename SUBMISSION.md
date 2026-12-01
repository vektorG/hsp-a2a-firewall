# SUBMISSION.md — A2A Payment Firewall (HashKey Horizon Seoul Track 2)

**Team:** `kolit_vlom`
**GitHub:** https://github.com/vektorG/hsp-a2a-firewall
**Demo Website:** https://vektorg.github.io/hsp-a2a-firewall
**Demo Video:** `https://youtu.be/cWjNs361DOA`

---

## Live On-Chain Evidence
- **Live HSP Payment (Ethereum Sepolia, USDC, EIP-3009):**
  - Tx Hash: `0xb1abecfc10be03f229acc5270c7649c43c7d2e24b4aae1d09379a1a0fa522101`
  - Explorer: https://sepolia.etherscan.io/tx/0xb1abecfc10be03f229acc5270c7649c43c7d2e24b4aae1d09379a1a0fa522101
- **Live On-Chain Receipt (`AgentReceiptRegistry`, HashKey Chain Testnet, chainId 133):**
  - Tx Hash: `0xe8bcf1c8c4bccf605c1acf11126940f6be22123a9414f49f2c80964ca2cf55ed`
  - Explorer: https://testnet-explorer.hskchain.net/tx/0xe8bcf1c8c4bccf605c1acf11126940f6be22123a9414f49f2c80964ca2cf55ed
- **Deployed Contract (`AgentReceiptRegistry`, HashKey Chain Testnet):**
  - Address: `0x5a2e50040dd7242231ee593cf61f5d34e15ef121`
  - Explorer: https://testnet-explorer.hskchain.net/address/0x5a2e50040dd7242231ee593cf61f5d34e15ef121

---

## Claim → How to Verify

| Claim | Verification Method / Artifact |
| :--- | :--- |
| **Live HSP settlement** | Ethereum Sepolia tx `0xb1abecfc10be03f229acc5270c7649c43c7d2e24b4aae1d09379a1a0fa522101` (USDC, EIP-3009) |
| **On-chain receipt on HSK Chain** | `AgentReceiptRegistry` tx `0xe8bcf1c8c4bccf605c1acf11126940f6be22123a9414f49f2c80964ca2cf55ed` |
| **Pre-sign tampered quote block (`POLICY_MISMATCH`)** | UI scenario 2 (`02-tampered-quote`) + `tests/quoteValidation.test.ts` |
| **Daily spend & per-tx policy enforcement** | UI scenario 3 (`03-over-limit`) + `tests/policy.test.ts` / `tests/stateMachine.test.ts` |
| **Crash-safe checkpoint / double-spend guard (`PENDING_PAYMENT_EXISTS`)** | `tests/paymentState.test.ts` + `npm run resume` |
| **Automated test suite** | `npm test` — 62 passed, 2 skipped |

---

## Limitations
- **Dual-chain testnet setup:** Settlement is on Ethereum Sepolia USDC; the receipt registry is on HashKey Chain Testnet (chainId 133).
- **HSP QA gateway IP restriction:** The live HSP QA gateway requires an allowlisted IP, so the static GitHub Pages UI replays recorded traces instead of making live calls.
- **Sepolia PoS finality:** Finality can outlast the QA gateway `10003` timeout, so `payment-safe` polling plus on-chain receipt verification is used when needed.

---

## Executive Summary
A2A Payment Firewall adds a deterministic spending guardrail layer to HashKey Smart Payment (HSP) agent payments. Before an agent signs any EIP-712 mandate, our firewall enforces per-tx and daily spend limits, merchant/token allowlists, and cross-checks the server quote against the approved intent — instantly blocking tampered or hallucinated invoices before signature.

Settled payments are anchored to an immutable `AgentReceiptRegistry` on HashKey Chain Testnet. Built strictly per the official HSP Agentic Payment Guide (all 8 MCP tools, no hardcoded chains/tokens), backed by 62 passing tests and a live interactive debug UI.

## Core Features & Compliance
- **Pre-Sign Firewall Gates**: Halts execution on `POLICY_MISMATCH`, `EXCEEDS_MAX_TX`, `EXCEEDS_DAILY_LIMIT`, or `UNTRUSTED_MERCHANT` before touching the signer.
- **Crash-Safe Checkpoints**: Double-spend prevention and `PENDING_PAYMENT_EXISTS` guards with `npm run resume`.
- **Institutional Compliance**: Aligns with HashKey's focus on auditable oversight, persistent spend limits, and on-chain receipt trails.
- **Roadmap**: Multi-agent marketplace, reusable mandates, and mainnet production.
