begin;
create schema f1_staff;
revoke all on schema f1_staff from public, anon, authenticated, service_role;

create table f1_staff.accounts (
  user_id uuid primary key references auth.users(id) on delete restrict,
  full_name text not null check (length(trim(full_name)) between 2 and 100),
  role text not null check (role in ('admin','super_admin')),
  status text not null check (status in ('pending_activation','active','disabled')),
  created_by uuid references f1_staff.accounts(user_id),
  created_at timestamptz not null default now(),
  role_changed_at timestamptz not null default now(),
  disabled_at timestamptz,
  disabled_reason text check (length(disabled_reason) between 1 and 180),
  sessions_after timestamptz not null default '-infinity',
  check ((status = 'disabled') = (disabled_at is not null and disabled_reason is not null))
);
create table f1_staff.ownership (
  singleton boolean primary key default true check (singleton),
  bootstrapped boolean not null default false,
  active_owners integer not null default 0
);
insert into f1_staff.ownership default values;
create table f1_staff.events (
  event_id bigint generated always as identity primary key,
  occurred_at timestamptz not null default clock_timestamp(),
  actor uuid, actor_role text, action text not null,
  resource text not null, resource_id text,
  before_state text, after_state text,
  request_id uuid not null default gen_random_uuid(),
  correlation_id bigint not null default txid_current(),
  outcome text not null default 'success' check(outcome in ('success','denied')),
  reason text
);
create index events_action_page on f1_staff.events(action,event_id desc);
create index events_actor_page on f1_staff.events(actor,event_id desc);
create table f1_staff.invitations (
  invite_id uuid primary key default gen_random_uuid(),
  email text not null unique,
  full_name text not null check(length(trim(full_name)) between 2 and 100),
  account_id uuid references auth.users(id),
  created_by uuid not null references f1_staff.accounts(user_id),
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz
);
alter table f1_staff.accounts enable row level security;
alter table f1_staff.ownership enable row level security;
alter table f1_staff.events enable row level security;
alter table f1_staff.invitations enable row level security;
revoke all on all tables in schema f1_staff from public,anon,authenticated,service_role;
revoke all on all sequences in schema f1_staff from public,anon,authenticated,service_role;

create function f1_staff.event(p_action text,p_resource text,p_id text,p_before text default null,p_after text default null)
returns void language sql volatile set search_path='' as $$
  insert into f1_staff.events(actor,actor_role,action,resource,resource_id,before_state,after_state)
  select auth.uid(),(select role from f1_staff.accounts where user_id=auth.uid()),p_action,p_resource,p_id,p_before,p_after;
$$;
create function f1_staff.refuse_change() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'HISTORY_IS_RETAINED' using errcode='42501'; end $$;
create trigger preserve_events before update or delete or truncate on f1_staff.events
for each statement execute function f1_staff.refuse_change();
create trigger preserve_staff before delete or truncate on f1_staff.accounts
for each statement execute function f1_staff.refuse_change();

create function f1_staff.account_guard() returns trigger language plpgsql set search_path='' as $$
declare
  was_owner boolean := false;
  is_owner boolean := new.role='super_admin' and new.status='active';
begin
  if tg_op='UPDATE' then
    was_owner := old.role='super_admin' and old.status='active';
    if new.user_id <> old.user_id then raise exception 'IDENTITY_IS_FIXED'; end if;
    if new.role<>old.role then
      new.role_changed_at:=clock_timestamp();
      new.sessions_after:=new.role_changed_at;
      delete from auth.sessions where user_id=new.user_id;
    end if;
  end if;
  if was_owner <> is_owner then
    -- Updating one row serializes simultaneous owner removals, including snapshot isolation.
    update f1_staff.ownership set active_owners=active_owners + case when is_owner then 1 else -1 end
    where singleton and (is_owner or active_owners>1);
    if not found then raise exception 'LAST_ACTIVE_OWNER'; end if;
  end if;
  return new;
end $$;
create trigger staff_guard before insert or update on f1_staff.accounts for each row execute function f1_staff.account_guard();

create function f1_staff.role_event() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if old.role is distinct from new.role then
    perform f1_staff.event('staff.role','staff',new.user_id::text,old.role,new.role);
  end if;
  return null;
end $$;
create trigger f1_role_event after update of role on f1_staff.accounts for each row execute function f1_staff.role_event();

create function f1_staff.bootstrap(p_owner uuid,p_name text) returns void language plpgsql set search_path='' as $$
begin
  if not exists(select from auth.users where id=p_owner and email_confirmed_at is not null
    and deleted_at is null and not coalesce(is_anonymous,false) and coalesce(banned_until,'-infinity')<=now()) then
    raise exception 'VERIFIED_OWNER_REQUIRED';
  end if;
  update f1_staff.ownership set bootstrapped=true where singleton and not bootstrapped;
  if not found then raise exception 'ALREADY_BOOTSTRAPPED'; end if;
  delete from auth.sessions where user_id=p_owner;
  insert into f1_staff.accounts(user_id,full_name,role,status,sessions_after)
    values(p_owner,trim(p_name),'super_admin','active',clock_timestamp());
  perform f1_staff.event('owner.bootstrap','staff',p_owner::text,null,'super_admin');
end $$;

create function f1_staff.registry() returns table(permission text,operational boolean,step_up boolean)
language sql immutable set search_path='' as $$ values
  ('orders.read',true,false),('orders.manage',true,false),('orders.quote',true,false),
  ('orders.update_status',true,false),('orders.cancel_unpaid',true,false),('order_files.read',true,false),
  ('payments.receipts.read',false,false),('payments.deposit.confirm',false,true),('payments.balance.confirm',false,true),
  ('orders.notifications',true,false),('profile.manage',true,false),('orders.cancel_paid',false,true),
  ('payments.refund.approve',false,true),('products.manage',false,true),('products.price.update',false,true),
  ('finance.read',false,false),('finance.analytics',false,false),('finance.export',false,true),
  ('staff.read',false,false),('staff.create',false,true),('staff.disable',false,true),('staff.sessions.revoke',false,true),
  ('settings.payment.update',false,true),('settings.manage',false,true),('audit.read',false,false),('security.summary.read',false,false)
$$;

create function f1_staff.session_context() returns table(role text,totp boolean,fresh boolean)
language sql stable security definer set search_path='' as $$
  select a.role, coalesce(m.verified,false), coalesce(m.recent,false)
  from f1_staff.accounts a join auth.users u on u.id=a.user_id
  join auth.sessions s on s.user_id=a.user_id and s.id::text=auth.jwt()->>'session_id'
  left join lateral (
    select true as verified,
      greatest(am.created_at,am.updated_at) between statement_timestamp()-interval '5 minutes' and statement_timestamp()
      and exists (
        select from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]'::jsonb)) proof
        where proof->>'method'='totp' and case when proof->>'timestamp' ~ '^[0-9]{1,12}$'
          then (proof->>'timestamp')::bigint between extract(epoch from statement_timestamp())-300 and extract(epoch from statement_timestamp())
          else false end
      ) as recent
    from auth.mfa_amr_claims am join auth.mfa_factors f on f.id=s.factor_id and f.user_id=u.id
    where am.session_id=s.id and am.authentication_method='totp' and f.factor_type='totp' and f.status='verified'
      and auth.jwt()->>'aal'='aal2' and s.aal::text='aal2'
    order by greatest(am.created_at,am.updated_at) desc limit 1
  ) m on true
  where a.user_id=auth.uid() and a.status='active' and u.deleted_at is null
    and coalesce(u.banned_until,'-infinity')<=now() and u.email_confirmed_at is not null
    and s.created_at>a.sessions_after and (s.not_after is null or s.not_after>now())
    and (auth.jwt()->>'exp')::bigint>extract(epoch from statement_timestamp())
    and not exists(select from public.profiles p where p.id=u.id and p.blocked is true);
$$;
create function f1_staff.allowed(p text) returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from f1_staff.registry() r cross join f1_staff.session_context() s
    where r.permission=p and ((s.role='admin' and r.operational) or (s.role='super_admin' and s.totp))
      and (not r.step_up or s.fresh))
$$;
create function f1_staff.require(p text) returns void language plpgsql set search_path='' as $$
begin
  if not f1_staff.allowed(p) then
    -- RAISE LOG survives the rejected transaction. Only server-defined action names reach this private helper.
    raise log 'F1_STAFF_DENIED action=% actor=% correlation=%',p,auth.uid(),txid_current();
    raise exception 'STAFF_AUTHORIZATION_REQUIRED' using errcode='42501';
  end if;
end $$;
create function public.f1_staff_context() returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce((select jsonb_build_object('role',s.role,'needsMfa',s.role='super_admin' and not s.totp,
    'permissions',coalesce((select jsonb_agg(r.permission order by r.permission) from f1_staff.registry() r
      where ((s.role='admin' and r.operational) or (s.role='super_admin' and s.totp)) and (not r.step_up or s.fresh)),'[]'::jsonb))
    from f1_staff.session_context() s),'{}'::jsonb)
$$;
revoke all on all functions in schema f1_staff from public,anon,authenticated,service_role;
revoke all on function public.f1_staff_context() from public,anon,service_role;
grant execute on function public.f1_staff_context() to authenticated;
commit;
