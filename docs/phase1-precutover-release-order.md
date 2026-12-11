# Phase 1 pre-cutover release order

## Order-status artifact compatibility

The pinned Production artifact at `605c76bd0640761e137369c42865360af1ae9372` updates `public.orders.status` directly. The Phase 1 cutover verifies the existing `admin_set_order_status` implementation against an expected body, replaces it with the permission-checked, inventory-aware RPC, and removes the broad `orders admin update` policy. Repository migration history alone does not prove whether the live function is present; verify it read-only before planning an app-first deployment. The cutover's transactional guard checks the expected implementation again and aborts on drift.

Do not retain the old policy as a compatibility workaround. That would reopen a direct-write path and could bypass the inventory-aware cancellation flow.

Use this sequence after separate approvals:

1. Read-only preflight confirms the live RPC exists and its definition matches the cutover guard. If it does not, stop and revise the release plan; do not assume the CI fixture proves live schema.
2. Deploy the approved RPC-based application artifact while the existing policy remains. CI verifies that both the old direct path and new RPC path work against the synthetic pre-cutover schema.
3. Confirm the new artifact is serving and status changes use the RPC, then apply the separately approved database cutover. The RPC replacement and broad-policy removal are atomic.
4. Old browser tabs still using direct updates then fail closed. Ask staff to refresh them; never restore the broad policy to support stale tabs.

The isolated CI compatibility test asserts the transition using a synthetic pre-cutover fixture that includes the exact legacy RPC body checked by the migration: both old direct update and the new RPC work before cutover; after cutover the old direct update is denied and the new artifact's guarded RPC works. It uses synthetic orders only and does not prove the live Production RPC exists; the read-only preflight and SQL guard remain required.

## Super Admin TOTP enrollment before cutover

The `staff-panel.js` MFA screen already supports enrollment and verification. The cutover SQL must remain separate from the earlier staff schema/lifecycle migrations so enrollment can complete first.

After the staff schema is installed in an approved environment, bootstrap/map the explicitly selected owner account as active `super_admin`. Bootstrap revokes that account's existing sessions, so the owner signs in again. The panel reports `needsMfa` and opens **İki mərhələli giriş**. Select **Autentifikator qoş**, scan the QR directly in a trusted authenticator, and enter its current six-digit code in the panel. Verify the account has a verified TOTP factor before running cutover preflight. Do not export, screenshot, log, or send the QR, secret, or code.

Supabase TOTP verification may revoke other sessions, and recovery codes are not available. The owner should secure their authenticator recovery method before cutover. No owner mapping or MFA enrollment is performed by CI against a hosted project.

