import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import {readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';

const loopbackHosts=new Set(['127.0.0.1','::1','[::1]','localhost']);
function assertLoopbackHost(host){
  assert.ok(loopbackHosts.has(String(host||'').toLowerCase()),'CI network guard blocked non-loopback host: '+String(host));
}
function assertLocalUrl(value){
  const url=new URL(String(value));
  assert.ok(url.protocol==='http:'||url.protocol==='https:'||url.protocol==='ws:'||url.protocol==='wss:'||
    url.protocol==='postgres:'||url.protocol==='postgresql:',
    'Unexpected protocol for an isolated integration test.');
  assertLoopbackHost(url.hostname);
  assert.ok(!url.hostname.endsWith('.supabase.co')&&!url.hostname.endsWith('.vercel.app'),
    'Hosted service URLs are forbidden in the test process.');
  return url;
}

const originalFetch=globalThis.fetch;
globalThis.fetch=async function(input,init){
  const target=input instanceof Request?input.url:String(input);
  assertLocalUrl(target);
  return originalFetch(input,init);
};
const originalSocketConnect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
  const first=args[0];
  const host=first&&typeof first==='object'?(first.host||first.hostname||'127.0.0.1'):
    typeof first==='number'?(args[1]||'127.0.0.1'):first;
  assertLoopbackHost(host);
  return originalSocketConnect.apply(this,args);
};
if(globalThis.WebSocket){
  const NativeWebSocket=globalThis.WebSocket;
  globalThis.WebSocket=class LocalOnlyWebSocket extends NativeWebSocket{
    constructor(url,protocols){
      assertLocalUrl(url);
      if(protocols===undefined) super(url);
      else super(url,protocols);
    }
  };
}

const {createClient}=await import('@supabase/supabase-js');
const {Client}=await import('pg');
const qaDir=dirname(fileURLToPath(import.meta.url));
const cutoverSql=await readFile(join(qaDir,'../../supabase/cutover/phase1.sql'),'utf8');
const localUrl=assertLocalUrl(process.env.SUPABASE_URL||process.env.API_URL||'');
const databaseUrl=assertLocalUrl(process.env.DB_URL||'');
assert.equal(localUrl.protocol,'http:','Supabase API must be local plain HTTP in this disposable test stack.');
const anonKey=process.env.ANON_KEY;
const serviceRoleKey=process.env.SUPABASE_SERVICE_ROLE_KEY||process.env.SERVICE_ROLE_KEY;
assert.ok(anonKey&&serviceRoleKey,'Local Supabase CLI keys are required.');
assert.ok(!process.env.SUPABASE_ACCESS_TOKEN&&!process.env.VERCEL_TOKEN&&!process.env.CLOUDFLARE_API_TOKEN,
  'No hosted project or deployment credentials may be present.');

const db=new Client({connectionString:databaseUrl.href});
await db.connect();
const service=createClient(localUrl.href,serviceRoleKey,{auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false}});
const anon=createClient(localUrl.href,anonKey,{auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false}});
const password=crypto.randomBytes(24).toString('base64url')+'aA1!';
const users={};
const clients={};
const createdChannels=[];
let legacyCompatibilityOrderId=null;
let ownerTotpSecret='';
let ownerFactorId='';

function clientFor(user){
  const client=createClient(localUrl.href,anonKey,{auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false}});
  clients[user.id]=client;
  return client;
}
async function createSyntheticUser(name){
  const {data,error}=await service.auth.admin.createUser({
    email:name+'@f1studio.invalid',password,email_confirm:true,user_metadata:{purpose:'isolated-phase1-ci'}
  });
  assert.ifError(error);
  assert.ok(data.user?.id,'GoTrue must create the synthetic user.');
  users[name]=data.user;
  await db.query('insert into public.profiles(id,role) values($1,$2)',[data.user.id,name==='legacy'?'admin':name==='worker'||name==='disabled'?'admin':'customer']);
  return data.user;
}
async function signIn(name){
  const client=clientFor(users[name]);
  const {data,error}=await client.auth.signInWithPassword({email:users[name].email,password});
  assert.ifError(error);
  assert.ok(data.session?.access_token,'GoTrue must issue a test-only session.');
  return client;
}
function totp(secret){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits=0,value=0;
  const bytes=[];
  for(const character of secret.toUpperCase().replace(/=+$/,'')){
    const index=alphabet.indexOf(character);
    assert.notEqual(index,-1,'GoTrue returned an invalid Base32 TOTP secret.');
    value=(value<<5)|index;bits+=5;
    if(bits>=8){bits-=8;bytes.push((value>>bits)&255);}
  }
  const key=Buffer.from(bytes);
  const counter=Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=crypto.createHmac('sha1',key).update(counter).digest();
  const offset=digest[digest.length-1]&15;
  const code=(digest.readUInt32BE(offset)&0x7fffffff)%1000000;
  return String(code).padStart(6,'0');
}
async function verifyOwnerTotp(owner){
  const enrolled=await owner.auth.mfa.enroll({factorType:'totp',friendlyName:'Synthetic Phase 1 CI'});
  assert.ifError(enrolled.error);
  const factorId=enrolled.data.id;
  const secret=enrolled.data.totp?.secret;
  assert.ok(factorId&&secret,'GoTrue must enroll a TOTP factor.');
  const challenge=await owner.auth.mfa.challenge({factorId});
  assert.ifError(challenge.error);
  const verified=await owner.auth.mfa.verify({factorId,challengeId:challenge.data.id,code:totp(secret)});
  assert.ifError(verified.error);
  const current=await owner.auth.getSession();
  assert.ifError(current.error);
  assert.equal(current.data.session?.user?.id,users.owner.id);
  assert.ok(current.data.session?.access_token,'TOTP verification must leave an AAL2 session on the client.');
  const claims=JSON.parse(Buffer.from(current.data.session.access_token.split('.')[1],'base64url').toString('utf8'));
  assert.equal(claims.aal,'aal2','The verified TOTP session must carry AAL2 assurance.');
  return {factorId,secret};
}
async function createOrder(client,items){
  const result=await client.rpc('create_order',{
    p_items:items,p_customer_name:'CI Synthetic Customer',p_customer_phone:'+994501234567',
    p_customer_email:'customer@f1studio.invalid',p_delivery:'pickup',p_address:'',p_address_unknown:false,p_gift_wrap:false
  });
  return result;
}
function subscribe(client,name,filter,receive){
  return new Promise((resolve,reject)=>{
    let subscribed=false;
    let changesReady=false;
    let settled=false;
    const timer=setTimeout(()=>{
      settled=true;
      reject(new Error('Realtime subscription did not confirm postgres_changes readiness.'));
    },12000);
    const channel=client.channel(name)
      .on('system','*',payload=>{
        if(payload?.extension==='postgres_changes'&&payload?.status==='ok'){
          changesReady=true;
          if(subscribed&&!settled){settled=true;clearTimeout(timer);resolve(channel);}
        }
      })
      .on('postgres_changes',{
        event:'INSERT',schema:'public',table:'orders',...(filter?{filter}:{})
      },receive);
    createdChannels.push(channel);
    channel.subscribe(status=>{
      if(status==='SUBSCRIBED'){
        subscribed=true;
        if(changesReady&&!settled){settled=true;clearTimeout(timer);resolve(channel);}
      }
      if(status==='CHANNEL_ERROR'||status==='TIMED_OUT'){
        if(!settled){settled=true;clearTimeout(timer);reject(new Error('Realtime subscription failed: '+status));}
      }
    });
  });
}
async function waitFor(predicate,timeoutMs=12000){
  const stop=Date.now()+timeoutMs;
  while(Date.now()<stop){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,100));}
  throw new Error('Timed out waiting for an isolated Realtime event.');
}
async function runConcurrentOwnerRemoval(ownerId,secondOwnerId){
  const first=new Client({connectionString:databaseUrl.href});
  const second=new Client({connectionString:databaseUrl.href});
  await Promise.all([first.connect(),second.connect()]);
  const connections=[first,second];
  try{
    await Promise.all(connections.map(connection=>connection.query('begin')));
    const sql="update f1_staff.accounts set status='disabled',disabled_at=clock_timestamp(),disabled_reason='synthetic CI concurrency test' where user_id=$1";
    const results=connections.map((connection,index)=>connection.query(sql,[index===0?ownerId:secondOwnerId])
      .then(()=>({index,ok:true}),error=>({index,ok:false,error})));
    const winner=await Promise.race(results);
    assert.equal(winner.ok,true,'One serialized owner removal should commit before the last-owner guard blocks the other.');
    await connections[winner.index].query('commit');
    const other=await results[1-winner.index];
    if(other.ok) await connections[other.index].query('commit');
    else await connections[other.index].query('rollback');
    assert.equal(other.ok,false,'Concurrent removal must not disable both active owners.');
    assert.match(other.error.message,/LAST_ACTIVE_OWNER/);
  }catch(error){
    await Promise.all(connections.map(connection=>connection.query('rollback').catch(()=>{})));
    throw error;
  }finally{await Promise.all(connections.map(connection=>connection.end()));}
  const remaining=await db.query("select count(*)::int as count from f1_staff.accounts where role='super_admin' and status='active'");
  assert.equal(remaining.rows[0].count,1);
}

test('real isolated Supabase Phase 1 integrations and commerce regressions',async suite=>{
  let setupPassed=false;
  let cutoverPassed=false;
  let accessPassed=false;
  let commercePassed=false;
  let storagePassed=false;
  let sessionPassed=false;
  try{
    await suite.test('the local stack has no hosted target and GoTrue creates synthetic actors',async()=>{
      for(const name of ['owner','worker','disabled','legacy','customer','outsider','second-owner']) await createSyntheticUser(name);
      await db.query("select f1_staff.bootstrap($1,'CI Synthetic Owner')",[users.owner.id]);
      await db.query("insert into f1_staff.accounts(user_id,full_name,role,status) values($1,'CI Synthetic Admin','admin','active')",[users.worker.id]);
      await db.query("insert into f1_staff.accounts(user_id,full_name,role,status,disabled_at,disabled_reason) values($1,'CI Disabled Admin','admin','disabled',now(),'CI disabled fixture')",[users.disabled.id]);
      await db.query("insert into f1_staff.accounts(user_id,full_name,role,status) values($1,'CI Concurrent Owner','super_admin','active')",[users['second-owner'].id]);
      await db.query("select setval(pg_get_serial_sequence('public.products','id'),2,true)");
      const login=await signIn('owner');
      const factor=await verifyOwnerTotp(login);
      assert.ok(factor.factorId&&factor.secret);
      ownerTotpSecret=factor.secret;
      ownerFactorId=factor.factorId;
      clients.owner=login;
      await assert.rejects(signIn('disabled'),/403|access token|hook|Authentication/i,
        'A disabled synthetic staff user must be rejected by the configured Auth Hook.');
      setupPassed=true;
    });
    if(!setupPassed)return;

    await suite.test('legacy Production direct UPDATE and candidate RPC work before cutover',async()=>{
      const legacy=await signIn('legacy');
      clients.legacy=legacy;
      const inserted=await db.query(
        "insert into public.orders(order_code,user_id,customer_name,customer_phone,delivery,total,status) values($1,$2,'CI Legacy Compatibility','+994501234567','pickup',0,'pending_confirmation') returning id",
        ['F1-CI-ARTIFACT-'+Date.now(),users.customer.id]
      );
      legacyCompatibilityOrderId=Number(inserted.rows[0].id);
      const oldArtifactWrite=await legacy.from('orders').update({status:'confirmed'})
        .eq('id',legacyCompatibilityOrderId).select('id,status').single();
      assert.ifError(oldArtifactWrite.error);
      assert.equal(oldArtifactWrite.data.status,'confirmed',
        'The pinned Production artifact direct UPDATE must work before policy cutover.');
      const newArtifactWrite=await legacy.rpc('admin_set_order_status',{
        p_order_id:legacyCompatibilityOrderId,p_status:'preparing'
      });
      assert.ifError(newArtifactWrite.error);
      assert.equal(newArtifactWrite.data.status,'preparing',
        'The candidate RPC path must work against the synthetic expected legacy function before cutover.');
    });

    await suite.test('cutover fails closed until each legacy Admin is explicitly mapped',async()=>{
      await assert.rejects(db.query(cutoverSql),/UNMAPPED_LEGACY_ADMIN/);
      await db.query('rollback');
      const trigger=await db.query("select count(*)::int as count from pg_trigger where tgname='f1_product_guard' and not tgisinternal");
      assert.equal(trigger.rows[0].count,0,'A failed cutover must leave no partial trigger.');
      await db.query("insert into f1_staff.accounts(user_id,full_name,role,status) values($1,'CI Legacy Admin','admin','active')",[users.legacy.id]);
      await db.query(cutoverSql);
      const policy=await db.query("select count(*)::int as count from pg_policies where schemaname='public' and tablename='orders' and policyname='orders admin update'");
      assert.equal(policy.rows[0].count,0,'Successful cutover must remove the broad legacy update policy.');
      cutoverPassed=true;
    });
    if(!cutoverPassed)return;

    await suite.test('the cutover denies the old direct artifact and keeps the guarded RPC available',async()=>{
      assert.ok(legacyCompatibilityOrderId,'The pre-cutover synthetic order must exist.');
      const oldArtifactWrite=await clients.legacy.from('orders').update({status:'ready'})
        .eq('id',legacyCompatibilityOrderId).select('id,status');
      assert.ifError(oldArtifactWrite.error);
      assert.deepEqual(oldArtifactWrite.data,[],
        'The pinned Production artifact must fail closed after the broad update policy is removed.');
      const newArtifactWrite=await clients.owner.rpc('admin_set_order_status',{
        p_order_id:legacyCompatibilityOrderId,p_status:'ready'
      });
      assert.ifError(newArtifactWrite.error);
      assert.equal(newArtifactWrite.data.status,'ready',
        'The candidate artifact RPC must work after cutover with the synthetic owner MFA session.');
    });

    await suite.test('read access is distinct from fresh-MFA writes for Super Admin and Admin',async()=>{
      const owner=clients.owner;
      const {data:ownerContext,error:contextError}=await owner.rpc('f1_staff_context');
      assert.ifError(contextError);
      assert.equal(ownerContext.role,'super_admin');
      assert.ok(ownerContext.permissions.includes('staff.read'));
      assert.ok(ownerContext.permissions.includes('settings.manage'));
      let countsResult;
      for(let attempt=0;attempt<20;attempt++){
        countsResult=await owner.rpc('f1_work_counts');
        if(!countsResult.error)break;
        assert.equal(countsResult.error.code,'PGRST202','Only the brief post-cutover schema cache refresh may be retried.');
        await new Promise(resolve=>setTimeout(resolve,250));
      }
      assert.ok(countsResult&&!countsResult.error,'The cutover business-read RPC must become available through the API schema cache.');
      assert.deepEqual(countsResult.data,{ready:1},'The pre-cutover compatibility order is the only ready synthetic order.');

      const worker=await signIn('worker');
      clients.worker=worker;
      const {data:workerContext,error:workerContextError}=await worker.rpc('f1_staff_context');
      assert.ifError(workerContextError);
      assert.equal(workerContext.role,'admin');
      assert.ok(workerContext.permissions.includes('orders.read'));
      assert.ok(!workerContext.permissions.includes('settings.manage'));
      assert.ok(!workerContext.permissions.some(p=>p.startsWith('finance.')||p.startsWith('payments.')||p.startsWith('staff.')));
      const reviews=await worker.from('reviews').select('id');
      assert.ifError(reviews.error);
      assert.deepEqual(reviews.data,[]);
      const privateOrders=await worker.from('orders').select('id');
      assert.ifError(privateOrders.error);
      assert.deepEqual(privateOrders.data,[],'An Admin without settings permission must not inherit legacy order RLS access.');
      accessPassed=true;
    });
    if(!accessPassed)return;

    await suite.test('catalog and create_order preserve checkout, duplicate-line stock, and rollback behavior',async()=>{
      const catalog=await anon.from('products').select('id,name,price,stock_quantity').order('id');
      assert.ifError(catalog.error);
      assert.deepEqual(catalog.data.map(row=>row.id),[1,2]);
      const customer=await signIn('customer');
      clients.customer=customer;
      const imagePath='orders/'+users.customer.id+'/ci-reference.png';
      const order=await createOrder(customer,[
        {productId:1,qty:2,customization:{imagePath}},
        {productId:1,qty:3},
        {productId:2,qty:1}
      ]);
      assert.ifError(order.error);
      assert.ok(order.data.order.order_code.startsWith('F1-'));
      assert.equal(Number(order.data.order.total),55);
      const stock=await db.query('select id,stock_quantity from public.products order by id');
      assert.deepEqual(stock.rows.map(row=>[Number(row.id),row.stock_quantity]),[[1,5],[2,2]]);
      const own=await customer.from('orders').select('id,order_code').eq('order_code',order.data.order.order_code);
      assert.ifError(own.error);
      assert.equal(own.data.length,1);
      const ownerOrders=await clients.owner.rpc('f1_work_orders');
      assert.ifError(ownerOrders.error);
      assert.ok(ownerOrders.data.some(row=>row.order_code===order.data.order.order_code),
        'Super Admin read-only business access must see the synthetic order.');
      const adminOrders=await clients.worker.rpc('f1_work_orders');
      assert.ifError(adminOrders.error);
      assert.ok(adminOrders.data.some(row=>row.order_code===order.data.order.order_code),
        'Operational Admin access must use the bounded work-order path.');
      const outsider=await signIn('outsider');
      clients.outsider=outsider;
      const hidden=await outsider.from('orders').select('id').eq('order_code',order.data.order.order_code);
      assert.ifError(hidden.error);
      assert.deepEqual(hidden.data,[],'Customer RLS must hide another synthetic user\'s order.');

      const beforeCount=await db.query('select count(*)::int as count from public.orders');
      const denied=await createOrder(customer,[{productId:2,qty:4}]);
      assert.ok(denied.error);
      assert.match(denied.error.message,/OUT_OF_STOCK/);
      const afterCount=await db.query('select count(*)::int as count from public.orders');
      assert.equal(afterCount.rows[0].count,beforeCount.rows[0].count,'Failed checkout must not leave a partial order.');
      const afterStock=await db.query('select stock_quantity from public.products where id=2');
      assert.equal(afterStock.rows[0].stock_quantity,2,'Failed checkout must not decrement inventory.');
      commercePassed=true;
    });
    if(!commercePassed)return;

    await suite.test('Storage and Realtime enforce per-user/order access',async()=>{
      const bucket=await service.storage.createBucket('customer-designs',{public:false,fileSizeLimit:'10MB',allowedMimeTypes:['image/png']});
      assert.ifError(bucket.error);
      const order=await db.query("select o.id,o.user_id,oi.customization from public.orders o join public.order_items oi on oi.order_id=o.id where o.user_id=$1 order by o.id limit 1",[users.customer.id]);
      assert.ok(order.rows.length);
      const imagePath=order.rows[0].customization.imagePath;
      const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmN8AAAAASUVORK5CYII=','base64');
      const upload=await service.storage.from('customer-designs').upload(imagePath,image,{contentType:'image/png'});
      assert.ifError(upload.error);
      const worker=clients.worker;
      const permitted=await worker.storage.from('customer-designs').download(imagePath);
      assert.ifError(permitted.error);
      assert.ok(permitted.data.size>0);
      const unrelatedPath='orders/'+users.customer.id+'/unlinked.png';
      const unrelated=await service.storage.from('customer-designs').upload(unrelatedPath,image,{contentType:'image/png'});
      assert.ifError(unrelated.error);
      const forbidden=await worker.storage.from('customer-designs').download(unrelatedPath);
      assert.ok(forbidden.error,'An unrelated object must be denied by the Storage policy.');

      const customer=clients.customer;
      const outsider=clients.outsider;
      const customerSession=await customer.auth.getSession();
      assert.ifError(customerSession.error);
      await customer.realtime.setAuth(customerSession.data.session.access_token);
      const outsiderSession=await outsider.auth.getSession();
      assert.ifError(outsiderSession.error);
      await outsider.realtime.setAuth(outsiderSession.data.session.access_token);
      const publication=await db.query("select exists(select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='orders') as included,(select pubinsert from pg_publication where pubname='supabase_realtime') as publishes_inserts,has_table_privilege('authenticated','public.orders','select') as selectable,(select relreplident from pg_class where oid='public.orders'::regclass) as replica_identity,current_setting('wal_level') as wal_level");
      assert.equal(publication.rows[0].included,true,'Synthetic orders table must be in the Realtime publication.');
      assert.equal(publication.rows[0].publishes_inserts,true,'Realtime publication must include inserts.');
      assert.equal(publication.rows[0].selectable,true,'Authenticated users must have the read privilege required by Realtime.');
      assert.equal(publication.rows[0].replica_identity,'f','Order rows must publish a complete identity for per-user checks.');
      assert.equal(publication.rows[0].wal_level,'logical','PostgreSQL must have logical replication enabled for Realtime.');
      const customerEvents=[];
      const outsiderEvents=[];
      await Promise.all([
        subscribe(customer,'ci-customer-orders-'+Date.now(),null,payload=>customerEvents.push(payload)),
        subscribe(outsider,'ci-outsider-orders-'+Date.now(),null,payload=>outsiderEvents.push(payload))
      ]);
      const probeCode='F1-CI-RT-'+Date.now();
      await db.query("insert into public.orders(order_code,user_id,customer_name,customer_phone,delivery,total) values($1,$2,'CI Realtime Probe','+994501234567','pickup',0)",[probeCode,users.customer.id]);
      await waitFor(()=>customerEvents.length>0);
      assert.equal(customerEvents[0].new.order_code,probeCode,'The authenticated owner must receive its own published synthetic row.');
      const newOrder=await createOrder(customer,[{productId:1,qty:1}]);
      assert.ifError(newOrder.error);
      await waitFor(()=>customerEvents.some(payload=>payload.new.order_code===newOrder.data.order.order_code));
      await new Promise(resolve=>setTimeout(resolve,1800));
      assert.ok(customerEvents.every(payload=>payload.new.user_id===users.customer.id));
      assert.deepEqual(outsiderEvents,[],'Realtime must not disclose rows hidden by orders RLS.');
      storagePassed=true;
    });
    if(!storagePassed)return;

    await suite.test('session revocation, Auth Hook denial, MFA step-up, and sensitive write are enforced',async()=>{
      const owner=clients.owner;
      const worker=clients.worker;
      const session=await worker.auth.getSession();
      assert.ifError(session.error);
      const revoked=await owner.rpc('f1_staff_manage',{
        p_target:users.worker.id,p_operation:'disable',p_reason:'Synthetic CI session revocation test'
      });
      assert.ifError(revoked.error);
      const context=await worker.rpc('f1_staff_context');
      assert.ifError(context.error);
      assert.deepEqual(context.data,{},'A revoked staff session must lose database access immediately.');
      const refresh=await worker.auth.refreshSession();
      assert.ok(refresh.error,'A disabled staff session must not refresh through GoTrue/Auth Hook.');

      const jwt=await owner.auth.getSession();
      assert.ifError(jwt.error);
      const payload=JSON.parse(Buffer.from(jwt.data.session.access_token.split('.')[1],'base64url').toString('utf8'));
      assert.ok(payload.session_id);
      await db.query("update auth.mfa_amr_claims set created_at=now()-interval '10 minutes',updated_at=now()-interval '10 minutes' where session_id=$1",[payload.session_id]);
      const staleContext=await owner.rpc('f1_staff_context');
      assert.ifError(staleContext.error);
      assert.equal(staleContext.data.needsMfa,false,'A verified TOTP session must not force another MFA prompt for read-only access.');
      assert.ok(staleContext.data.permissions.includes('orders.read'),'Stale MFA should keep approved business read access.');
      assert.ok(staleContext.data.permissions.includes('staff.read'),'Stale MFA should keep approved staff read access.');
      assert.ok(!staleContext.data.permissions.includes('settings.manage'),'Stale MFA must remove sensitive write permissions.');
      assert.ok(!staleContext.data.permissions.includes('staff.create'));
      assert.ok(!staleContext.data.permissions.includes('staff.disable'));
      const staleBusinessRead=await owner.rpc('f1_work_orders');
      assert.ifError(staleBusinessRead.error,'The Super Admin business read path must work without fresh MFA.');
      assert.ok(staleBusinessRead.data.some(row=>row.customer_email==='customer@f1studio.invalid'),
        'The read-only business view must retain access to the synthetic order.');
      // Exercise the same table reads and price update as the legacy panel.
      for (const table of ['orders','order_items','profiles','reviews','products']) {
        const result=await owner.from(table).select('id').limit(1);
        assert.ifError(result.error);
        assert.equal(result.data.length,1,table+' must be readable after step-up expires');
      }
      const stalePrice=await owner.from('products').update({price:22}).eq('id',1).select('id');
      assert.ok(stalePrice.error?.code==='42501' || (!stalePrice.error && stalePrice.data.length===0));
      assert.equal(Number((await db.query('select price from public.products where id=1')).rows[0].price),10);
      const staleWrite=await owner.rpc('f1_staff_manage',{
        p_target:users.worker.id,p_operation:'reactivate',p_reason:null
      });
      assert.ok(staleWrite.error);
      assert.match(staleWrite.error.message,/STAFF_AUTHORIZATION_REQUIRED/);
      const stillDisabled=await db.query('select status from f1_staff.accounts where user_id=$1',[users.worker.id]);
      assert.equal(stillDisabled.rows[0].status,'disabled','A denied stale-MFA write must not change the staff account.');

      const signedOut=await owner.auth.signOut();
      assert.ifError(signedOut.error);
      const reauthenticated=await owner.auth.signInWithPassword({email:users.owner.email,password});
      assert.ifError(reauthenticated.error);
      const challenge=await owner.auth.mfa.challenge({factorId:ownerFactorId});
      assert.ifError(challenge.error);
      const verified=await owner.auth.mfa.verify({factorId:ownerFactorId,challengeId:challenge.data.id,code:totp(ownerTotpSecret)});
      assert.ifError(verified.error);
      const freshWrite=await owner.rpc('f1_staff_manage',{
        p_target:users.worker.id,p_operation:'reactivate',p_reason:null
      });
      assert.ifError(freshWrite.error);
      const freshPrice=await owner.from('products').update({price:22}).eq('id',1).select('price').single();
      assert.ifError(freshPrice.error);
      assert.equal(Number(freshPrice.data.price),22);
      const active=await db.query("select status from f1_staff.accounts where user_id=$1",[users.worker.id]);
      assert.equal(active.rows[0].status,'active');
      sessionPassed=true;
    });
    if(!sessionPassed)return;

    await suite.test('two independent PostgreSQL connections preserve one active owner under concurrent removal',async()=>{
      const owners=await db.query("select user_id from f1_staff.accounts where role='super_admin' and status='active' order by user_id");
      assert.equal(owners.rows.length,2);
      await runConcurrentOwnerRemoval(owners.rows[0].user_id,owners.rows[1].user_id);
    });
  }finally{
    await Promise.all(createdChannels.map(channel=>channel.unsubscribe().catch(()=>{})));
    await Promise.all(Object.values(clients).map(client=>client.auth.signOut().catch(()=>{})));
    await db.end();
  }
});

