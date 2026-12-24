---
'@regby/sdk': patch
---

Guardian's broker key reports carry their one-line verdict, `ReGBY is 2of3` or `ReGBY is out of order`, as the NIP-17 `subject` tag too, so Guardian's client shows it as the conversation's title. The subject is inside the seal: relays never see it. Error and code reports have no subject.
