# @regby/sdk

The ReGBY protocol for TypeScript: pair two people with a one-time 8-digit
code. One side (the merchant) shows the code, the other (the customer) types
it, and from then on each knows the other's Nostr key. A short text can travel
with the code and arrive the moment it is redeemed. Everything goes over
encrypted Nostr DMs: NIP-17 gift wraps by default, NIP-04 when the app asks
for it ([Envelopes](#envelopes)). Runs in browsers, React Native and Node. React hooks are in [`@regby/react`](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/react).

```sh
npm install @regby/sdk nostr-tools
```

## Quick start

```ts
import { resolveBrokerKey } from '@regby/sdk/broker-key';
import { createRegbyClient, formatCode, localSigner } from '@regby/sdk/client';
import { REGBY_BROKER_SOURCES, REGBY_REFERENCE_RELAYS } from '@regby/sdk/relays';

// Two of the broker's three published sources must name the same key.
const broker = await resolveBrokerKey(REGBY_BROKER_SOURCES);
if (broker.status !== 'resolved') throw new Error(`no broker key: ${broker.status}`);

const regby = createRegbyClient({
  signer: localSigner(secretKey), // or await nip07Signer(), or your own RegbySigner
  broker: { pubkey: broker.pubkey },
  relays: REGBY_REFERENCE_RELAYS,
  clientName: 'my-app', // the DM relays refuse writes without a client tag
  envelope: 'nip17', // the default, hides who talks to the broker; 'nip04' for a signer without NIP-44, see Envelopes
});

// Merchant: get a code and show it.
const session = await regby.request();
showCode(formatCode(session.getSnapshot().code)); // "42 89 13 37"
session.subscribe(() => {
  const { phase, customer } = session.getSnapshot(); // live | expired | redeemed | conflict
  if (phase === 'redeemed') paired(customer); // the customer's pubkey
});
regby.listenFollowUps(({ message }) => console.log(message.content)); // "hello"

// Customer: type the code, as a number or as shown ('42 89 13 37').
const redeemed = await regby.redeem(42891337);
paired(redeemed.from); // the merchant's pubkey
await regby.sendFollowUp(redeemed, 'hello');

// On sign-out.
regby.close();
```

### With a text

The merchant can send a short text along: a link, a note, up to about 1025
characters ([Text size](#text-size)). The customer gets it on redeem, and the
pairing happens all the same.

```ts
const session = await regby.request('Any text you want to share');
const { content, from } = await regby.redeem(code); // content: 'Any text you want to share'
```

## Platforms

The same client runs everywhere; only the setup differs. Floors are in
[Runtime floors](#runtime-floors).

### Browser

Any bundler (Vite, webpack, Next). A NIP-07 extension such as Alby or nos2x
holds the key:

```ts
import { createRegbyClient, displayableContent, formatCode, isRegbyError, REGBY_ERROR_TEXT_EN } from '@regby/sdk/client';
import { REGBY_REFERENCE_RELAYS } from '@regby/sdk/relays';
import { nip07Signer } from '@regby/sdk/signers/nip07';

const regby = createRegbyClient({
  signer: await nip07Signer(), // reads window.nostr
  broker: { pubkey: BROKER_PUBKEY }, // from resolveBrokerKey, see The broker's key
  relays: REGBY_REFERENCE_RELAYS,
  clientName: 'my-app',
  envelope: 'nip17', // the default; an extension without NIP-44 needs 'nip04', see Envelopes
});

// Merchant: show the code until a customer uses it or it expires. An empty
// text input only pairs.
const session = await regby.request(textInput.value);
const render = (): void => {
  const { code, phase, customer } = session.getSnapshot();
  codeEl.textContent = phase === 'live' ? formatCode(code) : phase;
  if (customer !== null) peerEl.textContent = customer;
};
session.subscribe(render);
render();

// Customer: who is behind a typed code, and the text if there is one.
try {
  const { from, content } = await regby.redeem(codeInput.value);
  peerEl.textContent = from;
  textEl.textContent = displayableContent(content).text;
} catch (err) {
  textEl.textContent = isRegbyError(err) ? REGBY_ERROR_TEXT_EN[err.reason] : 'Something went wrong';
}
```

### React

[`@regby/react`](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/react) wraps the client in hooks, for React DOM and React
Native alike:

```tsx
import { useRequest } from '@regby/react';
import { formatCode } from '@regby/sdk/client';

function Pair() {
  const { request, snapshot } = useRequest();
  return (
    <>
      <button onClick={() => void request()}>Get a code</button>
      {snapshot?.phase === 'live' && <output>{formatCode(snapshot.code)}</output>}
      {snapshot?.phase === 'redeemed' && <output>Paired with {snapshot.customer}</output>}
    </>
  );
}
```

### React Native

Metro needs no config from React Native 0.79 (Expo SDK 53). Install a
`crypto.getRandomValues` polyfill (`npx expo install react-native-get-random-values`,
or `npm install` it on bare React Native) and load it in the entry file,
before anything else:

```ts
// index.ts
import 'react-native-get-random-values';
import { registerRootComponent } from 'expo';

import App from './App';

registerRootComponent(App);
```

Hermes has `TextEncoder` but no `TextDecoder`, and nostr-tools builds one as
it loads, so without one the first import of `@regby/sdk` throws a
`ReferenceError`. Expo SDK 52 and later provide it; on bare React Native load
a UTF-8 `TextDecoder` polyfill right after the line above, before anything
that imports the SDK. A missing `getRandomValues` makes `createRegbyClient`
throw `RegbyError('environment')` with a hint. Keep the key in the platform keystore (Keychain, `expo-secure-store`)
and hand `localSigner(key)` to the client. From there the
[`@regby/react` hooks](https://github.com/ZenTenApp/regby-sdk/tree/main/packages/react#react-native) work as on the web.

### Vue, Svelte and others

A `CodeSession` is a `subscribe` / `getSnapshot` store, so any framework binds
it in a few lines. Vue:

```ts
import type { CodeSession } from '@regby/sdk/client';
import { onScopeDispose, shallowRef } from 'vue';

export function useCodeSnapshot(session: CodeSession) {
  const snapshot = shallowRef(session.getSnapshot());
  onScopeDispose(
    session.subscribe(() => {
      snapshot.value = session.getSnapshot();
    }),
  );
  return snapshot;
}
```

Svelte:

```ts
import type { CodeSession } from '@regby/sdk/client';
import { readable } from 'svelte/store';

export const codeSnapshot = (session: CodeSession) =>
  readable(session.getSnapshot(), (set) => session.subscribe(() => set(session.getSnapshot())));
```

Neither stops the session: call `session.stop()` when the screen that requested
it goes away.

### Node

Node 22.12 and later has a global `WebSocket`, so there is nothing more to
install. A server that pairs with customers and reads what they write:

```ts
import { createRegbyClient, formatCode, localSigner } from '@regby/sdk/client';
import { createMatchStore } from '@regby/sdk/match';
import { REGBY_REFERENCE_RELAYS } from '@regby/sdk/relays';
import { hexToBytes } from 'nostr-tools/utils';

const key = process.env.MERCHANT_SECRET_KEY; // 64 hex characters
if (key === undefined) throw new Error('MERCHANT_SECRET_KEY is not set');

const regby = createRegbyClient({
  signer: localSigner(hexToBytes(key)),
  broker: { pubkey: BROKER_PUBKEY }, // from resolveBrokerKey, see The broker's key
  relays: REGBY_REFERENCE_RELAYS,
  clientName: 'my-app',
  envelope: 'nip17', // the default; a local key always has NIP-44
  matches: createMatchStore(), // tells the customer who redeemed from a stranger
});

// What a customer writes once paired, such as "hello".
regby.listenFollowUps(({ code, message, match }) => {
  if (match !== null) console.log(`${code}: ${message.content}`);
});

const session = await regby.request();
console.log(formatCode(session.getSnapshot().code));

process.once('SIGTERM', () => regby.close());
```

### Brokers

The root entry is the protocol alone, with no sockets. Reading a gift-wrapped
request the way the broker does:

```ts
import { openWrapWithKey, parseCodeRequest, parseRedeem, readRequestIntent } from '@regby/sdk';

const message = openWrapWithKey(wrap, brokerKey, { recipient: brokerPubkey, sender: null });
if (message !== null) {
  const intent = readRequestIntent(message.tags);
  const parsed =
    intent === 'request_regby_code'
      ? parseCodeRequest(message.content)
      : intent === 'request_regby_content'
        ? parseRedeem(message.tags)
        : null;
  if (parsed?.ok === true) handle(message, parsed.message); // otherwise drop it without a reply
}
```

Besides parsing, the root entry exports the protocol's building blocks under
the [spec](https://github.com/ZenTenApp/regby-middleware/blob/main/docs/spec.md)'s
names: event kinds (`NIP04_KIND`, `GIFT_WRAP_KIND`, `SEAL_KIND`, `CHAT_KIND`,
`AUTH_KIND`), tags (`CODE_TAG`, `INTENT_TAG`, `NONCE_TAG`, `FROM_TAG`,
`TO_TAG`), intents, the code's rules (`CODE_LENGTH`, `CODE_TTL_SECONDS`,
`CODE_REUSE_SECONDS`), size and expiry limits, and the helpers that read,
build, encrypt and wrap events. Each has a doc comment, and the spec says what
it means on the wire. An app that only requests and redeems codes needs none
of them.

## Entry points

| import | what | notes |
| --- | --- | --- |
| `@regby/sdk` | protocol: intents, tags, code rules, expiry, size limits, both envelopes, broker-side parsing | pure, no sockets; for brokers and bots too ([Brokers](#brokers)) |
| `@regby/sdk/client` | `createRegbyClient`, errors, [helpers](#helpers), `localSigner` | the relay round trip |
| `@regby/sdk/signers` | `localSigner`, `generateLocalSigner` | key held as an owned copy, zeroed on release |
| `@regby/sdk/signers/nip07` | `nip07Signer(window.nostr)` | re-verifies every signature the extension returns |
| `@regby/sdk/match` | `createMatchStore`, `keyValueMatchStorage`, `memoryMatchStorage` | remembers who redeemed which code |
| `@regby/sdk/broker-key` | `resolveBrokerKey`, `lookupBrokerKey`, `checkBrokerSources` | the broker's key from its published sources, by quorum |
| `@regby/sdk/guardian` | `createGuardianReporter` | tells the broker's operator what went wrong; off unless the app creates one |
| `@regby/sdk/relays` | `REGBY_REFERENCE_RELAYS`, `REGBY_BROKER_SOURCES`, `REGBY_GUARDIAN`, and the staging broker's `REGBY_STAGING_…` | its own entry so relay hosts ship only in apps that import it |
| `@regby/sdk/testing` | `createMemoryNetwork`, `createFakeBroker`, `MEMORY_RELAY_OPTIONS` | the whole exchange in memory, for app tests |

## The broker's key

The client trusts whatever key `broker.pubkey` names: the broker reads every
text and decides who gets it. So the key is not pinned in the app, nor taken
from one place. It is published in several places run by different parties,
and `@regby/sdk/broker-key` uses it only once enough of them agree:

| source | kind | where the key is |
| --- | --- | --- |
| `regby@regby.org` | NIP-05 | `https://regby.org/.well-known/nostr.json?name=regby` |
| `regby@nostr.box` | NIP-05 | `https://nostr.box/.well-known/nostr.json?name=regby` |
| regby Guardian, `npub1jttz…pvu3x` | profile | the one key in the `about` of its newest kind 0, as an npub or 64 lowercase hex, read from purplepag.es, relay.primal.net and relay.snort.social |

`REGBY_BROKER_SOURCES` lists these; `REGBY_STAGING_BROKER_SOURCES` lists the
staging broker's (`regby-staging@…` and its own profile). Any two that agree
decide the key, so one compromised domain or profile can neither swap it nor,
alone, block it.

```ts
import { lookupBrokerKey, resolveBrokerKey } from '@regby/sdk/broker-key';
import { REGBY_BROKER_SOURCES } from '@regby/sdk/relays';

// Settles at the first final verdict.
const verdict = await resolveBrokerKey(REGBY_BROKER_SOURCES, { signal });

// Or watch it: a store, as CodeSession is. useBrokerKey in @regby/react wraps it.
const lookup = lookupBrokerKey(REGBY_BROKER_SOURCES);
lookup.subscribe(() => render(lookup.getSnapshot()));
```

| verdict | meaning | what the app does |
| --- | --- | --- |
| `resolving` | sources still out could decide it | wait; offer nothing that needs the broker |
| `resolved` | `pubkey` has the quorum and no source still out could give another key one | use `pubkey`; `by` names the sources that agreed |
| `resolved`, `against` not empty | those sources named another key, outvoted | use `pubkey`, and warn: a source is stale or compromised |
| `resolved`, `unanswered` not empty | those sources failed: down, past their deadline, or unreadable | use `pubkey`, and warn: one more failure could stop the app |
| `mismatch` | sources named different keys and no one key is final | block: never pick one |
| `failed` | too few sources answered; with a quorum of 3 or more, a late source may still turn it `mismatch` | stop, and let the user retry |

Every verdict but `resolving` also has `answers`: what each source said so
far, in the order given (`named` with its hex `pubkey`, `failed` or
`pending`). It is there to show and report what went wrong; the key to use is
only ever a `resolved` verdict's `pubkey`.

Rules the lookup keeps, and an app should too:

- Ask once per session (a page load, an app start) and hold the key in memory
  only. Never pin, cache or fall back to an earlier key: a cached key would
  outlive the sources that named it.
- Each source counts as failed past `timeoutMs` (8 s), whatever its `fetch`
  or pool does with the signal. A profile's relays get half of it once
  connected, and the lookup's own pool caps connecting below that, so one
  relay that never finishes cannot hold back the others' answer.
- A NIP-05 answer must be 64 lowercase hex, from the domain itself
  (`redirect: 'error'`; React Native's `fetch` may follow redirects anyway).
- A NIP-05 answer is never read from the HTTP cache (`cache: 'no-store'`):
  a domain that changes its key counts on the next lookup, whatever
  `max-age` it serves. A custom `fetch` should do the same. React Native's
  `fetch` does it by adding `_=<timestamp>` to the URL, which NIP-05
  servers ignore.
- A profile counts only through its newest kind 0, verified here, never an
  older one, and only when its `about` names exactly one key: an npub, or 64
  lowercase hex.

| option | default | |
| --- | --- | --- |
| `quorum` | `2` (`DEFAULT_BROKER_QUORUM`) | how many sources must name the same key; there must be at least this many sources |
| `timeoutMs` | `8000` (`DEFAULT_BROKER_SOURCE_TIMEOUT_MS`) | one source's time limit |
| `signal` | none | stop asking; `resolveBrokerKey` then rejects with `aborted` |
| `fetch` | the platform's | for NIP-05 sources |
| `pool` | a pool of its own per read | anything with nostr-tools' `querySync`, for profile sources; it keeps its own connect timeout |

An app with its own sources lists them the same way:
`{ kind: 'nip05', label, address }` or `{ kind: 'profile', label, npub, relays }`.
Each must be run by a different party: two names on one domain are one web
server, so `lookupBrokerKey` refuses them with a `TypeError`, as it does a
shared label or a malformed source. `checkBrokerSources(sources, quorum)` runs
the same check alone, for a build step.
In tests, pass `fetch` and `pool` fakes, or skip the lookup and give the fake
broker's key straight to the client.

## The client

### `createRegbyClient(options)`

Create one per signed-in identity and `close()` it on sign-out.

| option | type | default | |
| --- | --- | --- | --- |
| `signer` | `RegbySigner` | required | see [Signers](#signers) |
| `broker.pubkey` | `string` | required | the broker's key, as an npub or 64 lowercase hex; [`resolveBrokerKey`](#the-brokers-key) finds the public broker's |
| `broker.clockSkewSeconds` | `number` | `30` | the broker's `REGBY_CLOCK_SKEW_SECONDS`; sets the countdown |
| `broker.clientName` | `string` | `'regby-middleware'` | the broker's `client` tag, counted in every reply's size |
| `relays` | `string[]` | required | URLs of the DM relays the broker reads, each taking the envelope in use; `REGBY_REFERENCE_RELAYS` is the reference set (its dm1 refuses gift wraps until its config is fixed) |
| `clientName` | `string` | required | this app's `client` tag; the DM relays refuse writes without one |
| `envelope` | `'nip04' \| 'nip17'` | `'nip17'` | how requests travel: NIP-17 gift wraps that hide who talks to the broker, or kind 4 DMs; see [Envelopes](#envelopes) |
| `pool` | `RegbyPool` | a pool of its own, with ping | the app's nostr-tools `SimplePool`, to share sockets. `close()` leaves it open; the client only drops a relay's socket whose AUTH never settled, which nostr-tools leaves wedged for every caller. Create it with `enablePing: true` so a dead socket is noticed |
| `contentPolicy` | `ContentPolicy` | none | `{ check(text) }`, throw to refuse; runs before a request and after a redeem |
| `matches` | `MatchStore` | none | remembers who redeemed which code, so follow-ups can be recognised |
| `reporter` | `IncidentReporter` | none | told of every call ReGBY failed and every warning about a code; see [Reports to Guardian](#reports-to-guardian) |
| `maxEventBytes` | `number` | `4096` | the relays' cap on an event's JSON |
| `eventExpirySeconds` | `number` | 72 h less a minute | the NIP-40 `expiration` on each request |
| `strictCodeTag` | `boolean` | `true` | refuse broker answers that do not name the code in `regby_code`, as the spec requires |
| `timeouts` | `Partial<RegbyTimeouts>` | below | |
| `logger` | `RegbyLogger` | silent | `{ debug, warn }`; never given content, codes or keys |
| `clock` | `() => number` | `Date.now` | epoch ms; for tests |

| timeout | default | |
| --- | --- | --- |
| `requestMs` | 20 s | wait for the broker's answer |
| `connectMs` | 6 s | connect to a relay |
| `authMs` | 15 s | one AUTH round, which may wait on an extension prompt |
| `challengeWaitMs` | 1 s | wait for a relay's AUTH challenge before treating it as open |
| `publishMs` | 10 s | one relay's answer to a publish |
| `noticeGraceMs` | 30 s | keep listening for notices this long past the code's expiry |
| `resubscribeMs` | 1 s | first wait before a relay subscription that ended unasked is opened again; doubles on each failure, up to 30 s |

### `RegbyClient`

Every method that sends takes `{ signal }` for cancellation.

| member | returns | |
| --- | --- | --- |
| `pubkey` | `string` | this identity, hex |
| `request(text?)` | `Promise<CodeSession>` | merchant: sends event 1, resolves once the broker answers with a code; with `text`, the customer gets it on redeem |
| `redeem(input)` | `Promise<Redeemed>` | customer: takes the code as typed (spaces and line breaks go, hidden characters are refused) or as a number (padded to eight digits, so 1234567 is 01234567), sends event 3, resolves with the text. Pass typed input as the string: as a number, a digit left out reads as a leading zero |
| `sendFollowUp(redeemed, text)` | `Promise<void>` | customer: a direct message to that redeem's merchant (event 6); NIP-17 only, so the signer needs NIP-44 |
| `listenFollowUps(listener, { since, onError })` | `() => void` | merchant: calls `listener` with each `FollowUp`; `since`, in unix seconds, defaults to 15 minutes ago, so a device clock running fast still hears what arrives; returns the unsubscribe |
| `close()` | `void` | closes subscriptions, stops every session, rejects calls still waiting with `closed`, releases the signer and closes the client's own pool |

Subscriptions outlive a dropped socket. When a relay's socket drops (sleep, a
network change, a relay restart) or the relay closes the subscription, the
client logs in to it again and resubscribes after `resubscribeMs`, and reads
back what arrived meanwhile; each event still reaches the app once. An inbox
opened while every relay is down reports `no-relay` to `onError`, then opens
once a relay is back. An aborted call stops at once, even mid-prompt, and
publishes nothing after.

### `CodeSession`

What `request()` resolves with: a `subscribe` / `getSnapshot` store that plugs
into `useSyncExternalStore` as is.

| member | returns | |
| --- | --- | --- |
| `getSnapshot()` | `CodeSnapshot` | the current state; the same object until something changes |
| `subscribe(listener)` | `() => void` | calls `listener` on every change; returns the unsubscribe |
| `stop()` | `void` | stops listening and its timers; the last snapshot stays readable. Call it when the screen goes away |
| `requestId` | `string` | event 1's id, which the broker's notices name |

### `CodeSnapshot`

What `getSnapshot()` returns:

| field | type | |
| --- | --- | --- |
| `phase` | `CodePhase` | `live`, `expired`, `redeemed` or `conflict`; see below |
| `code` | `string` | the eight digits, unformatted; `formatCode` spaces them for display |
| `expiresAt` | `number` | local epoch ms when the broker stops honouring the code, mapped from the broker's clock |
| `customer` | `string \| null` | the customer the code paired with (event 5), hex; null until then, kept through a conflict |
| `textCheck` | `'same' \| 'different' \| 'unreadable' \| null` | set with `customer`: whether the text the broker reports delivering is the one sent |
| `conflicts` | `number` | conflict notices so far: customers refused after the first, unnamed |

How `phase` moves:

- `live` turns `expired` at the broker's deadline.
- `live` turns `redeemed` when a customer redeemed it. An `expired` code can
  still turn `redeemed` for `noticeGraceMs`: the redeem landed in its last
  second.
- Any phase turns `conflict` when a second customer typed the code, and stays
  there. A conflict outranks a redemption: either customer could be the one
  the merchant is dealing with, so the exchange is void.

### `Redeemed`

What `redeem()` resolves with. Only `redeem()` makes one, so a follow-up can
only go to that redeem's merchant.

| field | type | |
| --- | --- | --- |
| `code` | `string` | the eight digits, normalised from the input |
| `from` | `string` | the merchant's pubkey, hex: who signed event 1 |
| `content` | `string` | the merchant's text, empty when the code only pairs; past your `contentPolicy`. Show it through `displayableContent()`, which strips bidi overrides and zero-width characters |

### `FollowUp`

What `listenFollowUps()` calls its listener with.

| field | type | |
| --- | --- | --- |
| `message` | `ChatMessage` | the NIP-17 message: `pubkey` is the sender, `content` their text, plus `id`, `created_at` and `tags` |
| `code` | `string` | the code its `regby_code` tag names |
| `match` | `MatchRecord \| null` | with a `MatchStore`: `{ code, customer, content, matchedAt }` when the sender redeemed that code. Null for a stranger who copied it, and always null without a store |

### Errors

A call that fails rejects with a `RegbyError` that has a `reason`. Wiring
mistakes throw a `TypeError` at once instead, and are never reported: bad
`createRegbyClient` options, a `Redeemed` that `redeem()` did not return, bad
broker key sources. An error the app's own listener throws is raised on its
own task, as a DOM event listener's is, and the other listeners still run.

| reason | when |
| --- | --- |
| `regby_code_not_found`, `regby_code_expired`, `regby_code_already_redeemed`, `regby_code_locked` | the broker refused a redeem |
| `regby_code_busy` | the broker could not issue a code |
| `invalid-code`, `too-long`, `binary` | refused before sending |
| `content-policy` | your `contentPolicy` refused the text, before a request or after a redeem |
| `no-relay`, `not-published`, `timeout`, `aborted` | transport |
| `malformed`, `signer`, `environment`, `closed` | protocol break, signer, missing globals, closed client |

`REGBY_ERROR_TEXT_EN` has default English wording; apps word them as they like.

`no-relay` and `not-published` say which relays failed and why in
`err.relayFailures`, one `{ relay, stage, message }` per relay. `stage` is
`connect` (unreachable), `auth` (NIP-42 AUTH never settled) or `publish` (the
relay refused the event); `message` is the relay's own words, for logs:

```ts
if (isRegbyError(err) && err.reason === 'not-published') {
  for (const { relay, stage, message } of err.relayFailures) console.warn(relay, stage, message);
  // e.g. wss://dm1.zentext.me publish blocked: ...
}
```

### Text size

The largest reply (event 5 in a gift wrap) must fit the relays' 4096 bytes,
which leaves about 1025 ASCII characters for the text. `checkRequestable(text)`
and `fitsRelays(text)` tell before sending; `request()` refuses with `too-long`.

### Helpers

`@regby/sdk/client` also exports what an app needs around the calls:

| helper | |
| --- | --- |
| `normalizeCode(input)` | the eight digits `redeem()` would send for `input`, or `null`: spaces and line breaks go, hidden characters and any other separator are refused, a number is padded. Lets a form check a typed code before the call |
| `isCode(value)` | whether a string is exactly eight digits, the form a code travels in |
| `formatCode(code)` | the code as merchant screens show it, four pairs: `12 34 56 78` |
| `displayableContent(text)` | `{ text, hadHidden }`: the text with bidi overrides and zero-width characters removed, and whether there were any |
| `isBlankContent(text)` | whether a text has nothing to show, whitespace only included; a redeem's empty `content` means the code only paired |
| `isRegbyError(err)` | whether a caught value is a `RegbyError` |
| `toRegbyError(err)` | a caught value as a `RegbyError`: one is returned as is, anything else becomes `malformed` with the original as `cause` |
| `followUpTags(redeemed)` | event 6's tags (`p` the merchant, `regby_code` the code), for an app that sends the follow-up through its own NIP-17 stack instead of `sendFollowUp`. Takes only a `Redeemed` that `redeem()` returned, else a `TypeError` |

## Match records

`createMatchStore()` remembers who redeemed which code, so a follow-up from
that customer can be told from a stranger's. It keeps records in memory by
default, so after a restart every sender reads as a stranger (`match: null`).
To keep them, give it storage:

```ts
import { createMatchStore, keyValueMatchStorage } from '@regby/sdk/match';

// localStorage, React Native AsyncStorage, or MMKV behind getItem/setItem
const matches = createMatchStore({ storage: keyValueMatchStorage(localStorage) });
```

Records go after `maxAgeSeconds` (7 days) and past `maxCount` (500, newest
kept); `list()` gives the live ones, newest first. Each holds the merchant's
text as plain JSON, so keep it where the app keeps its other private data.

`memoryMatchStorage(records?)` is the in-memory default, for tests that start
from known records. Storage of your own is `{ load(), save(records) }`, both
returning promises; `isMatchRecord(value)` checks what it loads.

## Signers

A `RegbySigner` is `{ pubkey, signEvent, nip04, nip44 }` where either cipher
may be null. `localSigner(key)` copies the key, so the caller can wipe its
buffer at once; the client retains it until `close()`, so a relay's late AUTH
challenge still gets a signature after the app disposed its own handle. Call
the local signer's `dispose()` at sign-out: the key is zeroed once the client
has closed too, and stays in memory until then. `nip07Signer()` rejects with
`signer` while the extension has not injected `window.nostr` yet, so call it
from a user action rather than at page load.

## Envelopes

One option, `envelope`, decides how requests travel:

| `envelope` | events | signer needs | relays see |
| --- | --- | --- | --- |
| `'nip17'` (default) | NIP-17 gift wraps from a one-time key | NIP-44 | only the recipient of each wrap |
| `'nip04'` | kind 4 DMs | NIP-04 | who talks to the broker, and the tags, codes included |

NIP-17 is the default because relays then never learn who uses ReGBY. Set
`envelope: 'nip04'` for a signer without NIP-44, such as an older extension.
The client never switches on its own: a signer that lacks the cipher fails
the call with `signer`. To fall back to NIP-04 only when the signer lacks
NIP-44, choose it yourself:

```ts
const signer = await nip07Signer();
const regby = createRegbyClient({
  signer,
  broker: { pubkey: BROKER_PUBKEY }, // from resolveBrokerKey, see The broker's key
  relays: REGBY_REFERENCE_RELAYS,
  clientName: 'my-app',
  envelope: signer.nip44 === null ? 'nip04' : 'nip17',
});
```

Each side picks its own: the broker answers in the envelope it was asked in,
so a NIP-04 customer and a NIP-17 merchant still meet. Follow-ups (event 6)
are NIP-17 either way, so sending or reading one needs NIP-44.

On the reference relays a NIP-17 request reaches dm2 and dm3 only: dm1
refuses gift wraps until its config is fixed, and with a NIP-07 signer its
AUTH still costs a prompt.

## Reports to Guardian

An app can tell the broker's operator what went wrong in front of a user. Each
report is a NIP-17 message to the operator's "Guardian" profile, which no
relay can read, from a throwaway key the reporter makes for itself: the user
signs nothing and no report names them. Nothing is sent unless the app
creates a reporter. An app that does should tell its users.

```ts
import { createGuardianReporter } from '@regby/sdk/guardian';
import { REGBY_GUARDIAN, REGBY_REFERENCE_RELAYS } from '@regby/sdk/relays';

// One per page load or app start: it needs no signed-in user.
const reporter = createGuardianReporter({
  guardian: REGBY_GUARDIAN,
  relays: REGBY_REFERENCE_RELAYS, // gift wraps: dm2 and dm3 take them, dm1 not until its config is fixed
  clientName: 'my-app',
  appVersion: '1.4.0',
});

// The client reports its own errors, conflicts and text mismatches.
const regby = createRegbyClient({ signer, reporter, ...rest });

// The broker's key is looked up before there is a client, so report it by
// hand. useBrokerKeyReports in @regby/react does this.
lookup.subscribe(() => reporter.report({ kind: 'broker-key', verdict: lookup.getSnapshot() }));

// When the app is done with it.
reporter.close();
```

Against the staging broker, report to `REGBY_STAGING_GUARDIAN` instead.

| | |
| --- | --- |
| reported | `regby_code_busy`, `no-relay`, `not-published`, `timeout`, `malformed`, `signer`; a conflict; a delivered text that differs or does not decrypt; a broker key that is unverified, or has a source that is outvoted or silent |
| not reported | the user's own input or choice (`invalid-code`, `too-long`, `binary`, `content-policy`, `aborted`, `closed`), and refused codes, which the broker records itself; a call cut off by `close()`; an error of the app's own, such as a listener that throws; `environment`, since such a runtime cannot seal a report |
| in a report | what happened; for an error, during which call and each relay's failure in its own words, shortened and with keys and codes removed, except a `timeout`, which reads `Middleware did not answer in time, might be unreachable` for any call; for a warning about a code, its request's id; for the broker's key, one line saying whether the user can still use ReGBY (`ReGBY is 2of3`, how many of the sources named the key, or `ReGBY is out of order`), sent as the NIP-17 `subject` too, which Guardian's client shows as the conversation's title; then each source in order with the key it named as npub and hex; then the app, `SDK Version` and the time |
| never in one | the shared text, the code, any secret key, the user's pubkey, the other person's pubkey |

A broker key warning reads:

```
ReGBY is 2of3

regby@regby.org
npub13l7xvlk0yudnamlnv2sszcqtzqueuntqdyr5xlkux3fazltg0z8svzzdsc
8ffc667ecf271b3eeff362a101600b10399e4d606907437edc3453d17d68788f

regby@nostr.box
<the other key, as npub>
<and as hex>

regby Guardian
npub13l7xvlk0yudnamlnv2sszcqtzqueuntqdyr5xlkux3fazltg0z8svzzdsc
8ffc667ecf271b3eeff362a101600b10399e4d606907437edc3453d17d68788f

App: my-app 1.4.0
SDK Version: <the @regby/sdk version>
Time: 2026-12-22T09:30:00.000Z
```

- `report()` returns at once and never throws, so a report cannot delay or
  change what the user sees.
- The reporter has its own sockets and outlives the client: closing the
  client does not lose a report on its way.
- A reporter's reports all come from one throwaway key, made at its first
  report and wiped on `close()`, so Guardian reads one page load's reports as
  one conversation. Relay logins use a fresh throwaway key each round.
- The same report goes out once, and at most 20 per reporter. When no relay
  takes one it is tried once more after `retryMs` (60 s), then dropped.
- Relays are asked to keep a report for 10 days, less a minute for clock
  skew (`expirySeconds`, `DEFAULT_REPORT_EXPIRY_SECONDS`). A relay that caps
  `expiration` lower refuses it.

## Testing your app

```ts
import { createRegbyClient, generateLocalSigner } from '@regby/sdk/client';
import { createFakeBroker, createMemoryNetwork } from '@regby/sdk/testing';

const network = createMemoryNetwork();
const broker = createFakeBroker({ network });
await broker.start();
const regby = createRegbyClient({
  signer: generateLocalSigner(),
  broker: { pubkey: broker.pubkey },
  relays: network.relays,
  clientName: 'my-app-test',
  envelope: 'nip17', // test with the envelope the app uses
  pool: network.pool(),
});
```

The memory relays behave like the reference DM relays where it matters: AUTH
before reads, DMs only to their parties, a size cap and the `client` tag. They
also refuse an `expiration` past the spec's 72 hours, to catch an app that
breaks it. By default there are two, `MEMORY_RELAY_OPTIONS`, and both take
gift wraps; spread it into `relays` to add one. The fake broker follows the spec's
state machine: retries, conflicts and their notices, expired, locked, busy.
To test failure paths:

```ts
const network = createMemoryNetwork({
  relays: [
    { url: 'wss://dm1.test', acceptsGiftWraps: false }, // refuses gift wraps, as dm1 does
    { url: 'wss://dm2.test', maxExpirySeconds: 10 * 24 * 60 * 60 }, // takes reports to Guardian
  ],
});
const pool = network.pool(); // hand it to the client as `pool`

broker.setBusy(true); // every request answered busy
network.relay('wss://dm2.test').setDown(true); // connections refused
network.relay('wss://dm2.test').wedgeAuthFor(signer.pubkey); // AUTH from that key never settles
pool.disconnect(); // this pool's sockets drop, as on sleep or a network change

const reporter = createGuardianReporter({
  guardian: guardianPubkey,
  relays: ['wss://dm2.test'],
  clientName: 'my-app-test',
  createPool: () => network.pool(), // reports go over the memory relays too
});
```

## Runtime floors

| runtime | floor |
| --- | --- |
| Node | 22.12 |
| browsers | Chrome/Edge 85, Firefox 79, Safari 14.1 (iOS 14.5) |
| React Native | 0.79 (Expo SDK 53) |
| TypeScript | 5.0, `moduleResolution` `bundler` or `node16` |
| nostr-tools | 2.23.0 |

ESM only. On Node, `require()` of ESM works from 22.12.

## Versioning

Semantic versioning. A wire change bumps `PROTOCOL_REVISION`, the spec
revision this release speaks, and the minor version; a breaking API change or
a raised runtime floor is a major. Node 22 reaches end of life on 2027-04-30,
and the first major after that moves the Node floor to 24. What changed in
each release: [CHANGELOG](https://github.com/ZenTenApp/regby-sdk/blob/main/packages/sdk/CHANGELOG.md).

## Security

Report a vulnerability privately, not in a public issue: see
[SECURITY.md](https://github.com/ZenTenApp/regby-sdk/blob/main/SECURITY.md).

## License

The code is released under the [MIT License](LICENSE).
The ReGBY™ name and logo are trademarks of ZenTenApp and are not covered by the MIT License.
See [TRADEMARKS.md](https://github.com/ZenTenApp/regby-sdk/blob/main/TRADEMARKS.md).
