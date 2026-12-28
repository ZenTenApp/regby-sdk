---
'@regby/sdk': patch
---

A redeem (event 3) no longer carries `regby_nonce`: the same code asked again within a second is the same question, and the broker's earlier reply answers it. Code requests (event 1) keep their nonce, so a code asked for twice within a second is still two codes.
