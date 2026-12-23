# @regby/react

React hooks for [ReGBY](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/sdk) on the web and React Native: pair two people
with a one-time code, optionally handing over a short text. Nothing here
touches the DOM.

```sh
npm install @regby/react @regby/sdk nostr-tools
```

## Setup

The app owns the client: create it for the signed-in identity, close it on
sign-out, and hand it to the provider. `null` means signed out.

```tsx
import { RegbyProvider, useBrokerKey } from '@regby/react';
import { createRegbyClient, type RegbyClient, type RegbySigner } from '@regby/sdk/client';
import { REGBY_BROKER_SOURCES, REGBY_REFERENCE_RELAYS } from '@regby/sdk/relays';
import { useEffect, useState, type ReactNode } from 'react';

function Regby({ signer, children }: { signer: RegbySigner | null; children: ReactNode }) {
  // Two of the broker's three published sources must name the same key.
  const broker = useBrokerKey(REGBY_BROKER_SOURCES);
  const brokerPubkey = broker.status === 'resolved' ? broker.pubkey : null;
  const [client, setClient] = useState<RegbyClient | null>(null);
  useEffect(() => {
    if (signer === null || brokerPubkey === null) return;
    const regby = createRegbyClient({
      signer,
      broker: { pubkey: brokerPubkey },
      relays: REGBY_REFERENCE_RELAYS,
      clientName: 'my-app',
      envelope: 'nip17', // the default, hides who talks to the broker; 'nip04' for a signer without NIP-44
    });
    setClient(regby);
    return () => {
      regby.close();
      setClient(null);
    };
  }, [signer, brokerPubkey]);
  if (broker.status === 'mismatch') return <p role="alert">Broker keys do not match ({broker.sources.join(', ')}).</p>;
  if (broker.status === 'failed') return <p role="alert">Could not verify the broker. Reload to try again.</p>;
  return <RegbyProvider client={client}>{children}</RegbyProvider>;
}
```

`useBrokerKey` asks once per mount and holds the key in memory only; see
[The broker's key](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/sdk#the-brokers-key) for the verdicts and what each asks
of the app. Mount it where it lives as long as the session (the app root), and
pass `sources` as a module constant.

To tell the broker's operator what goes wrong, create one reporter for the
page ([Reports to Guardian](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/sdk#reports-to-guardian)), give it to
`createRegbyClient`, and pass the verdict on, since it comes before there is
a client:

```tsx
const reporter = useMemo(() => createGuardianReporter(options), []);
useBrokerKeyReports(reporter, broker);
```

## Merchant

```tsx
const { request, snapshot, status, error } = useRequest();
const secondsLeft = useCountdown(snapshot?.expiresAt ?? null);

<button onClick={() => void request()}>Get a code</button>; // request(text) sends a text along
// snapshot.phase: live | expired | redeemed | conflict
// snapshot.customer: the customer's pubkey once redeemed
```

The session stops on a new request, `reset()`, a client change or unmount.
`useCodeSession(session)` reads any session you hold yourself.

## Customer

```tsx
import { normalizeCode } from '@regby/sdk/client';

const { redeem, redeemed, status, error } = useRedeem();
const followUp = useSendFollowUp();

// input: what the customer typed, kept as a string
<button disabled={normalizeCode(input) === null} onClick={() => void redeem(input)}>Redeem</button>;
// redeemed.from: the merchant's pubkey; redeemed.content: their text, if any
{redeemed !== null && <button onClick={() => void followUp.send(redeemed, 'hello')}>Say hello</button>}
```

`normalizeCode` accepts exactly what `redeem` sends, so the button turns on
once the typed code can go out.

## Follow-ups

```tsx
useFollowUps(({ message, code, match }) => {
  // match is null for a stranger who copied the code
});
```

## React Native

The same hooks, with native components. Load the `crypto.getRandomValues`
polyfill first in the entry file; bare React Native also needs a `TextDecoder`
([setup](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/sdk#react-native)).

```ts
// index.ts
import 'react-native-get-random-values';
import { registerRootComponent } from 'expo';

import App from './App';

registerRootComponent(App);
```

```tsx
import { useCountdown, useRequest } from '@regby/react';
import { formatCode, REGBY_ERROR_TEXT_EN } from '@regby/sdk/client';
import { Button, Text, View } from 'react-native';

export function Pair() {
  const { request, snapshot, error } = useRequest();
  const secondsLeft = useCountdown(snapshot?.expiresAt ?? null);
  return (
    <View>
      <Button title="Get a code" onPress={() => void request()} />
      {snapshot?.phase === 'live' && <Text>{formatCode(snapshot.code)} ({secondsLeft} s)</Text>}
      {snapshot?.phase === 'redeemed' && <Text>Paired with {snapshot.customer}</Text>}
      {error !== null && <Text>{REGBY_ERROR_TEXT_EN[error.reason]}</Text>}
    </View>
  );
}
```

## Reference

| hook | returns | |
| --- | --- | --- |
| `useRequest()` | `{ request, snapshot, session, status, error, reset }` | merchant: `request(text?)` resolves with the `CodeSession`, or null on failure; `snapshot` is its live [`CodeSnapshot`](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/sdk#codesnapshot) |
| `useCodeSession(session)` | `CodeSnapshot \| null` | the snapshot of a session you hold yourself, re-rendering on every change |
| `useCountdown(expiresAt)` | `number \| null` | whole seconds left, down to 0, re-rendering once a second; null when `expiresAt` is null |
| `useRedeem()` | `{ redeem, redeemed, status, error, reset }` | customer: `redeem(input)`, the code as typed or as a number, resolves with the [`Redeemed`](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/sdk#redeemed), or null on failure |
| `useSendFollowUp()` | `{ send, status, error, reset }` | customer: `send(redeemed, text)` resolves true once a relay took it |
| `useFollowUps(listener, { since, onError })` | `void` | merchant: calls `listener` with each [`FollowUp`](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/sdk#followup) while mounted |
| `useBrokerKey(sources, { quorum, timeoutMs, fetch, pool })` | `BrokerKey` | the broker's key by quorum: `resolving`, then `resolved` (`pubkey`, `by`, `against`, `unanswered`), `mismatch` or `failed` |
| `useBrokerKeyReports(reporter, verdict)` | `void` | tells `reporter` when the verdict blocks or warns; `reporter` may be null while signed out |
| `useRegbyClient()` | `RegbyClient \| null` | the provider's client, null while signed out; throws outside a `RegbyProvider` |

The action hooks share these fields:

| field | type | |
| --- | --- | --- |
| `status` | `'idle' \| 'pending' \| 'success' \| 'error'` | where the last call stands |
| `error` | `RegbyError \| null` | set when `status` is `error`; `reason` says why ([errors](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/sdk#errors)) |
| `reset()` | `void` | aborts the call in flight, stops what it started, and goes back to `idle` |

## Behaviour

- One call at a time per hook: a new call aborts the last.
- Signed out (a `null` client), every action fails with the reason `closed`.
- Actions never throw: they resolve with the result, or `null` (`false` for
  `send`), and failures sit in `error` as a `RegbyError` (word them with
  `REGBY_ERROR_TEXT_EN` or your own text).
- React 18 and 19; StrictMode safe.

## Versioning

Semantic versioning, released alongside `@regby/sdk`. What changed in each
release: [CHANGELOG](https://github.com/ZenTenApp/regby-sdk/blob/main/packages/react/CHANGELOG.md).

## Security

Report a vulnerability privately, not in a public issue: see
[SECURITY.md](https://github.com/ZenTenApp/regby-sdk/blob/main/SECURITY.md).

## License

The code is released under the [MIT License](LICENSE).
The ReGBY™ name and logo are trademarks of ZenTenApp and are not covered by the MIT License.
See [TRADEMARKS.md](https://github.com/ZenTenApp/regby-sdk/blob/main/TRADEMARKS.md).
