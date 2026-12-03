-- DRAFT ONLY. Restore legacy checkout access BEFORE restoring previous website deployment.
-- Keep orders and idempotency receipts.
BEGIN;
GRANT EXECUTE ON FUNCTION public.create_order(jsonb,text,text,text,text,text,boolean,boolean) TO anon, authenticated;
COMMIT;
