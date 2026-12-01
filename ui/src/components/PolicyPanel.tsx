import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { PolicyFile } from '../types';
import {
  PolicyEngine,
  type PolicyReason,
} from '../../../src/core/policy';
import { cn, formatAmount } from '../lib/format';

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

interface SandboxVerdict {
  allowed: boolean;
  code?: PolicyReason | 'POLICY_MISMATCH';
  message: string;
}

const UNSIGNED_INTEGER = /^(?:0|[1-9][0-9]*)$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function parseUnsigned(value: string): bigint | null {
  const trimmed = value.trim();
  return UNSIGNED_INTEGER.test(trimmed) ? BigInt(trimmed) : null;
}

function merchantList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function tokenList(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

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

  const [intentMerchant, setIntentMerchant] = useState(
    policy.allowedMerchants[0] ?? '',
  );
  const [intentToken, setIntentToken] = useState(policy.allowedTokens[0] ?? '');
  const [intentAmount, setIntentAmount] = useState(policy.maxTxAmount);
  const [spentToday, setSpentToday] = useState('0');
  const [quotedAmount, setQuotedAmount] = useState('');

  useEffect(() => {
    setMaxTxAmount(policy.maxTxAmount);
    setDailyLimit(policy.dailyLimit);
    setMerchants(policy.allowedMerchants.join(', '));
    setTokens(policy.allowedTokens.join('\n'));
    setIntentMerchant(policy.allowedMerchants[0] ?? '');
    setIntentToken(policy.allowedTokens[0] ?? '');
    setIntentAmount(policy.maxTxAmount);
  }, [policy]);

  function amountText(raw: bigint): string {
    return `${formatAmount(raw.toString(), tokenDecimals)} ${tokenSymbol}`;
  }

  const sandbox = useMemo<SandboxVerdict>(() => {
    const maxTx = parseUnsigned(maxTxAmount);
    const daily = parseUnsigned(dailyLimit);

    if (maxTx === null || daily === null) {
      return {
        allowed: false,
        code: 'INVALID_AMOUNT',
        message: 'maxTx and dailyLimit must be unsigned integer base units.',
      };
    }

    const amount = parseUnsigned(intentAmount);
    const spent = parseUnsigned(spentToday);

    if (amount === null || spent === null) {
      return {
        allowed: false,
        code: 'INVALID_AMOUNT',
        message: 'Amount and already-spent must be unsigned integer base units.',
      };
    }

    const engine = new PolicyEngine({
      maxTxAmount: maxTx,
      dailyLimit: daily,
      allowedMerchants: merchantList(merchants),
      allowedTokens: tokenList(tokens),
    });

    const decision = engine.evaluate(
      {
        merchantName: intentMerchant.trim(),
        token: intentToken.trim(),
        amount,
      },
      spent,
    );

    if (!decision.allowed) {
      switch (decision.reason) {
        case 'EXCEEDS_MAX_TX':
          return {
            allowed: false,
            code: decision.reason,
            message: `${amountText(amount)} exceeds maxTx of ${amountText(maxTx)}.`,
          };
        case 'EXCEEDS_DAILY_LIMIT':
          return {
            allowed: false,
            code: decision.reason,
            message: `${amountText(spent)} already spent, so ${amountText(amount)} would exceed the daily limit of ${amountText(daily)}.`,
          };
        case 'UNTRUSTED_MERCHANT':
          return {
            allowed: false,
            code: decision.reason,
            message: `"${intentMerchant.trim() || '(empty merchant)'}" is not in allowedMerchants.`,
          };
        case 'UNSUPPORTED_TOKEN':
          return {
            allowed: false,
            code: decision.reason,
            message: `${intentToken.trim() || '(empty token)'} is not in allowedTokens.`,
          };
        default:
          return {
            allowed: false,
            code: decision.reason,
            message: 'The amount must be greater than zero.',
          };
      }
    }

    const quoteRaw = quotedAmount.trim();
    if (quoteRaw) {
      const quote = parseUnsigned(quoteRaw);
      if (quote === null) {
        return {
          allowed: false,
          code: 'POLICY_MISMATCH',
          message: 'The simulated server quote must be an unsigned integer.',
        };
      }
      if (quote !== amount) {
        return {
          allowed: false,
          code: 'POLICY_MISMATCH',
          message: `Pre-sign check: server quote ${amountText(quote)} did not match the approved ${amountText(amount)}. The signer is never called.`,
        };
      }
    }

    return {
      allowed: true,
      message: quoteRaw
        ? 'Policy checks passed and the server quote matches the approved intent.'
        : 'Policy checks passed. Add a tampered quote to test the pre-sign cross-check.',
    };
  }, [
    dailyLimit,
    intentAmount,
    intentMerchant,
    intentToken,
    maxTxAmount,
    merchants,
    quotedAmount,
    spentToday,
    tokenDecimals,
    tokenSymbol,
    tokens,
  ]);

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

      <div className="sandbox">
        <h3>Test a payment intent</h3>
        <p className="panel-note">
          Runs the same deterministic checks against the policy values above.
          No keys, no signing, no network.
        </p>

        <div className="sandbox-fields">
          <div className="form-grid">
            <label className="field">
              <span>Merchant</span>
              <input
                className="input"
                value={intentMerchant}
                onChange={(event) => setIntentMerchant(event.target.value)}
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Token address</span>
              <input
                className="input mono"
                value={intentToken}
                onChange={(event) => setIntentToken(event.target.value)}
                spellCheck={false}
              />
            </label>
          </div>

          <div className="form-grid">
            <label className="field">
              <span>Payment amount (base units)</span>
              <input
                className="input mono"
                value={intentAmount}
                onChange={(event) => setIntentAmount(event.target.value)}
                inputMode="numeric"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Already spent today (base units)</span>
              <input
                className="input mono"
                value={spentToday}
                onChange={(event) => setSpentToday(event.target.value)}
                inputMode="numeric"
                spellCheck={false}
              />
            </label>
          </div>

          <label className="field">
            <span>Simulate tampered server quote (optional)</span>
            <input
              className="input mono"
              value={quotedAmount}
              onChange={(event) => setQuotedAmount(event.target.value)}
              inputMode="numeric"
              placeholder="Leave empty for an honest quote"
              spellCheck={false}
            />
          </label>
        </div>

        <div
          className={cn(
            'verdict',
            'sandbox-verdict',
            sandbox.allowed ? 'verdict-ok' : 'verdict-bad',
          )}
          role="status"
          aria-live="polite"
        >
          <span className="sandbox-verdict-head">
            <span className="sandbox-verdict-label">
              {sandbox.allowed ? 'Allow' : 'Blocked'}
            </span>
            {sandbox.code ? (
              <span className="mono sandbox-code">{sandbox.code}</span>
            ) : null}
          </span>
          <span className="sandbox-message">{sandbox.message}</span>
        </div>

        <p className="form-help">
          Policy engine runs live in your browser. Settlement responses are
          recorded from real HSP QA runs.
        </p>
      </div>
    </div>
  );
}
