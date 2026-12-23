# @regby/react

## 1.0.1

### Patch Changes

- 062fbdf: Docs: the client's helpers (`normalizeCode`, `isCode`, `isBlankContent`, `toRegbyError`, `followUpTags`), `memoryMatchStorage` and `isMatchRecord`, the defaults behind the broker key lookup, reports and the memory relays, and the protocol building blocks the root entry exports for brokers. The customer example checks a typed code with `normalizeCode` before redeeming.

## 1.0.0

### Major Changes

- 6d40428: First release: the ReGBY protocol for browsers, React Native and Node. Requests travel as NIP-17 gift wraps by default, or as NIP-04 DMs with `envelope: 'nip04'`. The broker's key is found from its published sources by quorum, match records tell a customer's follow-ups from a stranger's, reports to Guardian are opt-in, and `@regby/sdk/testing` runs the whole exchange in memory. `@regby/react` wraps it all in hooks.

### Patch Changes

- Updated dependencies [6d40428]
  - @regby/sdk@1.0.0
