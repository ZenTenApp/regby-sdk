---
'@regby/sdk': patch
---

The broker key lookup reads each NIP-05 nostr.json with `cache: 'no-store'`, so a source that changes its key counts on the next lookup instead of after its `max-age`. A custom `fetch` now gets `cache: 'no-store'` in its init (`FetchLike`) and should honour it. Guardian's broker key reports open with one line, `ReGBY is 2of3` (how many sources named the key, of all asked) or `ReGBY is out of order`, and list each source's key as npub, then hex.
