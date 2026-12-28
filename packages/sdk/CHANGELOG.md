# @regby/sdk

## 1.0.3

### Patch Changes

- f58922c: Guardian's broker key reports carry their one-line verdict, `ReGBY is 2of3` or `ReGBY is out of order`, as the NIP-17 `subject` tag too, so Guardian's client shows it as the conversation's title. The subject is inside the seal: relays never see it. Error and code reports have no subject.
- 8746ac2: A redeem (event 3) no longer carries `regby_nonce`: the same code asked again within a second is the same question, and the broker's earlier reply answers it. Code requests (event 1) keep their nonce, so a code asked for twice within a second is still two codes.
- 8746ac2: Guardian's report of a request or redeem the broker never answered reads `Middleware did not answer in time, might be unreachable`, instead of `Error while requesting a code: timeout` or `Error while redeeming a code: timeout`. Both read alike, so a page that meets the timeout on either sends one report.

## 1.0.2

### Patch Changes

- 8fab2be: The broker key lookup reads each NIP-05 nostr.json with `cache: 'no-store'`, so a source that changes its key counts on the next lookup instead of after its `max-age`. A custom `fetch` now gets `cache: 'no-store'` in its init (`FetchLike`) and should honour it. Guardian's broker key reports open with one line, `ReGBY is 2of3` (how many sources named the key, of all asked) or `ReGBY is out of order`, and list each source's key as npub, then hex.

## 1.0.1

### Patch Changes

- 062fbdf: Docs: the client's helpers (`normalizeCode`, `isCode`, `isBlankContent`, `toRegbyError`, `followUpTags`), `memoryMatchStorage` and `isMatchRecord`, the defaults behind the broker key lookup, reports and the memory relays, and the protocol building blocks the root entry exports for brokers. The customer example checks a typed code with `normalizeCode` before redeeming.

## 1.0.0

### Major Changes

- 6d40428: First release: the ReGBY protocol for browsers, React Native and Node. Requests travel as NIP-17 gift wraps by default, or as NIP-04 DMs with `envelope: 'nip04'`. The broker's key is found from its published sources by quorum, match records tell a customer's follow-ups from a stranger's, reports to Guardian are opt-in, and `@regby/sdk/testing` runs the whole exchange in memory. `@regby/react` wraps it all in hooks.
