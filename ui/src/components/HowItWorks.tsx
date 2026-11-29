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
    detail: 'AgentReceiptRegistry on HSK after attribution is verified.',
  },
];

export function HowItWorks() {
  return (
    <section id="how-it-works" className="section">
      <div className="wrap how-wrap">
        <h2>How it works</h2>

        <div className="how-grid">
          <ol className="steps">
            {PIPELINE.map((step) => (
              <li key={step.title}>
                <strong>{step.title}</strong> {step.detail}
              </li>
            ))}
          </ol>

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
      </div>
    </section>
  );
}
