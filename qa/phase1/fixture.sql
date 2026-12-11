-- Only bootstrapped in a fresh in-memory PostgreSQL instance.
create role anon; create role authenticated; create role service_role bypassrls; create role supabase_auth_admin;
create schema auth; create schema storage; create schema private;
create table auth.audit_log_entries(id uuid primary key,created_at timestamptz,payload json);
create table auth.users(id uuid primary key,email text unique,email_confirmed_at timestamptz,deleted_at timestamptz,
  is_anonymous boolean default false,banned_until timestamptz,last_sign_in_at timestamptz);
create table auth.sessions(id uuid primary key,user_id uuid references auth.users,created_at timestamptz default now(),
  not_after timestamptz,aal text,factor_id uuid);
create table auth.refresh_tokens(id bigint primary key,session_id uuid references auth.sessions on delete cascade);
create table auth.mfa_factors(id uuid primary key,user_id uuid references auth.users,factor_type text,status text);
create table auth.mfa_amr_claims(session_id uuid references auth.sessions on delete cascade,authentication_method text,
  created_at timestamptz,updated_at timestamptz);
create function auth.jwt() returns jsonb language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
grant usage on schema auth,storage,private to authenticated,anon;
create table public.profiles(id uuid primary key,role text default 'customer',blocked boolean default false);
create table public.products(id bigint primary key,name text,price numeric,stock_quantity integer,updated_at timestamptz);
create table public.orders(id bigint primary key,user_id uuid,order_code text,customer_name text,customer_phone text,
  customer_email text,delivery text,address text,address_unknown boolean,gift_wrap boolean,total numeric,
  status text,created_at timestamptz default now(),stock_restored_at timestamptz);
create table public.order_items(id bigint primary key,order_id bigint references public.orders,product_id bigint,
  product_name text,qty integer,price numeric,customization jsonb);
create table storage.objects(name text,bucket_id text);
create function public.is_admin() returns boolean language sql stable as $$ select false $$;
create function private.is_admin_user() returns boolean language sql stable as $$ select false $$;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table storage.objects enable row level security;
grant select on public.orders,public.order_items,public.profiles,public.products,storage.objects to authenticated;
grant update(status) on public.orders to authenticated;
grant update(price,name) on public.products to authenticated;
create policy "orders own read" on public.orders for select using(user_id=auth.uid() or public.is_admin());
create policy "orders admin update" on public.orders for update using(public.is_admin());
create policy "profiles own read" on public.profiles for select using(id=auth.uid() or public.is_admin());
create policy "products read" on public.products for select using(true);
create policy "products admin update" on public.products for update using(public.is_admin());

create table public.reviews(id bigint primary key, status text not null);
alter table public.reviews enable row level security;
grant select on public.reviews to authenticated;
insert into public.reviews values (1,'pending');
