-- DRAFT ONLY. Execute only after verified frontend cutover, accounting for cached clients.
BEGIN;
SET LOCAL lock_timeout = '3s';
REVOKE EXECUTE ON FUNCTION public.create_order(jsonb,text,text,text,text,text,boolean,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order(jsonb,text,text,text,text,text,boolean,boolean) TO service_role;
COMMIT;
