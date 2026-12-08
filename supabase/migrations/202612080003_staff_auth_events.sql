begin;
-- Supabase Auth owns this table. Install in an isolated Auth instance first.
-- Copy a closed set of event labels only. Never copy provider payloads or IPs.
create function f1_staff.capture_auth_event() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  person uuid; staff_role text; verb text:=new.payload->>'action';
  label text:=case verb when 'login' then 'auth.login' when 'logout' then 'auth.logout'
    when 'mfa_factor_enrolled' then 'mfa.enroll' when 'mfa_factor_verified' then 'mfa.verify'
    when 'mfa_factor_unenrolled' then 'mfa.remove' when 'login_failed' then 'auth.login_denied' end;
begin
  if label is null then return new; end if;
  if (new.payload->>'actor_id') ~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then
    person:=(new.payload->>'actor_id')::uuid;
  end if;
  select role into staff_role from f1_staff.accounts where user_id=person;
  if staff_role is not null then
    insert into f1_staff.events(actor,actor_role,action,resource,resource_id,occurred_at,outcome)
    values(person,staff_role,label,'auth',new.id::text,coalesce(new.created_at,now()),case when verb='login_failed' then 'denied' else 'success' end);
  end if;
  return new;
end $$;
revoke all on function f1_staff.capture_auth_event() from public,anon,authenticated,service_role;
create trigger f1_staff_auth_event after insert on auth.audit_log_entries for each row execute function f1_staff.capture_auth_event();
commit;
