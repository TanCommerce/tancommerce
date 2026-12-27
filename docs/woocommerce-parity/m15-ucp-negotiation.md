# UCP capability negotiation

The [UCP 2026-04-08 intersection algorithm](https://ucp.dev/2026-04-08/specification/overview/#intersection-algorithm) selects the highest common version per capability and removes extensions whose parents are absent. Reference reviewed 2026-12-28.

`negotiateUcpCapabilities` compares host-validated business and platform profiles for the single supported protocol version. It retains business declarations, prunes orphaned extensions to a fixed point and rejects missing required capabilities. [Local tests](../../packages/core/tests/ucp-negotiation.test.ts) cover version selection, multi-parent and transitive pruning, invalid profiles and unsupported versions.

The host must securely fetch and authenticate the platform profile, validate namespace authorities and schema URLs, enforce network and response limits, resolve schemas and their version constraints, and bind the negotiated result to the request. This helper does not perform those steps or negotiate payment handlers. It does not publish discovery or establish HTTP conformance. The host must verify actual routes, consent, signing, session ownership and checkout before advertising capabilities.
