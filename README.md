# regby-sdk

TypeScript SDK for the ReGBY protocol: pair two people with a one-time 8-digit
code, so each learns the other's Nostr key, optionally handing over a short
text on the way. Everything travels as encrypted Nostr DMs: NIP-17 gift
wraps by default, or NIP-04 with `envelope: 'nip04'`
([Envelopes](packages/sdk/README.md#envelopes)).

| package | |
| --- | --- |
| [`@regby/sdk`](packages/sdk) | protocol, client, broker key lookup, signers, match store, testing kit |
| [`@regby/react`](packages/react) | hooks for React and React Native |

A short example for each platform:
[browser](packages/sdk/README.md#browser),
[React](packages/sdk/README.md#react),
[React Native](packages/react/README.md#react-native),
[Vue and Svelte](packages/sdk/README.md#vue-svelte-and-others),
[Node](packages/sdk/README.md#node),
[brokers](packages/sdk/README.md#brokers).

Examples: [`examples/node-cli`](examples/node-cli) (a whole exchange from
Node) and [`examples/vite-react`](examples/vite-react) (merchant and customer
side by side). Both run in memory by default; set `REGBY_BROKER_PUBKEY` (Node)
or `VITE_REGBY_BROKER_PUBKEY` (Vite) to use the reference relays and a live
broker.

## Develop

```sh
pnpm install
pnpm check                              # build, typecheck, lint, test, package and browser-floor checks
pnpm --filter example-node-cli start
pnpm --filter example-vite-react dev
```

The protocol is specified in regby-middleware `docs/spec.md`. Design and
decisions: [PLAN.md](PLAN.md).

## Security

Report a vulnerability privately, not in a public issue: see
[SECURITY.md](SECURITY.md).

## License

The code is released under the [MIT License](LICENSE).
The ReGBY™ name and logo are trademarks of ZenTen and are not covered by the MIT License.
See [TRADEMARKS.md](TRADEMARKS.md).
