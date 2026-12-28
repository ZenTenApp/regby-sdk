---
'@regby/sdk': patch
---

Guardian's report of a request or redeem the broker never answered reads `Middleware did not answer in time, might be unreachable`, instead of `Error while requesting a code: timeout` or `Error while redeeming a code: timeout`. Both read alike, so a page that meets the timeout on either sends one report.
