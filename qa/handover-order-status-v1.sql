-- Test first. Do not apply to production before review and legacy reconciliation.
ALTER TABLE public.order_items ADD COLUMN reserved_stock_qty integer;
ALTER TABLE public.order_items ADD CONSTRAINT order_items_reserved_stock_qty_check
CHECK (reserved_stock_qty IS NULL OR (reserved_stock_qty >= 0 AND reserved_stock_qty <= qty));
CREATE FUNCTION private.capture_order_stock_reservation_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $fn$
DECLARE tracked boolean;
BEGIN
  SELECT p.stock_quantity IS NOT NULL INTO tracked FROM public.products p WHERE p.id=NEW.product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCT_NOT_FOUND'; END IF;
  NEW.reserved_stock_qty := CASE WHEN tracked THEN NEW.qty ELSE 0 END;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION private.capture_order_stock_reservation_v1() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER capture_order_stock_reservation_v1 BEFORE INSERT ON public.order_items
FOR EACH ROW EXECUTE FUNCTION private.capture_order_stock_reservation_v1();

CREATE FUNCTION public.admin_set_order_status_v1(p_order_id bigint,p_status text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE target public.orders%ROWTYPE; item record; current_stock integer;
  flow text[] := ARRAY['pending_confirmation','confirmed','preparing','ready','shipped','completed'];
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
  IF p_order_id IS NULL OR p_order_id<=0 OR p_status IS NULL
     OR NOT (p_status=ANY(flow) OR p_status='cancelled') THEN RAISE EXCEPTION 'INVALID_ORDER'; END IF;
  SELECT * INTO target FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND'; END IF;
  IF target.status=p_status THEN
    RETURN jsonb_build_object('id',target.id,'status',target.status,'stock_restored',target.stock_restored_at IS NOT NULL);
  END IF;
  IF target.status IN ('cancelled','completed') THEN RAISE EXCEPTION 'ORDER_STATUS_TERMINAL'; END IF;
  IF p_status<>'cancelled' AND array_position(flow,p_status)<=array_position(flow,target.status)
    THEN RAISE EXCEPTION 'ORDER_STATUS_BACKWARD'; END IF;
  IF p_status='cancelled' THEN
    IF target.stock_restored_at IS NULL THEN
      IF NOT EXISTS(SELECT 1 FROM public.order_items WHERE order_id=target.id)
         OR EXISTS(SELECT 1 FROM public.order_items WHERE order_id=target.id AND reserved_stock_qty IS NULL)
        THEN RAISE EXCEPTION 'LEGACY_STOCK_REVIEW_REQUIRED'; END IF;
      FOR item IN SELECT product_id,sum(reserved_stock_qty)::bigint AS qty FROM public.order_items
        WHERE order_id=target.id GROUP BY product_id HAVING sum(reserved_stock_qty)>0 ORDER BY product_id
      LOOP
        SELECT stock_quantity INTO current_stock FROM public.products WHERE id=item.product_id FOR UPDATE;
        IF NOT FOUND OR current_stock IS NULL THEN RAISE EXCEPTION 'STOCK_REVIEW_REQUIRED'; END IF;
        UPDATE public.products SET stock_quantity=stock_quantity+item.qty,updated_at=clock_timestamp() WHERE id=item.product_id;
      END LOOP;
      UPDATE public.orders SET status=p_status,stock_restored_at=clock_timestamp() WHERE id=target.id RETURNING * INTO target;
    ELSE
      UPDATE public.orders SET status=p_status WHERE id=target.id RETURNING * INTO target;
    END IF;
  ELSE
    UPDATE public.orders SET status=p_status WHERE id=target.id RETURNING * INTO target;
  END IF;
  RETURN jsonb_build_object('id',target.id,'status',target.status,'stock_restored',target.stock_restored_at IS NOT NULL);
END;
$fn$;
REVOKE ALL ON FUNCTION public.admin_set_order_status_v1(bigint,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_order_status_v1(bigint,text) TO authenticated;
