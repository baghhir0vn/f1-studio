// Offline contract tests; no real tokens, user data or external requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../../api/orders.js';

const live = 'f1studio-nine.vercel.app';
const stage = 'f1-studio-test-generated.vercel.app';
const database = 'https://rfkqxiwbicjsszjbdhzd.supabase.co';
const body = {requestId:'12345678-1234-4234-8234-123456789abc',
  captchaToken:'synthetic-not-a-real-token',items:[{productId:1,qty:2}],
  customer:{name:'Synthetic Test',phone:'0000000000'},delivery:'pickup'};
const env = {VERCEL_ENV:'production',VERCEL_URL:stage,SUPABASE_URL:database,
  SUPABASE_SECRET_KEY:'mock-not-a-real-key',TURNSTILE_SECRET_KEY:'mock-not-a-real-token'};
async function run({method='POST',host=live,origin='https://'+host,overrideEnv={},payload=body,auth='',captcha={},rpcStatus=200,authStatus=200,ip='192.0.2.1'}={}) {
  const previous = Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  const previousFetch = globalThis.fetch;
  const calls = [];
  const headers = {};
  let status, response;
  try {
    for (const [k,v] of Object.entries({...env,...overrideEnv})) {
      if (v === null) delete process.env[k]; else process.env[k]=v;
    }
    globalThis.fetch = async (url,opts) => {
      calls.push({url,opts});
      if (url === database+'/auth/v1/user') return {ok:authStatus===200,json:async()=>({id:'12345678-1234-4234-8234-123456789abc'})};
      if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
        return {ok:true,json:async()=>({success:true,hostname:live,action:'order_checkout',...captcha})};
      if (url === database+'/rest/v1/rpc/create_order_idempotent_v1')
        return {ok:rpcStatus===200,json:async()=>rpcStatus===200?{order:{order_code:'SYNTHETIC',status:'pending_confirmation',total:12.34,customer_phone:'not-returned'}}:{message:'IDEMPOTENCY_CONFLICT'}};
      throw new Error('Unexpected mocked URL');
    };
    const req={method,headers:{host,origin,'content-type':'application/json','x-vercel-forwarded-for':ip,authorization:auth},body:payload};
    const res={setHeader:(k,v)=>{headers[k]=v},status:n=>{status=n;return res},json:b=>{response=b;return res}};
    await handler(req,res);
    assert.equal(headers['Cache-Control'],'no-store');
    return {status,response,calls};
  } finally {
    globalThis.fetch=previousFetch;
    for (const [k,v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k]; else process.env[k]=v;
    }
  }
}
test('stage readiness has no network calls or secrets',async()=>{
 const r=await run({method:'GET',host:stage}); assert.equal(r.status,200);assert.equal(r.calls.length,0);
 assert.deepEqual(r.response,{stage:'checkout-stage1-r2',configuration:'present',checkoutWrites:'disabled'});
});
test('stage missing config fails closed',async()=>{
 const r=await run({method:'GET',host:stage,overrideEnv:{TURNSTILE_SECRET_KEY:''}});assert.equal(r.status,503);assert.equal(r.calls.length,0);
});
test('stage and arbitrary hosts cannot create orders',async()=>{
 for(const host of [stage,'unrelated.vercel.app']){const r=await run({host});assert.equal(r.status,403);assert.equal(r.calls.length,0)}
});
test('stage readiness unavailable on unknown host, live and preview',async()=>{
 for(const input of [{method:'GET',host:'unrelated.vercel.app'},{method:'GET',host:live},{method:'GET',host:stage,overrideEnv:{VERCEL_ENV:'preview'}}]){
 const r=await run(input);assert.equal(r.status,405);assert.equal(r.calls.length,0)}
});
test('cross origin, wrong DB, preview and invalid IP fail before network',async()=>{
 for (const [opts,status] of [[{origin:'https://unrelated.vercel.app'},403],[{overrideEnv:{SUPABASE_URL:'https://unrelated.supabase.co'}},503],[{overrideEnv:{VERCEL_ENV:'preview'}},503],[{ip:'invalid'},503]]){
 const r=await run(opts);assert.equal(r.status,status);assert.equal(r.calls.length,0)}
});
test('invalid request ID fails without network',async()=>{
 const r=await run({payload:{...body,requestId:'bad'}});assert.equal(r.status,400);assert.equal(r.calls.length,0)
});
test('wrong CAPTCHA action or host cannot reach order RPC',async()=>{
 for(const captcha of [{action:'login'},{hostname:stage},{success:false}]){const r=await run({captcha});assert.equal(r.status,403);assert.equal(r.calls.length,1)}
});
test('mock guest checkout forwards verified context and returns minimal receipt',async()=>{
 const r=await run();assert.equal(r.status,200);assert.equal(r.calls.length,2);
 const rpc=JSON.parse(r.calls[1].opts.body);assert.equal(rpc.p_verified_user_id,null);assert.equal(rpc.p_verified_ip,'192.0.2.1');assert.equal(rpc.p_request_id,body.requestId);
 assert.deepEqual(r.response,{order:{orderCode:'SYNTHETIC',status:'pending_confirmation',total_cents:1234}});
});
test('mock authenticated checkout forwards only server verified identity',async()=>{
 const r=await run({auth:'Bearer synthetic.token'});assert.equal(r.status,200);assert.equal(r.calls.length,3);
 assert.equal(JSON.parse(r.calls[2].opts.body).p_verified_user_id,'12345678-1234-4234-8234-123456789abc');
 const denied=await run({auth:'Bearer synthetic.token',authStatus:401});assert.equal(denied.status,401);assert.equal(denied.calls.length,1);
});
test('idempotency conflict is not retried through the legacy RPC',async()=>{
 const r=await run({rpcStatus:409});assert.equal(r.status,409);assert.equal(r.response.error,'IDEMPOTENCY_CONFLICT');assert.equal(r.calls.length,2);
});
