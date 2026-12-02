-- Handover stage 3: apply only to the isolated test project first.
-- Existing gateway, CAPTCHA, RLS, and direct-RPC restrictions are unchanged.
CREATE TABLE private.checkout_idempotency_v1 (
    request_id uuid PRIMARY KEY,
    payload_digest bytea NOT NULL,
    verified_user_id uuid,
    receipt jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.checkout_idempotency_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.checkout_idempotency_v1 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON private.checkout_idempotency_v1 TO service_role;
GRANT USAGE ON SCHEMA private TO service_role;
CREATE FUNCTION public.create_order_idempotent_v1(
    p_request_id uuid, p_items jsonb, p_customer_name text, p_customer_phone text,
    p_customer_email text, p_delivery text, p_address text,
    p_address_unknown boolean, p_gift_wrap boolean,
    p_verified_user_id uuid, p_verified_ip text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE
    digest_value bytea;
    prior private.checkout_idempotency_v1%ROWTYPE;
    result jsonb;
    safe_receipt jsonb;
BEGIN
    IF p_request_id IS NULL OR p_request_id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR p_verified_ip IS NULL OR length(p_verified_ip)>45 OR p_verified_ip !~ '^[0-9a-fA-F:.]+$'
       OR p_items IS NULL OR pg_column_size(p_items)>524288 THEN
        RAISE EXCEPTION 'INVALID_ORDER_REQUEST';
    END IF;
    digest_value := pg_catalog.sha256(pg_catalog.convert_to(jsonb_build_array(
        p_items,p_customer_name,p_customer_phone,p_customer_email,p_delivery,p_address,
        p_address_unknown,p_gift_wrap,p_verified_user_id
    )::text,'UTF8'));
    INSERT INTO private.checkout_idempotency_v1(request_id,payload_digest,verified_user_id)
        VALUES(p_request_id,digest_value,p_verified_user_id)
        ON CONFLICT (request_id) DO NOTHING;
    SELECT * INTO STRICT prior FROM private.checkout_idempotency_v1
        WHERE request_id=p_request_id FOR UPDATE;
    IF prior.verified_user_id IS DISTINCT FROM p_verified_user_id
       OR prior.payload_digest IS DISTINCT FROM digest_value THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';
    END IF;
    IF prior.receipt IS NOT NULL THEN RETURN prior.receipt; END IF;
    result := public.create_order_gateway(
        p_items,p_customer_name,p_customer_phone,p_customer_email,p_delivery,p_address,
        p_address_unknown,p_gift_wrap,p_verified_user_id,p_verified_ip
    );
    IF result->'order'->>'order_code' IS NULL OR result->'order'->>'total' IS NULL THEN
        RAISE EXCEPTION 'ORDER_RESPONSE_INVALID';
    END IF;
    safe_receipt := jsonb_build_object('order',jsonb_build_object(
        'order_code',result->'order'->>'order_code',
        'status',result->'order'->>'status',
        'total',result->'order'->'total'));
    UPDATE private.checkout_idempotency_v1 SET receipt=safe_receipt WHERE request_id=p_request_id;
    RETURN safe_receipt;
END;
$fn$;
REVOKE ALL ON FUNCTION public.create_order_idempotent_v1(uuid,jsonb,text,text,text,text,text,boolean,boolean,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_order_idempotent_v1(uuid,jsonb,text,text,text,text,text,boolean,boolean,uuid,text) TO service_role;
