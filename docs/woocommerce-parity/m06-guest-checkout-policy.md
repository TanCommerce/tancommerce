# Guest checkout policy

WooCommerce 11.4.1 comparison row ORD-004 checkout identity settings
cover allowing guest checkout and account-dependent order submission. The core
stores a private, revision-checked policy. The starter exposes it in CMS staff
administration. Hosts supply the trusted shopper owner and kind.

Guest checkout defaults to enabled. When disabled, quote, confirmation and new
Stripe, provider and offline payment initiation require an account identity.
An absent identity classification fails closed. Existing payment reconciliation
and guest order recovery remain available. Registration, login and account
creation belong to the host. The starter displays a sign-in instruction and
requires a host identity integration to complete that journey.

Run `vp test --maxWorkers=2 packages/core/tests/guest-checkout-settings.test.ts`
and the shared transport parity test. The scenarios cover defaults, guest and
account access, policy changes after confirmation, provider initiation,
unauthorized writes and stale revisions. Host login, offline payment integration,
provider sandbox and released-consumer verification remain separate gates.
This covers the guest-checkout setting only. Account registration settings
and privacy controls remain open under ORD-004 and ORD-005.
