---
'@regby/sdk': minor
---

`envelope` now defaults to `'nip17'`, so relays no longer learn who talks to the broker. Breaking for an app that never set `envelope` and uses a signer without NIP-44, such as an older NIP-07 extension: its calls now fail with `signer` until it sets `envelope: 'nip04'`.
