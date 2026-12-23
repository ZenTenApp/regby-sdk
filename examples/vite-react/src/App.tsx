import { RegbyProvider, useCountdown, useFollowUps, useRequest, useRedeem, useSendFollowUp } from '@regby/react';
import {
  REGBY_ERROR_TEXT_EN,
  createRegbyClient,
  displayableContent,
  formatCode,
  generateLocalSigner,
  type RegbyClient,
  type RegbyError,
} from '@regby/sdk/client';
import { createMatchStore, type MatchStore } from '@regby/sdk/match';
import { useEffect, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';

import type { Network } from './wiring';

const PANE: CSSProperties = { flex: 1, padding: 16, border: '1px solid #ccc', borderRadius: 8, minWidth: 280 };

/** One signed-in identity per pane, closed when the pane goes away. */
function useClient(network: Network, matches: MatchStore | null): RegbyClient | null {
  const [client, setClient] = useState<RegbyClient | null>(null);
  useEffect(() => {
    const created = createRegbyClient({
      signer: generateLocalSigner(),
      clientName: 'regby-sdk-vite-demo',
      envelope: 'nip17', // the default, hides who talks to the broker; 'nip04' for a signer without NIP-44
      ...network.connect(),
      ...(matches === null ? {} : { matches }),
    });
    setClient(created);
    return () => {
      created.close();
    };
  }, [network, matches]);
  return client;
}

function Failure({ error }: { error: RegbyError | null }): ReactElement | null {
  return error === null ? null : <p style={{ color: '#b00' }}>{REGBY_ERROR_TEXT_EN[error.reason]}</p>;
}

function Merchant(): ReactElement {
  const [text, setText] = useState('Any text you want to share');
  const [inbox, setInbox] = useState<string[]>([]);
  const { request, snapshot, status, error } = useRequest();
  const left = useCountdown(snapshot?.expiresAt ?? null);
  useFollowUps((followUp) => {
    const from = followUp.match === null ? 'a stranger' : 'the customer';
    setInbox((lines) => [...lines, `${displayableContent(followUp.message.content).text} (from ${from})`]);
  });

  return (
    <section style={PANE}>
      <h2>Merchant</h2>
      <textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} style={{ width: '100%' }} />
      <button type="button" disabled={status === 'pending'} onClick={() => void request(text)}>
        Get a code
      </button>
      <Failure error={error} />
      {snapshot !== null && (
        <div>
          <p style={{ fontSize: 32, letterSpacing: 4, fontFamily: 'monospace' }}>{formatCode(snapshot.code)}</p>
          <p>
            {snapshot.phase === 'live' && `Valid for ${left ?? 0} s`}
            {snapshot.phase === 'expired' && 'Expired'}
            {snapshot.phase === 'redeemed' && `Redeemed by ${snapshot.customer?.slice(0, 8) ?? '?'}…`}
            {snapshot.phase === 'conflict' && 'Someone else typed it too: the exchange is void'}
          </p>
        </div>
      )}
      {inbox.length > 0 && (
        <ul>
          {inbox.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Customer(): ReactElement {
  const [code, setCode] = useState('');
  const { redeem, redeemed, status, error } = useRedeem();
  const followUp = useSendFollowUp();

  return (
    <section style={PANE}>
      <h2>Customer</h2>
      <input value={code} onChange={(event) => setCode(event.target.value)} placeholder="8-digit code" inputMode="numeric" />
      <button type="button" disabled={status === 'pending'} onClick={() => void redeem(code)}>
        Redeem
      </button>
      <Failure error={error} />
      {redeemed !== null && (
        <div>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{displayableContent(redeemed.content).text}</pre>
          <button type="button" disabled={followUp.status === 'pending'} onClick={() => void followUp.send(redeemed, 'got it, thanks')}>
            Reply: got it
          </button>
          {followUp.status === 'success' && <p>Sent.</p>}
          <Failure error={followUp.error} />
        </div>
      )}
    </section>
  );
}

function Pane({ network, matches, children }: { network: Network; matches: MatchStore | null; children: ReactNode }): ReactElement {
  const client = useClient(network, matches);
  return <RegbyProvider client={client}>{children}</RegbyProvider>;
}

const merchantMatches = createMatchStore();

export function App({ network }: { network: Network }): ReactElement {
  return (
    <main style={{ fontFamily: 'system-ui', maxWidth: 960, margin: '24px auto' }}>
      <h1>ReGBY demo ({network.mode})</h1>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <Pane network={network} matches={merchantMatches}>
          <Merchant />
        </Pane>
        <Pane network={network} matches={null}>
          <Customer />
        </Pane>
      </div>
    </main>
  );
}
