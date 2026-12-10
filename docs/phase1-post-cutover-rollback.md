# Phase 1 post-cutover rollback procedure

## Normal release rollback

The safe rollback after the Phase 1 database cutover is an **application artifact rollback only**. The database remains on the forward-compatible Phase 1 schema and keeps all customer, order, staff, audit, and migration data.

1. Pause the release and record the current application deployment and the last known-good application artifact.
2. Repoint the application release/alias to that previously retained artifact using the approved deployment operator procedure. Do not create a new build as part of rollback.
3. Keep all Phase 1 migrations, grants, policies, triggers, Auth Hook configuration, staff mappings, MFA state, and audit history in place.
4. Run the release health checks and read-only catalog/order checks. Confirm the application can use the still-current schema and that staff access remains fail-closed.
5. If the prior application artifact is incompatible with the Phase 1 schema, stop the rollback and roll forward a compatible application fix. Do not weaken authorization or reverse the database cutover to make the old artifact work.

## Database recovery is a separate incident procedure

Do not use `supabase db reset`, destructive reverse migrations, or ad hoc DROP/TRUNCATE/DELETE operations as a production rollback. Those operations can erase customer data or reopen legacy authorization paths. Database recovery, if genuinely required after a separately assessed incident, must use the organization's verified backup/PITR procedure, a reviewed recovery point, an incident owner, and explicit data reconciliation. This document does not execute or authorize a production database restore.

## CI rehearsal and limits

The isolated CI rehearsal applies the Phase 1 cutover to disposable synthetic data, verifies an application-only rollback boundary using a separate read-only database connection, and compares fingerprints of synthetic products, profiles, orders/items, staff accounts, audit events, and ownership state. It also verifies that the cutover guard and authorization boundaries remain installed and that the expected synthetic records survive. CI has no production credentials and does not invoke Vercel or perform a live alias change; it proves database preservation for the documented no-database-change rollback procedure, not the external deployment platform operation.
