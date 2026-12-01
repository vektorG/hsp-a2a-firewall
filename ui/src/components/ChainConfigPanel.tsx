import type { ServerConfig } from '../types';
import { shortHash } from '../lib/format';

interface ChainConfigPanelProps {
  config: ServerConfig;
  mode: 'live' | 'static';
}

function FixtureMark({ fixture }: { fixture: boolean }) {
  if (!fixture) {
    return null;
  }
  return <span className="fixture">fixture</span>;
}

export function ChainConfigPanel({ config, mode }: ChainConfigPanelProps) {
  const chain = config.chain;
  const token = chain.token;
  const liveCaptured = chain.source === 'live';
  const fixture =
    chain.source === 'fixture' || (mode === 'static' && !liveCaptured);
  const tokenHref = chain.explorer_address_url
    ? `${chain.explorer_address_url}${token.address}`
    : undefined;
  const permit2Href =
    chain.permit2 && chain.explorer_address_url
      ? `${chain.explorer_address_url}${chain.permit2}`
      : undefined;

  return (
    <div className="chain-config">
      <h3>Chain configuration</h3>
      <p className="panel-note">
        {liveCaptured
          ? `${chain.capturedLabel ?? 'LIVE — captured from get_chain_config'} · values are not fixtures.`
          : mode === 'static'
            ? 'Recorded values. Rows marked fixture are not live.'
            : 'Values returned by get_chain_config for the selected profile.'}
      </p>

      <table className="chain-table">
        <tbody>
          <tr>
            <td>Chain id</td>
            <td>
              <span className="amount">{String(chain.chain_id)}</span>
              <FixtureMark fixture={fixture} />
            </td>
          </tr>
          <tr>
            <td>Chain name</td>
            <td>
              {chain.chain_name ?? 'Not advertised'}
              <FixtureMark fixture={fixture} />
            </td>
          </tr>
          <tr>
            <td>Token</td>
            <td>
              {token.symbol}
              {token.name ? `, ${token.name}` : ''}
              <FixtureMark fixture={fixture} />
            </td>
          </tr>
          <tr>
            <td>Token address</td>
            <td>
              {tokenHref ? (
                <a className="hash" href={tokenHref} target="_blank" rel="noreferrer">
                  {shortHash(token.address, 10, 8)}
                </a>
              ) : (
                <span className="mono">{shortHash(token.address, 10, 8)}</span>
              )}
              <FixtureMark fixture={fixture} />
            </td>
          </tr>
          <tr>
            <td>Decimals</td>
            <td>
              <span className="amount">{token.decimals}</span>
              <FixtureMark fixture={fixture} />
            </td>
          </tr>
          <tr>
            <td>Payment protocol</td>
            <td>
              <span className="mono">{chain.payment_protocol ?? 'Not advertised'}</span>
              <FixtureMark fixture={fixture} />
            </td>
          </tr>
          <tr>
            <td>Gas fee advanced</td>
            <td>
              <span
                className={
                  chain.gas_fee_advanced ? 'dot dot-ok' : 'dot dot-muted'
                }
                aria-hidden="true"
              />
              {chain.gas_fee_advanced ? 'Enabled' : 'Disabled'}
              <FixtureMark fixture={fixture} />
            </td>
          </tr>
          <tr>
            <td>Permit2</td>
            <td>
              {chain.permit2 ? (
                <>
                  {permit2Href ? (
                    <a className="hash" href={permit2Href} target="_blank" rel="noreferrer">
                      {shortHash(chain.permit2, 10, 8)}
                    </a>
                  ) : (
                    <span className="mono">{shortHash(chain.permit2, 10, 8)}</span>
                  )}
                  <span className="fixture">
                    {fixture ? 'fixture' : 'live QA spender'}
                  </span>
                </>
              ) : (
                'Not advertised'
              )}
            </td>
          </tr>
          <tr>
            <td>Explorer</td>
            <td>
              {chain.explorer_url ? (
                <a href={chain.explorer_url} target="_blank" rel="noreferrer">
                  {chain.explorer_url}
                </a>
              ) : (
                'Not advertised'
              )}
              <FixtureMark fixture={fixture} />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
