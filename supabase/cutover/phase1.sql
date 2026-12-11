-- Operator-run only, after explicit mappings, MFA enrollment, hook and recovery rehearsal.
begin;
do $guard$
begin
  if not exists(select from f1_staff.accounts a join auth.mfa_factors f on f.user_id=a.user_id
    where a.role='super_admin' and a.status='active' and f.factor_type='totp' and f.status='verified') then
    raise exception 'ENROLLED_OWNER_REQUIRED'; end if;
  if exists(select from public.profiles p where p.role='admin' and not exists(
    select from f1_staff.accounts a where a.user_id=p.id)) then raise exception 'UNMAPPED_LEGACY_ADMIN'; end if;
  if trim(replace((select prosrc from pg_proc where oid='public.admin_set_order_status(bigint,text)'::regprocedure),chr(13),'')) <> trim($original$
DECLARE
  target public.orders%ROWTYPE;
  next_status text := lower(trim(COALESCE(p_status,'')));
  item_record record;
  restored_now boolean := false;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'ADMIN_REQUIRED';
  END IF;

  IF p_order_id IS NULL OR p_order_id <= 0
     OR next_status NOT IN ('pending_confirmation','confirmed','preparing','ready','shipped','completed','cancelled') THEN
    RAISE EXCEPTION 'INVALID_ORDER';
  END IF;

  SELECT *
  INTO target
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  IF target.status = next_status THEN
    RETURN jsonb_build_object(
      'id', target.id,
      'status', target.status,
      'stock_restored', (target.stock_restored_at IS NOT NULL)
    );
  END IF;

  IF target.status IN ('cancelled','completed') THEN
    RAISE EXCEPTION 'ORDER_STATUS_TERMINAL';
  END IF;

  IF next_status = 'cancelled' AND target.stock_restored_at IS NULL THEN
    FOR item_record IN
      SELECT oi.product_id, SUM(oi.qty)::integer AS qty
      FROM public.order_items AS oi
      WHERE oi.order_id = target.id
      GROUP BY oi.product_id
      ORDER BY oi.product_id
    LOOP
      UPDATE public.products
      SET stock_quantity = stock_quantity + item_record.qty,
          updated_at = clock_timestamp()
      WHERE id = item_record.product_id
        AND stock_quantity IS NOT NULL;
    END LOOP;

    restored_now := true;

    UPDATE public.orders
    SET status = 'cancelled',
        stock_restored_at = clock_timestamp()
    WHERE id = target.id;
  ELSIF next_status = 'cancelled' THEN
    UPDATE public.orders
    SET status = 'cancelled'
    WHERE id = target.id;
  ELSE
    UPDATE public.orders
    SET status = next_status
    WHERE id = target.id;
  END IF;

  RETURN jsonb_build_object(
    'id', target.id,
    'status', next_status,
    'stock_restored', restored_now OR target.stock_restored_at IS NOT NULL
  );
END;
$original$)
    then raise exception 'ORDER_STATUS_IMPLEMENTATION_DRIFT'; end if;
end $guard$;

-- Broad legacy admin paths (catalog, profiles, settings, exports) remain owner-only.
-- Dedicated SELECT policies for the owner dashboard. Write policies still call
-- is_admin()/is_admin_user(), which independently require a recent TOTP.
create function f1_staff.can_read_business() returns boolean
language sql stable security definer set search_path='' as $$
  select f1_staff.allowed('finance.read')
$$;
revoke all on function f1_staff.can_read_business() from public,anon,service_role;
grant execute on function f1_staff.can_read_business() to authenticated;
create policy f1_business_read on public.products for select to authenticated using ((select f1_staff.can_read_business()));
create policy f1_business_read on public.orders for select to authenticated using ((select f1_staff.can_read_business()));
create policy f1_business_read on public.order_items for select to authenticated using ((select f1_staff.can_read_business()));
create policy f1_business_read on public.profiles for select to authenticated using ((select f1_staff.can_read_business()));
create policy f1_business_read on public.reviews for select to authenticated using ((select f1_staff.can_read_business()));

create or replace function public.is_admin() returns boolean language sql stable security definer set search_path='' as $$
 select f1_staff.allowed('settings.manage')
$$;
create or replace function private.is_admin_user() returns boolean language sql stable security definer set search_path='' as $$
 select f1_staff.allowed('settings.manage')
$$;
create or replace function public.admin_set_order_status(p_order_id bigint,p_status text)
returns jsonb language plpgsql security definer set search_path='' as $status$
DECLARE
  target public.orders%ROWTYPE;
  next_status text := lower(trim(COALESCE(p_status,'')));
  item_record record;
  restored_now boolean := false;
BEGIN
  PERFORM f1_staff.require(CASE WHEN next_status='cancelled' THEN 'orders.cancel_paid' ELSE 'orders.update_status' END);

  IF p_order_id IS NULL OR p_order_id <= 0
     OR next_status NOT IN ('pending_confirmation','confirmed','preparing','ready','shipped','completed','cancelled') THEN
    RAISE EXCEPTION 'INVALID_ORDER';
  END IF;

  SELECT *
  INTO target
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  IF target.status = next_status THEN
    RETURN jsonb_build_object(
      'id', target.id,
      'status', target.status,
      'stock_restored', (target.stock_restored_at IS NOT NULL)
    );
  END IF;

  IF target.status IN ('cancelled','completed') THEN
    RAISE EXCEPTION 'ORDER_STATUS_TERMINAL';
  END IF;

  IF next_status = 'cancelled' AND target.stock_restored_at IS NULL THEN
    FOR item_record IN
      SELECT oi.product_id, SUM(oi.qty)::integer AS qty
      FROM public.order_items AS oi
      WHERE oi.order_id = target.id
      GROUP BY oi.product_id
      ORDER BY oi.product_id
    LOOP
      UPDATE public.products
      SET stock_quantity = stock_quantity + item_record.qty,
          updated_at = clock_timestamp()
      WHERE id = item_record.product_id
        AND stock_quantity IS NOT NULL;
    END LOOP;

    restored_now := true;

    UPDATE public.orders
    SET status = 'cancelled',
        stock_restored_at = clock_timestamp()
    WHERE id = target.id;
  ELSIF next_status = 'cancelled' THEN
    UPDATE public.orders
    SET status = 'cancelled'
    WHERE id = target.id;
  ELSE
    UPDATE public.orders
    SET status = next_status
    WHERE id = target.id;
  END IF;

  RETURN jsonb_build_object(
    'id', target.id,
    'status', next_status,
    'stock_restored', restored_now OR target.stock_restored_at IS NOT NULL
  );
END;
$status$;
revoke all on function public.admin_set_order_status(bigint,text) from public,anon;
grant execute on function public.admin_set_order_status(bigint,text) to authenticated;

-- Force status transitions through the existing inventory-aware RPC, even for the owner.
drop policy "orders admin update" on public.orders;

create function public.f1_work_orders(p_before bigint default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform f1_staff.require('orders.read');
 return (select coalesce(jsonb_agg(to_jsonb(r) order by r.id desc),'[]'::jsonb) from
   (select o.id,o.order_code,o.user_id,o.customer_name,o.customer_phone,o.customer_email,o.delivery,
     o.address,o.address_unknown,o.gift_wrap,o.total,o.status,o.created_at,
     (select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'product_id',i.product_id,'product_name',i.product_name,
         'qty',i.qty,'price',i.price,'customization',i.customization) order by i.id),'[]'::jsonb)
      from public.order_items i where i.order_id=o.id) as order_items
    from public.orders o where p_before is null or o.id<p_before order by o.id desc limit 25)r);
end $$;
create function public.f1_work_counts() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 perform f1_staff.require('orders.read');
 return (select coalesce(jsonb_object_agg(status,n),'{}'::jsonb) from
    (select status,count(*) n from public.orders where status in ('pending_confirmation','confirmed','preparing','ready') group by status)t);
end $$;
create function f1_staff.can_read_design(path text) returns boolean language sql stable security definer set search_path='' as $$
 select f1_staff.allowed('order_files.read') and exists(select from public.order_items i join public.orders o on o.id=i.order_id
   where split_part(path,'/',1)='orders' and split_part(path,'/',2)=o.user_id::text
     and (i.customization->>'imagePath'=path or (i.customization->'uploads') @> jsonb_build_array(jsonb_build_object('path',path))))
$$;
grant usage on schema f1_staff to authenticated;
revoke all on function f1_staff.can_read_design(text) from public,anon,service_role;
grant execute on function f1_staff.can_read_design(text) to authenticated;
create policy f1_staff_order_files on storage.objects for select to authenticated
using(bucket_id='customer-designs' and f1_staff.can_read_design(name));
revoke all on function public.f1_work_orders(bigint), public.f1_work_counts() from public,anon,service_role;
grant execute on function public.f1_work_orders(bigint), public.f1_work_counts() to authenticated;

create function f1_staff.audit_business_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='orders' then
   if old.status is distinct from new.status then perform f1_staff.event('orders.status','order',new.id::text,old.status,new.status); end if;
 elsif tg_op='INSERT' then perform f1_staff.event('products.create','product',new.id::text);
 elsif tg_op='DELETE' then perform f1_staff.event('products.delete','product',old.id::text);
 elsif old.price is distinct from new.price then perform f1_staff.event('products.price','product',new.id::text,old.price::text,new.price::text);
 elsif auth.uid() is not null and f1_staff.allowed('products.manage') then perform f1_staff.event('products.update','product',new.id::text);
 end if;
 return null;
end $$;
revoke all on function f1_staff.audit_business_change() from public,anon,authenticated,service_role;
-- Legacy catalog RLS checks owner access. Enforce the narrower, fresh-MFA
-- permission at the row boundary as well. Inventory-only changes are needed by
-- the existing order-cancellation RPC and remain protected by its own check.
create function f1_staff.guard_product_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' or tg_op='DELETE' then
   perform f1_staff.require('products.manage');
 elsif old.price is distinct from new.price then
   perform f1_staff.require('products.price.update');
 elsif old.stock_quantity is distinct from new.stock_quantity
    and (to_jsonb(old)-'stock_quantity'-'updated_at') = (to_jsonb(new)-'stock_quantity'-'updated_at') then
   null;
 else
   perform f1_staff.require('products.manage');
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
revoke all on function f1_staff.guard_product_change() from public,anon,authenticated,service_role;
create trigger f1_product_guard before insert or update or delete on public.products
for each row execute function f1_staff.guard_product_change();
-- Existing customer administration paths must not disable or reclassify staff profiles.
create function f1_staff.guard_profile() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from f1_staff.accounts where user_id=old.id)
    and (old.blocked is distinct from new.blocked or old.role is distinct from new.role) then
    raise exception 'USE_STAFF_MANAGEMENT' using errcode='42501';
 end if;
 return new;
end $$;
revoke all on function f1_staff.guard_profile() from public,anon,authenticated,service_role;
create trigger f1_staff_profile_guard before update of role,blocked on public.profiles for each row execute function f1_staff.guard_profile();
create trigger f1_order_event after update of status on public.orders for each row execute function f1_staff.audit_business_change();
create trigger f1_product_event after insert or update or delete on public.products for each row execute function f1_staff.audit_business_change();
notify pgrst, 'reload schema';
commit;

