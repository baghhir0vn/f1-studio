# Checkout stage 1 — DRAFT, not deployed

Live base: 609c66e825c3413b38ce05210dfb1ce72d47c14e. Tested isolated checkout: ae7895bf34f7786be3b8c69f327d152dfaf45524.
Only checkout HTML, cart, order creation and server gateway are included. Live config/CSP, design, admin status and reviews remain unchanged. Build refuses Preview to avoid connecting to production from a preview.

Before Production: backup, review and apply 01_prepare.sql (legacy RPC remains accessible); configure SUPABASE_URL and TURNSTILE_SECRET_KEY for production; verify the existing production Supabase secret; stage and verify build without alias assignment. After authorized cutover and successful smoke test, evaluate cached clients and execute 02_cutover.sql. Rollback: restore access using 03_rollback_access.sql before restoring deployment dpl_E28mkqrQYyvryLkfZqV1cUhWqtVf. No orders or receipts deleted. Admin cancellation/stock restore and scanner are separate releases; neither is included. Do not promote the isolated Preview directly.
