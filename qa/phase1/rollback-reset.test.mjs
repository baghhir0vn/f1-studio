import assert from 'node:assert/strict';
import net from 'node:net';
import {Client} from 'pg';
import {test} from 'node:test';

const url=new URL(process.env.DB_URL||'');
assert.ok(['127.0.0.1','localhost','::1','[::1]'].includes(url.hostname),
  'Rollback rehearsal must only inspect the local Supabase database.');
assert.ok(url.protocol==='postgres:'||url.protocol==='postgresql:');
const originalConnect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
  const first=args[0];
  const host=first&&typeof first==='object'?(first.host||first.hostname||'127.0.0.1'):
    typeof first==='number'?(args[1]||'127.0.0.1'):first;
  assert.ok(['127.0.0.1','localhost','::1','[::1]'].includes(String(host).toLowerCase()),
    'Rollback rehearsal blocked a non-local database connection.');
  return originalConnect.apply(this,args);
};

test('Supabase local reset restores the pre-cutover baseline after a cutover rehearsal',async()=>{
  const db=new Client({connectionString:url.href});
  await db.connect();
  try{
    const trigger=await db.query("select count(*)::int as count from pg_trigger where tgname='f1_product_guard' and not tgisinternal");
    assert.equal(trigger.rows[0].count,0,'The cutover-only product guard must be absent after local reset.');
    const legacyPolicy=await db.query("select count(*)::int as count from pg_policies where schemaname='public' and tablename='orders' and policyname='orders admin update'");
    assert.equal(legacyPolicy.rows[0].count,1,'The known synthetic pre-cutover policy must be restored.');
    const legacyFunction=await db.query("select pg_get_functiondef('public.admin_set_order_status(bigint,text)'::regprocedure) as source");
    assert.match(legacyFunction.rows[0].source,/IF NOT public\.is_admin\(\)/,
      'The synthetic baseline status RPC must be restored.');
    const admin=await db.query('select public.is_admin() as allowed');
    assert.equal(admin.rows[0].allowed,false,'The synthetic baseline authorization function must be restored.');
    const ownerRows=await db.query('select count(*)::int as count from f1_staff.accounts');
    assert.equal(ownerRows.rows[0].count,0,'Reset must clear every synthetic staff identity.');
  }finally{await db.end();}
});

