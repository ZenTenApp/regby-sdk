# @regby/sdk: plan

A TypeScript library that implements the client side of the ReGBY protocol
(`../regby-middleware/docs/spec.md`) once, for every runtime: browsers, React,
React Native (Hermes), other frameworks, and Node. Built from the code that
already works in `regby-web` and `regby-middleware`, and the lessons the
apps with their own copy of the protocol learned in production.

## Status (2026-12-23)

Phases 1 to 5 are implemented and the repo is on GitHub; nothing is
published to npm yet. `pnpm check` passes: build, typecheck, lint, tests,
publint, attw, browser floor.

| phase | done | open |
| --- | --- | --- |
| 0. Setup | `ZenTenApp/regby-sdk` repo | npm `@regby` org |
| 1. Scaffold | pnpm workspace, strict TS, tsup, vitest projects, ESLint (`strictTypeChecked`, platform globals banned in shipped code), changesets config, publint, attw, `.github/workflows/checks.yml` (Node 24; the SDK's tests and the example on Node 22.12, built on 24 since pnpm 11 needs 22.13; peer floor job), `AGENTS.md` | size-limit, verdaccio dry run, CI not yet run on GitHub |
| 2. Protocol and envelopes | `protocol/*`, `envelope/*`, ported web and middleware tests, size threshold recomputed by test (1027 bytes) | `vectors/*.json`, browser and Hermes runs |
| 3. Client | `createRegbyClient`, `CodeSession`, relay gate (bounded AUTH, wedge recovery), signers, `ContentPolicy`, abort, logger, shared pool; `@regby/sdk/testing` memory relays and fake broker; full flows in both envelopes | CI against the real middleware e2e harness |
| 4. Match records and event 6 | match store, record on event 5, forget on conflict, `sendFollowUp` (unforgeable `Redeemed`), `listenFollowUps` with recognition | |
| 5. React and examples | `@regby/react` (provider, `useRequest`, `useCodeSession`, `useCountdown`, `useRedeem`, `useSendFollowUp`, `useFollowUps`) tested under StrictMode; `examples/node-cli` and `examples/vite-react`, both run end to end in memory, the Vite one in Chrome; `../regby-examples`: vanilla, React, Vue, Svelte, Expo and Node apps on the packed tarballs against a local regby-middleware broker, checked in Chrome, the iOS simulator and the Android emulator (2026-12-08) | a live run against the staging broker |
| 6. Adoption | | regby-web, regby-middleware, apps with their own protocol copy |
| 7. Docs and release | READMEs for root and both packages, `SECURITY.md`, `TRADEMARKS.md` | typedoc, migration note, first release |

Floors checked for real: nostr-tools 2.23.0 with React 18.3.1 passes
typecheck and every test. The bundled build showed noble v2 ships ES2022
public static class fields, so the Safari floor is 14.1, not 14.

## Decisions

| question | decision |
| --- | --- |
| name | `@regby/sdk` (core), `@regby/react` (bindings). npm scope `@regby`. |
| registry | public npm, `@regby` org |
| license | MIT |
| repo | `ZenTenApp/regby-sdk` on GitHub |
| repo shape | pnpm monorepo |
| `nostr-tools` | peer dependency, `^2.23.0` |
| match records and event 6 | in v1 |
| runtime floors | as low as works and is still safe; see [Runtime floors](#runtime-floors) |
| naming | the merchant calls `request(text?)` (hook `useRequest`) and gets a `CodeSession`; the API never says "mint". Docs name the client instance `regby`. |
| pitch | docs lead with pairing (a code, then each side knows the other's key); the short text comes second, as an option. `request()` needs no text. |
| broker key | `broker.pubkey` takes an npub or hex. `@regby/sdk/broker-key` finds it at runtime from several sources run by different parties (NIP-05 names on regby.org and nostr.box, a guardian profile's `about`) and gives a key only once 2 agree and no other key could still reach 2. One source alone never decides it: a single NIP-05 would let whoever runs that web server choose the broker every client trusts. Nothing is pinned, cached or fallen back on, and nostr.json is read past the HTTP cache (`cache: 'no-store'`), so a changed key counts on the next lookup; disagreeing sources block. |
| relay failures | `no-relay` and `not-published` carry `relayFailures`, one `{ relay, stage, message }` per relay, so an app sees why without a logger. |
| reports to Guardian | opt in: `@regby/sdk/guardian` sends errors and warnings as NIP-17 messages to the operator's Guardian profile, kept 10 days, from a throwaway key of the reporter's own: the user signs nothing, is never prompted, and no report names them. Its own sockets and lifetime, since the broker key is judged before a client exists and an app may close its client mid-report. Relay login is another throwaway key, fresh each round. A broker key report carries its one-line verdict (`ReGBY is 2of3`, `ReGBY is out of order`) as the NIP-17 `subject` too. Fixed phrases, the keys the broker's sources named (npub and hex) and the relays' own words, cut short and with keys and codes removed: never the text, the code, the user's or another pubkey. |
| envelope | one per client: `envelope: 'nip17'` by default, to hide from relays who talks to the broker; `'nip04'` when the app sets it, for a signer without NIP-44. No silent fallback either way, and every README example sets `envelope` so the choice is visible. `relays` are plain URLs; the reference set is dm1, dm2 and dm3; dm1 refuses gift wraps from one-time keys until its config is fixed (probed 2026-12-23), so NIP-17 lands on dm2 and dm3. |

## Why

Three hand-kept copies of the protocol exist today, already drifted:

| consumer | files | state |
| --- | --- | --- |
| regby-middleware | `src/protocol.ts`, `src/nip17.ts` | Matches the spec: NIP-04 and NIP-17, conflicts, sender copies. |
| regby-web | `src/services/regby/{protocol,nip17,client}.ts` | Matches the spec. The best client to start from. |
| a mobile app (Expo, RN 0.81) | its own protocol module | Behind. It reads the code from the reply's content, but the current broker sends the merchant's text there and the code only in the `regby_code` tag, so every code request would read as malformed unless the deployed broker is older. No `regby_conflict`, no NIP-17. |

The cross-repo "parity tests" (`PARITY_FAILURE_INTENTS` in the middleware,
and their twins in the apps) exist only because there is no shared code. The
SDK replaces them.

## Repo layout

```
regby-sdk/
  packages/
    sdk/                    @regby/sdk
      src/
        protocol/           intents, tags, codes, limits, expiry, display checks, errors
        envelope/           nip04.ts, nip17.ts
        client/             RegbyClient, CodeSession, redeem, follow-ups, relay readiness
        signers/            local.ts, nip07.ts
        match/              match records, event 6 tag and recognition, storage interface
        guardian/           reports to the broker's operator
        relays/             reference relay list (own entry, see bundle-host rule)
        testing/            mock relay, fake broker, fixtures
    react/                  @regby/react
      src/                  provider and hooks, no DOM APIs
  vectors/                  JSON test vectors (envelopes, size threshold, expiry)
  examples/
    vite-react/
    expo/
    vanilla-ts/
    node-cli/
  .changeset/
```

### Entry points of `@regby/sdk`

| subpath | contents | runtime needs |
| --- | --- | --- |
| `@regby/sdk` | protocol and envelopes. Pure, no I/O. The broker imports this. | `crypto.getRandomValues` |
| `@regby/sdk/client` | `createRegbyClient`, `CodeSession`, follow-ups | plus `WebSocket` (global or injected) |
| `@regby/sdk/signers` | `localSigner` | none |
| `@regby/sdk/signers/nip07` | `nip07Signer` | a NIP-07 object, read from `globalThis.nostr` only when called |
| `@regby/sdk/match` | `createMatchStore`, `recognize` | a storage adapter |
| `@regby/sdk/broker-key` | `resolveBrokerKey`, `lookupBrokerKey`, `checkBrokerSources` | `fetch` and `WebSocket` (global or injected) |
| `@regby/sdk/guardian` | `createGuardianReporter` | plus `WebSocket` (global or injected) |
| `@regby/sdk/relays` | `REGBY_REFERENCE_RELAYS`, `REGBY_BROKER_SOURCES`, `REGBY_GUARDIAN`, and the staging broker's | none |
| `@regby/sdk/testing` | `createMockRelay`, `createFakeBroker`, fixtures | Node or browser |

The reference relay URLs get their own entry because an app may scan its
shipped bundle for `ws(s)://` hosts in CI and fail on any not on its
allowlist. A literal URL in the main entry would land in every app that
imports the SDK; behind a subpath, only apps that import it ship it.

## Public API

Types are sketches; exact names settle in phase 2.

```ts
// @regby/sdk: protocol
export type Envelope = 'nip04' | 'nip17';
export type RequestIntent = 'request_regby_code' | 'request_regby_content';
export type FailureIntent =
  | 'regby_code_busy'
  | 'regby_code_not_found'
  | 'regby_code_expired'
  | 'regby_code_already_redeemed'
  | 'regby_code_locked';
export const REPLY_INTENT: { readonly [R in RequestIntent]: string };
export const FAILURE_INTENTS: { readonly [R in RequestIntent]: readonly FailureIntent[] };
export const DELIVERED_INTENT = 'regby_content_delivered';
export const CONFLICT_INTENT = 'regby_conflict';
export const CODE_TAG = 'regby_code';
export const PROTOCOL_REVISION: string;

export function normalizeCode(input: string): string | null;   // whitespace only, hidden chars refused first
export function isCode(value: string): boolean;                // exact wire form
export function fitsRelays(text: string, limits?: RelayLimits): boolean;
export function assertRequestable(text: string, limits?: RelayLimits): void;
export function codeExpiresAt(requestCreatedAt: number, brokerNow: number, receivedAtMs: number, clockSkewSeconds: number): number;
export function displayableContent(text: string): { text: string; hadHidden: boolean };

export type RegbyErrorReason =
  | FailureIntent
  | 'too-long' | 'binary' | 'content-policy'
  | 'no-relay' | 'not-published' | 'timeout' | 'aborted'
  | 'malformed' | 'signer' | 'environment';
export class RegbyError extends Error {
  readonly reason: RegbyErrorReason;
}
export const REGBY_ERROR_TEXT_EN: Readonly<Record<RegbyErrorReason, string>>; // optional, apps localize

// @regby/sdk: envelopes
export function wrapMessage(signer: RegbySigner, recipient: string, template: MessageTemplate, wrapTags: readonly string[][]):
  Promise<{ wrap: VerifiedEvent; id: string; buildCopy: () => Promise<VerifiedEvent> }>;
export function wrapWithKey(secretKey: Uint8Array, recipient: string, template: MessageTemplate, wrapTags: readonly string[][]): VerifiedEvent;
export function openWrap(cipher: Cipher, wrap: NostrEvent, self: string, sender: string | null): Promise<ChatMessage | null>;
```

```ts
// @regby/sdk/client
export interface Cipher {
  encrypt(peer: string, plaintext: string): Promise<string>;
  decrypt(peer: string, ciphertext: string): Promise<string>;
}
export interface RegbySigner {
  readonly pubkey: string;
  signEvent(template: EventTemplate): Promise<VerifiedEvent>;
  readonly nip04: Cipher | null;
  readonly nip44: Cipher | null;
}
export interface BrokerConfig {
  pubkey: string;                   // npub or hex; resolveBrokerKey finds it
  clockSkewSeconds: number;         // the broker's REGBY_CLOCK_SKEW_SECONDS
  clientName: string;               // its `client` tag, part of every reply's size
}
export interface ContentPolicy {
  /** Throw to refuse. Runs before a request and after a redeem, so one function gives both ends the same verdict. */
  check(text: string): void;
}
export interface RegbyClientOptions {
  signer: RegbySigner;
  broker: BrokerConfig;
  relays: readonly string[];        // each must take the envelope in use
  clientName: string;
  envelope?: Envelope;              // default nip17; never switched silently
  pool?: RegbyPool;                 // share sockets with the rest of the app
  contentPolicy?: ContentPolicy;
  matches?: MatchStore;             // records event 5, drops on conflict
  timeouts?: Partial<RegbyTimeouts>;
  logger?: RegbyLogger;             // never receives content, codes or keys
  clock?: () => number;
}

export type CodePhase = 'live' | 'expired' | 'redeemed' | 'conflict';
export type TextCheck = 'same' | 'different' | 'unreadable';
export interface CodeSnapshot {
  phase: CodePhase;                 // conflict outranks redeemed
  code: string;
  expiresAt: number;                // local epoch ms, mapped from the broker clock
  customer: string | null;          // hex, from event 5
  textCheck: TextCheck | null;      // event 5's text against what was sent
  conflicts: number;
}
export interface CodeSession {
  readonly requestId: string;
  subscribe(listener: () => void): () => void;
  getSnapshot(): CodeSnapshot;      // stable object between changes
  stop(): void;
}
export interface Redeemed {
  readonly code: string;
  readonly content: string;
  readonly from: string;            // merchant, hex
}
export interface RegbyClient {
  request(text?: string, options?: { signal?: AbortSignal }): Promise<CodeSession>;  // no text: pairing only
  redeem(input: string | number, options?: { signal?: AbortSignal }): Promise<Redeemed>;  // a number is padded to 8 digits
  /** Event 6. Takes the Redeemed itself, so the code tag can only go to that redeem's merchant. */
  sendFollowUp(redeemed: Redeemed, content: string): Promise<void>;
  /** Merchant side: NIP-17 DMs to this key, each with the match it belongs to, if any. */
  listenFollowUps(onMessage: (message: FollowUp) => void): () => void;
  close(): void;
}
export function createRegbyClient(options: RegbyClientOptions): RegbyClient;
```

```ts
// @regby/sdk/match
export interface MatchRecord { code: string; customer: string; content: string; matchedAt: number }
export interface MatchStorage {
  load(): Promise<readonly MatchRecord[]>;
  save(records: readonly MatchRecord[]): Promise<void>;
}
export function createMatchStore(options: { storage: MatchStorage; maxAgeSeconds: number; maxCount: number }): MatchStore;
// MatchStore.recognize({ pubkey, tags }) looks up by code AND pubkey, never by code alone (codes are reused after 72 h).
```

```ts
// @regby/react
export function RegbyProvider(props: { client: RegbyClient | null; children: ReactNode }): ReactElement;
export function useRegby(): RegbyClient;
export function useRequest(): { request(text?: string): Promise<void>; session: CodeSession | null; busy: boolean; error: RegbyError | null; reset(): void };
export function useCodeSession(session: CodeSession | null): CodeSnapshot | null;   // useSyncExternalStore
export function useCountdown(expiresAt: number | null): number;                       // ms left
export function useRedeem(): { redeem(input: string | number): Promise<void>; result: Redeemed | null; busy: boolean; error: RegbyError | null; reset(): void };
export function useFollowUps(): readonly FollowUp[];
```

Design rules behind the API:

- **Errors are reasons, not text.** The apps that speak ReGBY today already
  word the same failure differently. `REGBY_ERROR_TEXT_EN` is a default, not a
  requirement.
- **The phase lives in the SDK.** regby-web's `codePhase` (conflict outranks
  redeemed, expiry by the broker clock) moves into `CodeSession`, which
  emits a change at expiry, so no app re-derives it.
- **`subscribe`/`getSnapshot` is the framework contract.** React uses
  `useSyncExternalStore`; Vue, Svelte, Solid and Angular wrap it in a few
  lines, documented, packaged only on demand.
- **Content stays opaque.** The SDK refuses only what the broker would drop
  (binary, too long). Anything about the text (the grammar of the app's
  payload, hostile characters) is the app's `ContentPolicy`, run at both
  ends.
- **Hooks own what they start.** A session or request started by a hook is
  stopped or aborted on unmount.
- **Config is passed in.** No `import.meta.env`, no hardcoded broker key.

## Runtime rules

| target | how it runs |
| --- | --- |
| browser (vanilla, Vite, Next) | `@regby/sdk/client` |
| React DOM | `@regby/react` |
| React Native / Expo | same `@regby/react`; the app loads `react-native-get-random-values` first. Expo SDK 52+ provides `TextDecoder`; bare RN adds a UTF-8 one (Hermes has none, and `nostr-tools` builds one at import) |
| Vue, Svelte, Solid, Angular | `CodeSession` store adapter from the docs |
| Node (broker, bots, POS backends) | pure entry, or the client with Node 22's global `WebSocket` or an injected `ws` |

In `@regby/sdk` and `@regby/react` source:

- No `Buffer`, `window`, `document`, `import.meta.env` or Node builtins.
  `Buffer.byteLength` (middleware `fitsRelays`) becomes `TextEncoder`.
- No `Math.random()` and no `crypto.randomUUID()` (absent on Hermes; the
  polyfill covers `getRandomValues` only). Randomness through noble only.
- Missing `crypto.getRandomValues` throws `RegbyError('environment')` with a
  setup hint, not a crash inside noble.
- Compile to ES2021, so the SDK's own code never raises the floor its
  dependencies set (noble v2 and `nostr-tools` ship ES2022 public class
  fields, instance and static; no private names, no static blocks).
  TypeScript `private`, not `#private` (regby-web uses `#private`
  throughout; Hermes support has gaps). No `Promise.withResolvers`;
  keep regby-web's `deferred()`.
- `AbortSignal` on every network call; injectable clock and WebSocket.
- `fitsRelays` threshold ships precomputed for the reference limits (4096
  bytes, `regby-middleware` client name), with a test that recomputes it by
  bisection. Other limits are computed once per config and cached. Today's
  first call runs about 12 wraps, slow on Hermes.

NIP-42 auth, from an outage measured in a mobile app in production:

- A relay re-challenges on its own schedule, often after the operation that
  supplied the key returned. `AbstractRelay.auth` swallows a signer rejection
  and the socket wedges; a zeroed key throws in noble and wedges it too.
- So `localSigner` holds its own copy of the key, and `dispose()` zeroes it
  only after every holder released (`retain()` for in-flight publishes). The
  client never disposes a signer it did not create.
- With a caller's `pool`, `close()` unsubscribes and leaves sockets open.
- Publishes report the true accepted count (no stop on first accept).

Packaging:

- tsup (or tsdown), ESM only, `.d.ts` per entry. A CJS build would add no
  reach: noble v2 under `nostr-tools` is ESM-only already, and every
  supported Node (22.12+) can `require()` ESM.
- `exports` with `types`, `react-native`, `import`, `default`;
  `sideEffects: false`; `main`, `types` and `typesVersions` fallbacks for
  older resolvers.
- Peer dependencies: `nostr-tools ^2.23.0` (sdk), `react >=18` (react).
  The three repos run 2.23.3, 2.25.2 and 2.23.7 today; every 2.23+ pins
  noble 2.0.1.
- `engines.node: ">=22.12"`. No `react-native` peer: nothing imports it.
- `size-limit` budget per entry, `nostr-tools` excluded.

## Source map

Port by reading each source file in full, not from summaries.

| SDK module | taken from |
| --- | --- |
| `protocol/intents` | middleware `protocol.ts` (`INBOUND_INTENTS`, `REPLY_INTENT`, `FAILURE_INTENT`, `CONTENT_DELIVERED_INTENT`, `CONFLICT_INTENT`) and web `protocol.ts` (`FAILURE_INTENTS` per request) |
| `protocol/code` | web `normalizeRegbyCode`, plus the mobile app's hidden-character refusal before stripping (`\s` matches U+FEFF) |
| `protocol/limits` | `fitsRelays`, `assertRequestable`, `BINARY_RE` (same in web and middleware) |
| `protocol/expiry` | web `clampStart`, `codeExpiresAt` |
| `protocol/display` | web `displayableContent` |
| `envelope/nip17` | web `nip17.ts` (async signer, `buildCopy`) merged with middleware `nip17.ts` (sync key, `openSealed`, `giftWrapWithCopy`). Keeps real `created_at` on seal and wrap, the seal-signer check, one `p` only, `expiration` repeated on the message. |
| `envelope/nip04` | web `kind4Request`, `openKind4` (empty `""` never encrypted) |
| `client` | web `client.ts`: subscribe before publish, `WRAP_LOOKBACK_SECONDS`, opened-wrap cache, sender copy after the reply settles, notice reading with text check |
| `client/relay-auth` | web `#readyRelays` and `#authenticate` (challenge poll), the mobile app's `nip42Signer` (retain and dispose) |
| `signers` | web `signer.ts` (`localSigner`, `extensionSigner` re-verifying every signature) |
| `match` | spec only, "After the match"; no implementation exists yet |
| `testing` | middleware `e2e/mock-relay.ts`, `e2e/client.ts` |

Out of scope: SSH and NIP-06 identity, app-specific subaccounts, the key
worker. They are app identity, not ReGBY. A separate package can come later
if more apps need them.

## Testing

1. **Unit** (vitest): port web `protocol.test.ts`, `nip17.test.ts` and
   middleware `protocol.test.ts`, `nip17.test.ts`.
2. **Vectors** (`vectors/*.json`): fixed keys to fixed envelopes, the
   `fitsRelays` threshold, expiry and clamp cases. The broker pins them too,
   as can a later Kotlin or Swift port.
3. **Integration**: mock relay plus an in-memory fake broker that follows the
   spec's state machine (live, redeemed, conflict, expired, locked, not
   found; NIP-04 and NIP-17; notice dating). Shipped in
   `@regby/sdk/testing` so apps test without the real broker. CI also runs
   the SDK client against the real middleware's e2e harness, so the fake
   cannot drift from it.
4. **Platforms**: every floor in [Runtime floors](#runtime-floors) is tested
   at its lowest and latest version: Node 22.12 and current, React 18 and
   19, Expo SDK 53 (RN 0.79) and current, TypeScript 5.0 and current,
   `nostr-tools` 2.23.0 and latest 2.x. Plus browser (vitest browser mode),
   a Hermes smoke run (bundle the pure entry and client with Metro, run in
   the Hermes CLI), and a browser-floor check over every entry bundled with
   its dependencies (`scripts/check-syntax.mjs`: an AST pass for class
   syntax, `es-check` against the browser list for built-ins), so a syntax
   bump anywhere fails CI instead of an app.
5. **Auth wedge**: a test that a late challenge after `dispose` still signs,
   modelled on the outage in [Runtime rules](#runtime-rules).
6. **Packaging**: `publint`, `arethetypeswrong`, type tests with
   `expect-type`.

## Phases

### 0. Setup

- Claim the `@regby` npm org. Create `ZenTenApp/regby-sdk` with the MIT
  license.
- Exit: org and repo exist.

### 1. Scaffold

- pnpm workspaces, TypeScript strict with `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`, tsup, vitest, eslint, changesets, publint,
  attw, size-limit.
- GitHub Actions: checks on every pull request, release through changesets.
- `AGENTS.md` with the protocol rules (copied from regby-web's, made
  app-neutral) and the runtime rules above.
- Exit: an empty `@regby/sdk` and `@regby/react` publish to a local registry
  (verdaccio) and install in the three examples.

### 2. Protocol and envelopes

- `protocol/*`, `envelope/*`, `PROTOCOL_REVISION`.
- Ported unit tests, vectors, precomputed size threshold.
- Exit: tests and vectors pass on Node, browser and Hermes.

### 3. Client

- `createRegbyClient`, `CodeSession`, redeem, relay readiness, signers,
  `ContentPolicy`, `AbortSignal`, logger, BYO pool.
- `testing`: mock relay and fake broker.
- Exit: request, redeem, retry within the minute, conflict, every failure
  intent, timeout and abort pass in both envelopes against the fake broker,
  and against the real middleware in CI.

### 4. Match records and event 6

- `match` store with age and count bounds; `CodeSession` records event 5 and
  drops the record on a conflict.
- `sendFollowUp` (NIP-17 only, tag only to the redeem's own `from`),
  `listenFollowUps` with recognition by code and pubkey.
- Exit: every rule in spec "After the match" has a test.

### 5. React bindings and examples

- `@regby/react` hooks; `vite-react`, `expo`, `vanilla-ts`, `node-cli`
  examples, each a full request and redeem against staging.
- Exit: examples green in CI; Expo example runs on a device.

### 6. Adoption

In this order, each its own pull request in its own repo:

1. **regby-web**: replace `src/services/regby/*` with the SDK and
   `@regby/react`; keep SSH and keys local; error wording stays in the app.
2. **regby-middleware**: import the pure entry for intents, tags, limits and
   NIP-17 (sync key path); delete `PARITY_FAILURE_INTENTS`. Broker store and
   server stay where they are.
3. **Apps with their own protocol copy**: their checks on the text (the
   payload grammar, what they agree to request) become a `ContentPolicy`;
   their relay round trip becomes the SDK client with the app's shared pool
   and signer. This fixes a code read from content and adds NIP-17 and the
   conflict warning. A follow-up listener on kind 4 is a separate decision:
   event 6 is NIP-17 by spec.

- Exit: every consumer on the SDK, parity tests deleted.

### 7. Docs and release

- README per package, API reference (typedoc), framework adapter recipes,
  RN setup page (polyfill, Metro), migration note for apps with their own
  protocol copy.
- First release is 1.0.0, for production use (decided 2026-12-23), though
  the spec is still marked `draft`.

## Versioning

- Changesets, independent versions per package.
- `PROTOCOL_REVISION` names the spec revision the SDK speaks; a wire change
  bumps it and the minor version.
- The broker depends on `@regby/sdk`, so a protocol change lands in the SDK
  first and both move together.
- Raising a runtime floor is a major version. Node 22 reaches end of life on
  2027-04-30; the first major after that moves the floor to Node 24.

## Risks

- **The spec moves fast** (NIP-17 landed the week of 2026-11-29). Mitigated
  by the broker consuming the SDK and by the vectors.
- **Broker settings are copied by hand.** Clients mirror the broker's clock
  skew (30 s, from its env) and which relays take NIP-17. Config with
  defaults for now; see the spec follow-up below.
- **Relay auth depends on nostr-tools' wording.** The challenge poll matches
  the `'no challenge'` error text. Tight peer range and a test that pins it.
- **NIP-17 opens every wrap to the user.** With a NIP-07 extension that is a
  decrypt prompt each. Keep the opened-wrap cache and the delayed sender
  copy.
- **An app on an older protocol copy is the largest migration** (envelope,
  tag, conflict UI, shared pool). Check first whether its production code
  requests are broken today.
- **Floors move with the dependencies.** A `nostr-tools` or noble release
  can raise the syntax level or the Node floor. The floor tests and
  `es-check` catch it before release.

## Spec follow-ups

- The broker publishes its settings (clock skew, code TTL, relays with their
  envelopes, size limit) in an event clients can fetch, so the SDK discovers
  them instead of hardcoding.
- `assertCodeTag` in regby-web tolerates a reply without `regby_code` for
  older brokers. Decide whether the SDK is strict (proposed: strict, with an
  option).

## Runtime floors

The lowest version that works without workarounds and is still safe. Each
floor is set by a dependency or an API the SDK cannot do without, not by
preference. Checked 2026-12-07.

| runtime | floor | why |
| --- | --- | --- |
| Node | 22.12 | `nostr-tools` 2.23+ pulls noble v2, which is ESM-only and needs Node 20.19+. Node 20 reached end of life on 2026-04-30, so the lowest safe line is 22. Within 22: `require()` of ESM works without a flag from 22.12, and the global `WebSocket` is stable from 22.4. End of life 2027-04-30. |
| React | 18.0 | `useSyncExternalStore`. The hooks use no server features. |
| React Native | 0.79 (Expo SDK 53) | Metro resolves `exports` by default from 0.79; `nostr-tools/pure` and noble v2 resolve only through `exports`. Hermes has `TextEncoder` from 0.74 and no `TextDecoder`: Expo provides one from SDK 52, bare RN needs a UTF-8 polyfill. Older RN can opt in with `resolver.unstable_enablePackageExports` but is untested and no longer patched upstream. |
| browsers | Chrome/Edge 85, Firefox 79, Safari 14.1 (iOS 14.5) | BigInt (noble), ES2021 logical assignment (noble v2: Chrome 85, Firefox 79), and ES2022 public static class fields (noble-curves v2: Safari 14.1). Measured on the bundled build by `scripts/check-syntax.mjs`, 2026-12-07. |
| TypeScript (consumers) | 5.0 | `moduleResolution: "bundler"` for subpath `exports`; `typesVersions` covers `node16`. |
| `nostr-tools` | 2.23.0 | The line all three repos run, with noble v2. Floor and latest 2.x both tested. |

Whether an app's own React Native version still gets upstream fixes is the
app's call: the SDK declares no `react-native` peer dependency, so it never
forces an upgrade.
