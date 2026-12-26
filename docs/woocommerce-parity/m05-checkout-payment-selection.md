# Checkout payment selection

PAY-020 covers the WooCommerce 11.4 option to let shoppers choose their payment method. The comparison is recorded in [the 11.4.1 delta](./core-11-4-1-delta.md).

CMS staff with store settings access can change the checkout preference in the starter’s Payment selection admin page. The default preserves the existing checkout behavior. When enabled, the starter displays an unselected choice even if only one method is available. Offline methods always require a selection. Only methods offered for the current checkout are presented.

The server checks the current setting when starting a configured checkout or provider checkout. A provider must still be eligible for the checkout. The selection flag for the single configured checkout is a client acknowledgment, and does not prove a human interaction. Offline checkout already requires a method. Hosts with custom checkout interfaces must pass the selected provider or the explicit acknowledgment as appropriate.

Settings writes require a CMS staff session, collection permission, atomic storage and a matching revision. The public operation exposes only the preference. Invalid stored settings and unavailable storage prevent checkout start. The starter asks for a selection if it cannot load the preference.

Local tests cover policy defaults, staff access, stale writes, private settings, implicit start rejection and selection behavior. Provider sandbox and host-specific verification remain separate release gates.
