const PIPELINE = [
  {
    title: 'Agent intent',
    detail: 'the merchant, token and amount the agent wants to pay.',
  },
  {
    title: 'Policy gate',
    detail: 'max transaction, daily spend, merchant and token allowlists.',
  },
  {
    title: 'Quote cross-check',
    detail: 'the EIP-712 amount, recipient, token and chain id against the intent.',
  },
  {
    title: 'HSP settlement',
    detail: 'create, prepare, finalize, submit and query.',
  },
  {
    title: 'Receipt anchor',
    detail: 'AgentReceiptRegistry on HSK after verified finality.',
  },
];

const THREATS = [
  {
    threat: 'Rogue agent overspends',
    agentSide: 'Yes',
    firewall: 'Yes (policy gate + daily ledger)',
  },
  {
    threat: 'Compromised server inflates quote or swaps recipient',
    agentSide: 'No',
    firewall: 'Yes (pre-sign EIP-712 cross-check)',
  },
  {
    threat: 'Crash mid-payment causes double-spend',
    agentSide: 'Rarely',
    firewall: 'Yes (checkpoint guard)',
  },
];

export function HowItWorks() {
  return (
    <section id="how-it-works" className="section">
      <div className="wrap how-wrap">
        <h2>How it works</h2>

        <div className="how-grid">
          <div>
            <ol className="steps">
              {PIPELINE.map((step) => (
                <li key={step.title}>
                  <strong>{step.title}</strong> {step.detail}
                </li>
              ))}
            </ol>
            <p className="panel-note">
              Gated receipts — a receipt is anchored only after verified
              finality. Primary: HSP payment-finalized AND
              attribution_verified=true. Fallback (documented): when the QA
              gateway returns 10003/timeout, we verify the ERC-20 Transfer +
              AuthorizationUsed events on Sepolia via RPC before anchoring. Such
              runs are labeled SETTLED (on-chain finality) and gateway
              attribution is marked unavailable.
            </p>
          </div>

          <div className="roadmap">
            <h3>Roadmap</h3>
            <p>
              Firewall core is shipped. Deterministic policy checks run before
              order creation, and the pre-sign cross-check verifies the server
              quote against the approved intent.
            </p>
            <p>
              The trace control plane is live. SSE feeds the same state machine
              into this page, chain profiles switch at runtime, and policy edits
              persist to disk.
            </p>
            <p>
              Next is an agent SDK: drop-in middleware for A2A runtimes,
              merchant-scoped policy packs and additional settlement rails.
            </p>
          </div>
        </div>

        <div className="threat-model">
          <h3>Threat model</h3>
          <table className="threat-table">
            <thead>
              <tr>
                <th scope="col">Threat</th>
                <th scope="col">Typical agent-side guardrails</th>
                <th scope="col">A2A Payment Firewall</th>
              </tr>
            </thead>
            <tbody>
              {THREATS.map((row) => (
                <tr key={row.threat}>
                  <td data-label="Threat">{row.threat}</td>
                  <td data-label="Agent-side guardrails" className="threat-muted">
                    {row.agentSide}
                  </td>
                  <td data-label="A2A Payment Firewall" className="threat-covered">
                    {row.firewall}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
