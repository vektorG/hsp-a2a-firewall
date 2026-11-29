import { useEffect, useState, type FormEvent } from 'react';
import type { PolicyFile } from '../types';

interface PolicyPanelProps {
  policy: PolicyFile;
  chainName: string;
  tokenSymbol: string;
  tokenDecimals: number;
  onSave: (policy: PolicyFile) => Promise<PolicyFile>;
}

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'error'; message: string };

const UNSIGNED_INTEGER = /^(?:0|[1-9][0-9]*)$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function PolicyPanel({
  policy,
  chainName,
  tokenSymbol,
  tokenDecimals,
  onSave,
}: PolicyPanelProps) {
  const [maxTxAmount, setMaxTxAmount] = useState(policy.maxTxAmount);
  const [dailyLimit, setDailyLimit] = useState(policy.dailyLimit);
  const [merchants, setMerchants] = useState(policy.allowedMerchants.join(', '));
  const [tokens, setTokens] = useState(policy.allowedTokens.join('\n'));
  const [state, setState] = useState<SaveState>({ kind: 'idle' });

  useEffect(() => {
    setMaxTxAmount(policy.maxTxAmount);
    setDailyLimit(policy.dailyLimit);
    setMerchants(policy.allowedMerchants.join(', '));
    setTokens(policy.allowedTokens.join('\n'));
  }, [policy]);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setState({ kind: 'saving' });

    const next: PolicyFile = {
      maxTxAmount: maxTxAmount.trim(),
      dailyLimit: dailyLimit.trim(),
      allowedMerchants: merchants
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
      allowedTokens: tokens
        .split(/[\s,]+/)
        .map((value) => value.trim())
        .filter(Boolean),
    };

    if (
      !UNSIGNED_INTEGER.test(next.maxTxAmount) ||
      !UNSIGNED_INTEGER.test(next.dailyLimit)
    ) {
      setState({
        kind: 'error',
        message: 'maxTx and dailyLimit must be unsigned integer base units.',
      });
      return;
    }

    if (next.allowedTokens.some((token) => !EVM_ADDRESS.test(token))) {
      setState({
        kind: 'error',
        message: 'Every allowed token must be a 42-character EVM address.',
      });
      return;
    }

    try {
      const saved = await onSave(next);
      setState({ kind: 'saved' });
      setMaxTxAmount(saved.maxTxAmount);
      setDailyLimit(saved.dailyLimit);
      setMerchants(saved.allowedMerchants.join(', '));
      setTokens(saved.allowedTokens.join('\n'));
    } catch (error) {
      setState({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return (
    <div className="policy-form">
      <h3>Spend policy</h3>
      <p className="panel-note">
        Checked before order creation and again against the server quote.
      </p>

      <form onSubmit={submit}>
        <div className="form-grid">
          <label className="field">
            <span>Max transaction (base units)</span>
            <input
              className="input mono"
              value={maxTxAmount}
              onChange={(event) => setMaxTxAmount(event.target.value)}
              inputMode="numeric"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span>Daily limit (base units)</span>
            <input
              className="input mono"
              value={dailyLimit}
              onChange={(event) => setDailyLimit(event.target.value)}
              inputMode="numeric"
              spellCheck={false}
            />
          </label>
        </div>

        <p className="form-help">
          {chainName}, {tokenSymbol} with {tokenDecimals} decimals. The daily
          limit demo uses the max transaction amount plus one.
        </p>

        <label className="field">
          <span>Allowed merchants (comma separated)</span>
          <input
            className="input"
            value={merchants}
            onChange={(event) => setMerchants(event.target.value)}
            spellCheck={false}
          />
        </label>

        <label className="field">
          <span>Allowed tokens (one address per line)</span>
          <textarea
            className="input textarea mono"
            value={tokens}
            onChange={(event) => setTokens(event.target.value)}
            spellCheck={false}
          />
        </label>

        <div className="form-actions">
          <button
            type="submit"
            disabled={state.kind === 'saving'}
            className="button-primary"
          >
            Save policy
          </button>

          {state.kind === 'saved' ? (
            <span className="form-status">
              <span className="dot dot-ok" aria-hidden="true" />
              Saved
            </span>
          ) : null}
          {state.kind === 'error' ? (
            <span className="form-status">
              <span className="dot dot-bad" aria-hidden="true" />
              {state.message}
            </span>
          ) : null}
          {state.kind === 'idle' ? (
            <span className="form-idle">Edits apply to the next demo run.</span>
          ) : null}
        </div>

        <p className="form-note">
          A denied intent never reaches the signer. The post-quote check
          re-validates the server total against the approved intent before any
          EIP-712 signature is produced.
        </p>
      </form>
    </div>
  );
}
