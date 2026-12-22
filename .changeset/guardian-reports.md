---
'@regby/sdk': minor
'@regby/react': minor
---

Reports to Guardian: `createGuardianReporter` in the new `@regby/sdk/guardian` entry tells the broker's operator what went wrong in front of a user, as a NIP-17 message that relays keep for 10 days, from a throwaway key of the reporter's own: the user signs nothing and no report names them. A broker key report names each source and the key it named, as hex and npub. Off unless an app creates one and passes it to `createRegbyClient` as `reporter`; `useBrokerKeyReports` in `@regby/react` reports the broker key verdict. New exports `REGBY_GUARDIAN` and `REGBY_STAGING_GUARDIAN` in `@regby/sdk/relays`, and `maxExpirySeconds` on the memory relays.
