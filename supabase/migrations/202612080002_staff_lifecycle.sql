begin;
create function public.f1_staff_invite(p_name text,p_email text) returns text
language plpgsql security definer set search_path='' as $$
declare
  mail text:=lower(trim(p_email)); uid uuid; code text:=gen_random_uuid()::text||gen_random_uuid()::text;
  invitation uuid;
begin
  perform f1_staff.require('staff.create');
  if mail is null or length(mail)>254 or mail !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
     or length(trim(p_name)) not between 2 and 100 then raise exception 'INVALID_INVITATION'; end if;
  select id into uid from auth.users where lower(email)=mail and deleted_at is null and not coalesce(is_anonymous,false);
  if exists(select from f1_staff.accounts where user_id=uid and status<>'pending_activation') then raise exception 'ACCOUNT_EXISTS'; end if;
  if uid is not null then
    insert into f1_staff.accounts(user_id,full_name,role,status,created_by)
    values(uid,trim(p_name),'admin','pending_activation',auth.uid()) on conflict(user_id) do nothing;
  end if;
  insert into f1_staff.invitations(email,full_name,account_id,created_by,token_hash,expires_at)
  values(mail,trim(p_name),uid,auth.uid(),sha256(convert_to(code,'UTF8')),now()+interval '24 hours')
  on conflict(email) do update set full_name=excluded.full_name,account_id=excluded.account_id,
    created_by=excluded.created_by,token_hash=excluded.token_hash,expires_at=excluded.expires_at,consumed_at=null
  returning invite_id into invitation;
  perform f1_staff.event('staff.invite','invitation',invitation::text);
  return code;
end $$;

create function public.f1_staff_accept(p_token text) returns void
language plpgsql security definer set search_path='' as $$
declare i f1_staff.invitations; uid uuid:=auth.uid(); mail text;
begin
  select lower(u.email) into mail from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=uid and s.id::text=auth.jwt()->>'session_id' and (s.not_after is null or s.not_after>now())
      and u.email_confirmed_at is not null and u.deleted_at is null and not coalesce(u.is_anonymous,false)
      and coalesce(u.banned_until,'-infinity')<=now() and (auth.jwt()->>'exp')::bigint>extract(epoch from now());
  select * into i from f1_staff.invitations where email=mail and length(p_token)=72
    and token_hash=sha256(convert_to(p_token,'UTF8')) and consumed_at is null and expires_at>now()
    and (account_id is null or account_id=uid) for update;
  if not found or not exists(select from f1_staff.accounts where user_id=i.created_by and role='super_admin' and status='active')
    then raise exception 'INVALID_INVITATION' using errcode='42501'; end if;
  insert into f1_staff.accounts(user_id,full_name,role,status,created_by)
  values(uid,i.full_name,'admin','active',i.created_by) on conflict(user_id) do update
    set status='active',full_name=excluded.full_name where accounts.role='admin' and accounts.status='pending_activation';
  if not found then raise exception 'INVALID_INVITATION'; end if;
  update f1_staff.invitations set consumed_at=now(),account_id=uid where invite_id=i.invite_id;
  delete from auth.sessions where user_id=uid and id::text<>auth.jwt()->>'session_id';
  perform f1_staff.event('staff.activate','staff',uid::text,'pending_activation','active');
end $$;

create function public.f1_staff_manage(p_target uuid,p_operation text,p_reason text default null) returns void
language plpgsql security definer set search_path='' as $$
declare a f1_staff.accounts;
begin
  if p_operation not in ('disable','reactivate','revoke') or p_operation is null then raise exception 'INVALID_OPERATION'; end if;
  perform f1_staff.require(case when p_operation='revoke' then 'staff.sessions.revoke' else 'staff.disable' end);
  select * into a from f1_staff.accounts where user_id=p_target and role='admin' for update;
  if not found then raise exception 'STAFF_TARGET_UNAVAILABLE'; end if;
  if p_operation='disable' and a.status='active' then
    if coalesce(length(trim(p_reason)),0) not between 1 and 180 then raise exception 'REASON_REQUIRED'; end if;
    update f1_staff.accounts set status='disabled',disabled_at=now(),disabled_reason=trim(p_reason),sessions_after=clock_timestamp() where user_id=p_target;
  elsif p_operation='reactivate' and a.status='disabled' then
    update f1_staff.accounts set status='active',disabled_at=null,disabled_reason=null,sessions_after=clock_timestamp() where user_id=p_target;
  elsif p_operation='revoke' then
    update f1_staff.accounts set sessions_after=clock_timestamp() where user_id=p_target;
  else raise exception 'INVALID_TRANSITION'; end if;
  -- The project catalog has ON DELETE CASCADE from refresh_tokens.session_id.
  delete from auth.sessions where user_id=p_target;
  perform f1_staff.event('staff.'||p_operation,'staff',p_target::text,a.status,
    (select status from f1_staff.accounts where user_id=p_target));
end $$;

create function public.f1_staff_directory(p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform f1_staff.require('staff.read');
  return (select coalesce(jsonb_agg(to_jsonb(d) order by d.created_at desc,d.user_id),'[]'::jsonb) from
    (select a.user_id,a.full_name,u.email,a.role,a.status,a.created_at,u.last_sign_in_at from f1_staff.accounts a
     join auth.users u on u.id=a.user_id order by a.created_at desc,a.user_id offset greatest(p_offset,0) limit 30)d);
end $$;
create function public.f1_staff_log(p_before bigint default null,p_action text default null,p_actor uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform f1_staff.require('audit.read');
  return (select coalesce(jsonb_agg(to_jsonb(e) order by e.event_id desc),'[]'::jsonb) from
   (select * from f1_staff.events where (p_before is null or event_id<p_before)
    and (p_action is null or action=p_action) and (p_actor is null or actor=p_actor)
    order by event_id desc limit 30)e);
end $$;
-- GoTrue Custom Access Token hook. Owner must explicitly enable it in an isolated Auth instance first.
create function public.f1_staff_token_hook(event jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if exists(select from f1_staff.accounts where user_id=(event->>'user_id')::uuid and status='disabled') then
    return jsonb_build_object('error',jsonb_build_object('http_code',403,'message','Authentication unavailable'));
  end if;
  return jsonb_build_object('claims',event->'claims');
end $$;
revoke all on function public.f1_staff_token_hook(jsonb) from public,anon,authenticated,service_role;
-- GoTrue calls the hook as supabase_auth_admin; schema visibility does not grant table access.
grant usage on schema public to supabase_auth_admin;
grant execute on function public.f1_staff_token_hook(jsonb) to supabase_auth_admin;
revoke all on function public.f1_staff_invite(text,text),public.f1_staff_accept(text), public.f1_staff_manage(uuid,text,text),
 public.f1_staff_directory(integer), public.f1_staff_log(bigint,text,uuid) from public,anon,service_role;
grant execute on function public.f1_staff_invite(text,text),public.f1_staff_accept(text),public.f1_staff_manage(uuid,text,text),
 public.f1_staff_directory(integer),public.f1_staff_log(bigint,text,uuid) to authenticated;
commit;
