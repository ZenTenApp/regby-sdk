# regby-sdk

TypeScript SDK for the ReGBY protocol. `PLAN.md` holds the design, decisions
and runtime floors; read it before changing behaviour.

## Layout
- `packages/sdk` (`@regby/sdk`): protocol, envelopes, client, signers, match store, testing kit. One entry per subpath in `tsup.config.ts`.
- `packages/react` (`@regby/react`): hooks over the client. Typecheck and tests read the SDK's source through `paths` and vitest aliases; the build links against its dist.
- `examples/*`: private, built against the packages' dist.

## Commands
- `pnpm check`: build, typecheck, lint, test, publint and attw, browser floor. Run it before calling work done.
- `pnpm test`: vitest projects `sdk` (node) and `react` (jsdom).
- `pnpm --filter example-node-cli start`: a whole exchange in memory.

## Rules
- Shipped code runs in browsers, React Native (Hermes) and Node: no `window`, `document`, `Buffer`, `process`, `Math.random`, `crypto.randomUUID`, `#private` or `Promise.withResolvers`. ESLint enforces most of it; `scripts/check-syntax.mjs` checks the bundled syntax against the browser floor.
- The spec is regby-middleware `docs/spec.md`. A protocol change lands there first; the fake broker (`src/testing/fake-broker.ts`) follows it.
- Reference relay URLs live only in `@regby/sdk/relays`: apps that scan their bundle for relay hosts must not get them through any other entry.
- Strict typing, no `any`. Comments explain purpose in the larger system.
- Never use an em dash or "--" in prose.
