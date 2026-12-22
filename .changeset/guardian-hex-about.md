---
'@regby/sdk': patch
---

A guardian profile's `about` may now name the broker's key as 64 lowercase hex as well as an npub (spec revision 2026-12-22). Both regby Guardian profiles write it in hex, so until now that source failed and every lookup warned, or stopped when another source disagreed.
