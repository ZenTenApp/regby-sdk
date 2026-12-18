---
'@regby/sdk': minor
---

Every request now carries a random `regby_nonce` tag (spec revision 2026-12-18; new exports `NONCE_TAG` and `nonceTag`). Without it, the same request sent again within a second repeated its id (always over NIP-17, over NIP-04 when the text is empty), so the broker dropped it and the client read the earlier reply: a regenerated code came back as the old one.
