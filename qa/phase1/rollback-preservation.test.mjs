import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import {readFile} from 'node:fs/promises';
import {Client} from 'pg';
import {test} from 'node:test';

const url=new URL(process.env.DB_URL||'');
assert.ok(['127.0.0.1','localhost','::1','[::1]'].includes(url.hostname),
  'Rollback preservation rehearsal must only inspect the local Supabase database.');
assert.ok(url.protocol==='postgres:'||url.protocol==='postgresql:');
assert.ok(!process.env.SUPABASE_ACCESS_TOKEN&&!process.env.VERCEL_TOKEN&&!process.env.CLOUDFLARE_API_TOKEN,
  'No hosted deployment or production credentials may be present.');
const originalConnect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
  const first=args[0];
  const host=first&&typeof first==='object'?(first.host||first.hostname||'127.0.0.1'):
    typeof first==='number'?(args[1]||'127.0.0.1'):first;
  assert.ok(['127.0.0.1','localhost','::1','[::1]'].includes(String(host).toLowerCase()),
    'Rollback preservation rehearsal blocked a non-local database connection.');
  return originalConnect.apply(this,args);
};
const runbook=await readFile(new URL('../../docs/phase1-post-cutover-rollback.md',import.meta.url),'utf8');
const workflow=await readFile(new URL('../../.github/workflows/phase1-supabase-integration.yml',import.meta.url),'utf8');
assert.match(runbook,/application artifact rollback only/i);
assert.match(runbook,/Do not use `supabase db reset`/i);
assert.doesNotMatch(workflow,/supabase db reset/i,'The rollback rehearsal must never reset its database.');

async function fingerprint(db){
  const {rows}=await db.query(`
    select jsonb_build_object(
      'products',(select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]'::jsonb) from public.products p),
      'profiles',(select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]'::jsonb)
        from public.profiles p join auth.users u on u.id=p.id where u.email like '%@f1studio.invalid'),
      'orders',(select coalesce(jsonb_agg(to_jsonb(o) order by o.id),'[]'::jsonb)
        from public.orders o where o.customer_email='customer@f1studio.invalid'
          or o.user_id in (select id from auth.users where email like '%@f1studio.invalid')),
      'order_items',(select coalesce(jsonb_agg(to_jsonb(i) order by i.id),'[]'::jsonb)
        from public.order_items i join public.orders o on o.id=i.order_id
        where o.user_id in (select id from auth.users where email like '%@f1studio.invalid')),
      'staff_accounts',(select coalesce(jsonb_agg(to_jsonb(a) order by a.user_id),'[]'::jsonb)
        from f1_staff.accounts a join auth.users u on u.id=a.user_id where u.email like '%@f1studio.invalid'),
      'staff_events',(select coalesce(jsonb_agg(to_jsonb(e) order by e.event_id),'[]'::jsonb)
        from f1_staff.events e where e.actor in (select id from auth.users where email like '%@f1studio.invalid')),
      'ownership',(select to_jsonb(o) from f1_staff.ownership o where singleton)
    ) as state
  `);
  return crypto.createHash('sha256').update(JSON.stringify(rows[0].state)).digest('hex');
}

test('application-only post-cutover rollback preserves synthetic data and authorization state',async()=>{
  const db=new Client({connectionString:url.href});
  await db.connect();
  await db.query('begin read only');
  try{
    const trigger=await db.query("select count(*)::int as count from pg_trigger where tgname='f1_product_guard' and not tgisinternal");
    assert.equal(trigger.rows[0].count,1,'The forward cutover product guard must remain installed.');
    const legacyPolicy=await db.query("select count(*)::int as count from pg_policies where schemaname='public' and tablename='orders' and policyname='orders admin update'");
    assert.equal(legacyPolicy.rows[0].count,0,'The broad legacy order update policy must remain removed.');
    const legacyFunction=await db.query("select pg_get_functiondef('public.is_admin()'::regprocedure) as source");
    assert.match(legacyFunction.rows[0].source,/f1_staff\.allowed\('settings\.manage'\)/,
      'Application rollback must not restore the broad pre-cutover Admin authorization.');
    const actors=await db.query("select count(*)::int as count from auth.users where email like '%@f1studio.invalid'");
    assert.ok(actors.rows[0].count>=7,'Synthetic GoTrue actors must remain after cutover.');
    const orders=await db.query("select count(*)::int as count from public.orders where user_id in (select id from auth.users where email='customer@f1studio.invalid')");
    assert.ok(orders.rows[0].count>=2,'Synthetic checkout and realtime orders must remain after cutover.');
    const products=await db.query('select count(*)::int as count from public.products');
    assert.ok(products.rows[0].count>=2,'The synthetic catalog must remain available.');

    const before=await fingerprint(db);
    // Model the app reconnecting against the unchanged forward schema after an artifact switch.
    await db.query("select set_config('application_name','phase1-app-rollback-read-only-reconnect',false)");
    const schema=await db.query("select f1_staff.allowed('orders.read') as read_gate, f1_staff.allowed('settings.manage') as write_gate");
    assert.equal(schema.rows[0].read_gate,false,'The database owner connection must not impersonate staff.');
    assert.equal(schema.rows[0].write_gate,false,'The database owner connection must not impersonate a fresh-MFA writer.');
    const after=await fingerprint(db);
    assert.equal(after,before,'Synthetic database fingerprint changed across the app-only rollback boundary.');
  }finally{
    await db.query('rollback').catch(()=>{});
    await db.end();
  }
});
