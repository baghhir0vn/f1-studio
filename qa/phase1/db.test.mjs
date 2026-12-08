import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';

const {PGlite} = await import(process.env.F1_PGLITE_ENTRY ? pathToFileURL(process.env.F1_PGLITE_ENTRY) : '@electric-sql/pglite');
const file = relative=>readFile(new URL(relative,import.meta.url),'utf8');
const sqlRoot='../../supabase/';
test('staff authority, lifecycle, cutover and RLS in isolated PostgreSQL',async suite=>{
    const db=new PGlite();
    const run=(sql,params=[])=>db.query(sql,params);
    const scalar=async(sql,params=[])=>Object.values((await run(sql,params)).rows[0])[0];
    const actors={};
    async function as(actor,override={}) {
        await db.exec('reset role');
        const a=actors[actor];
        const now=Math.floor(Date.now()/1000);
        const claims=a ? {sub:a.id,session_id:a.session,aal:actor==='owner'?'aal2':'aal1',
            amr:actor==='owner'?[{method:'totp',timestamp:now}]:[],exp:now+3600,...override} : {};
        await run("select set_config('request.jwt.claims',$1,false)",[JSON.stringify(claims)]);
        await db.exec(actor==='ownerDB'?'reset role':actor==='anon'?'set role anon':'set role authenticated');
    }
    const context=()=>scalar('select public.f1_staff_context()');
    const check=(name,fn)=>suite.test(name,fn);
    const no=async(fn,re)=>assert.rejects(fn,re);
    try {
        await db.exec(await file('fixture.sql'));
        const cutover=await file(sqlRoot+'cutover/phase1.sql');
        const original=cutover.split('$original$')[1];
        await db.exec("create function public.admin_set_order_status(p_order_id bigint,p_status text) returns jsonb language plpgsql as $fixture$"+original+"$fixture$");
        for (const name of ['owner','worker','customer','invitee','disabled','legacy']) {
            const id=randomUUID(),session=randomUUID();
            actors[name]={id,session};
            await run("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",[id,name+'@example.invalid']);
            await run("insert into auth.sessions(id,user_id,aal) values($1,$2,$3)",[session,id,name==='owner'?'aal2':'aal1']);
            await run('insert into public.profiles(id) values($1)',[id]);
            if(name==='legacy') await run("update public.profiles set role='admin' where id=$1",[id]);
        }
        await db.exec(await file(sqlRoot+'migrations/202612080001_staff_authority.sql'));
        await db.exec(await file(sqlRoot+'migrations/202612080002_staff_lifecycle.sql'));
        await db.exec(await file(sqlRoot+'migrations/202612080003_staff_auth_events.sql'));
        await check('cutover requires an enrolled owner',async()=>{
            await no(()=>db.exec(cutover),/ENROLLED_OWNER_REQUIRED/);
            await db.exec('rollback');
            assert.equal(Number(await scalar("select count(*) from pg_trigger where tgname='f1_product_guard'")),0);
        });
        await as('ownerDB');
        await run("select f1_staff.bootstrap($1,'Test sahibi')",[actors.owner.id]);
        await check('bootstrap is single-use',()=>no(()=>run("select f1_staff.bootstrap($1,'İkinci sahib')",[actors.customer.id]),/ALREADY_BOOTSTRAPPED/));
        assert.equal(Number(await scalar('select count(*) from auth.sessions where user_id=$1',[actors.owner.id])),0);
        actors.owner.session=randomUUID();
        await run("insert into auth.sessions(id,user_id,aal) values($1,$2,'aal2')",[actors.owner.session,actors.owner.id]);
        const factor=randomUUID();
        await run("insert into auth.mfa_factors values($1,$2,'totp','verified')",[factor,actors.owner.id]);
        await run('update auth.sessions set factor_id=$1 where id=$2',[factor,actors.owner.session]);
        await run("insert into auth.mfa_amr_claims values($1,'totp',now(),now())",[actors.owner.session]);
        await run("insert into f1_staff.accounts(user_id,full_name,role,status) values($1,'Test işçisi','admin','active')",[actors.worker.id]);
        await run("insert into public.orders(id,user_id,status,total) select n,$1,'confirmed',n*2 from generate_series(1,30) n",[actors.customer.id]);
        await run("insert into public.products(id,price,stock_quantity,updated_at) values(1,10,20,now())");
        await run("insert into public.order_items values(1,30,1,'Test',1,10,jsonb_build_object('imagePath',$1::text))",['orders/'+actors.customer.id+'/sample.webp']);
        await run("insert into storage.objects values($1,'customer-designs'),('unrelated','customer-designs')",['orders/'+actors.customer.id+'/sample.webp']);
        await check('legacy profile admin role alone grants no staff authority before mapping',async()=>{
            await as('legacy',{user_metadata:{role:'admin'}}); assert.deepEqual(await context(),{});
        });
        await check('cutover rejects an unmapped legacy admin and rolls back cleanly',async()=>{
            await as('ownerDB');
            await no(()=>db.exec(cutover),/UNMAPPED_LEGACY_ADMIN/);
            await db.exec('rollback');
            assert.equal(Number(await scalar("select count(*) from pg_trigger where tgname='f1_product_guard'")),0);
        });
        await run("insert into f1_staff.accounts(user_id,full_name,role,status) values($1,'Legacy admin','admin','active')",[actors.legacy.id]);
        await db.exec(cutover);
        await check('anonymous cannot execute private or staff RPCs',async()=>{
            await as('anon'); await no(()=>context(),/permission denied/); await no(()=>run('select * from f1_staff.accounts'),/permission denied/);
        });
        await check('customer has no staff permissions, even with unrelated role metadata',async()=>{
            await as('customer',{user_metadata:{role:'super_admin'}}); assert.deepEqual(await context(),{});
            await no(()=>run('select public.f1_work_orders()'),/STAFF_AUTHORIZATION_REQUIRED/);
        });
        await check('mapped legacy admin gets only operational access, regardless of metadata',async()=>{
            await as('legacy',{user_metadata:{role:'super_admin'}}); const c=await context();
            assert.equal(c.role,'admin'); assert.ok(c.permissions.includes('orders.read'));
            for(const permission of ['finance.read','staff.read','settings.manage']) assert.ok(!c.permissions.includes(permission));
            assert.equal(await scalar('select public.is_admin()'),false);
        });
        await check('operational role is limited to known permissions and a bounded page',async()=>{
            await as('worker'); const c=await context(); assert.equal(c.role,'admin'); assert.ok(c.permissions.includes('orders.read'));
            assert.ok(!c.permissions.includes('finance.read')); assert.equal(await scalar('select public.is_admin()'),false);
            const page=await scalar('select public.f1_work_orders()'); assert.equal(page.length,25);
            assert.equal((await scalar('select public.f1_work_orders($1)',[page.at(-1).id])).length,5);
            assert.deepEqual(await scalar('select public.f1_work_counts()'),{confirmed:30});
        });
        await check('direct RLS protects order history, own role, price and private files',async()=>{
            await as('worker');
            assert.equal((await run('select id from public.orders')).rows.length,0);
            assert.equal((await run('update public.products set price=50 where id=1 returning id')).rows.length,0);
            assert.equal((await run("update public.products set name='Unapproved' where id=1 returning id")).rows.length,0);
            assert.equal((await run('select name from storage.objects')).rows.length,1);
            await no(()=>run("update f1_staff.accounts set role='super_admin'"),/permission denied/);
            await no(()=>run('select count(*) from f1_staff.events'),/permission denied/);
        });
        await check('catalog writes require fresh owner MFA while inventory restoration remains available',async()=>{
            const staleProof={sub:actors.owner.id,session_id:actors.owner.session,aal:'aal2',amr:[{method:'totp',timestamp:1}],exp:Math.floor(Date.now()/1000)+3600};
            await as('ownerDB',staleProof);
            await no(()=>run('update public.products set price=50 where id=1'),/STAFF_AUTHORIZATION_REQUIRED/);
            await no(()=>run("update public.products set name='Unauthorized' where id=1"),/STAFF_AUTHORIZATION_REQUIRED/);
            await as('owner',{amr:[{method:'totp',timestamp:1}]});
            assert.equal((await run('update public.products set price=50 where id=1 returning id')).rows.length,0);
            assert.equal((await run("update public.products set name='Unauthorized' where id=1 returning id")).rows.length,0);
            await as('owner');
            assert.equal((await run('update public.products set price=50 where id=1 returning id')).rows.length,1);
            await as('ownerDB');
            assert.equal(Number(await scalar("select count(*) from f1_staff.events where action='products.price'")),1);
            await run("insert into public.orders(id,user_id,status,total) values(31,$1,'confirmed',2)",[actors.customer.id]);
            await run("insert into public.order_items(id,order_id,product_id,product_name,qty,price) values(2,31,1,'Test',1,10)");
            await as('owner');
            await run("select public.admin_set_order_status(31,'cancelled')");
            assert.equal(Number(await scalar('select stock_quantity from public.products where id=1')),21);
        });
        await check('worker cannot invite, disable, read directory, audit or cancel a paid/unknown order',async()=>{
            await as('worker');
            for(const q of ["select public.f1_staff_invite('Test user','name@example.invalid')",`select public.f1_staff_manage('${actors.worker.id}'::uuid,'disable','test')`,'select public.f1_staff_directory()','select public.f1_staff_log()','select public.admin_set_order_status(30,\'cancelled\')']) await no(()=>run(q),/STAFF_AUTHORIZATION_REQUIRED/);
            await run("select public.admin_set_order_status(30,'preparing')");
            await as('ownerDB');
            assert.equal(Number(await scalar("select count(*) from f1_staff.events where action='orders.status' and resource_id='30'")),1);
        });
        await check('invalid, expired and unverified sessions fail closed',async()=>{
            await as('owner',{session_id:randomUUID()}); assert.deepEqual(await context(),{});
            await as('owner',{exp:0}); assert.deepEqual(await context(),{});
            await as('owner',{aal:'aal1'}); assert.equal((await context()).needsMfa,true);
            assert.deepEqual((await context()).permissions,[]); await no(()=>run('select public.f1_staff_directory()'),/STAFF_AUTHORIZATION_REQUIRED/);
        });
        await check('old signed assurance cannot borrow a later challenge from the same session',async()=>{
            await as('owner',{amr:[{method:'totp',timestamp:1}]});
            assert.ok((await context()).permissions.includes('staff.read'));
            await no(()=>run("select public.f1_staff_invite('Test user','person@example.invalid')"),/STAFF_AUTHORIZATION_REQUIRED/);
        });
        await check('verified owner can access the business workspace and audited transitions',async()=>{
            await as('owner'); assert.equal(await scalar('select public.is_admin()'),true);
            assert.ok((await context()).permissions.includes('finance.read')); assert.equal((await scalar('select public.f1_staff_directory()')).length,3);
            assert.ok((await scalar('select public.f1_staff_log()')).some(e=>e.action==='orders.status'));
        });
        await check('expiry, email binding, invite rotation and single use',async()=>{
            const invite=()=>scalar("select public.f1_staff_invite('Test işçisi','invitee@example.invalid')");
            const old=await invite();
            await as('ownerDB'); await db.exec("update f1_staff.invitations set expires_at=now()-interval '1 day'");
            await as('invitee'); await no(()=>run('select public.f1_staff_accept($1)',[old]),/INVALID_INVITATION/);
            await as('owner'); const fresh=await invite();
            await as('customer'); await no(()=>run('select public.f1_staff_accept($1)',[fresh]),/INVALID_INVITATION/);
            await as('invitee'); await no(()=>run('select public.f1_staff_accept($1)',[old]),/INVALID_INVITATION/);
            await run('select public.f1_staff_accept($1)',[fresh]);
            assert.equal((await context()).role,'admin');
            await no(()=>run('select public.f1_staff_accept($1)',[fresh]),/INVALID_INVITATION/);
        });
        await check('disabling invalidates current access and removes refresh rows',async()=>{
            await as('ownerDB'); await run("insert into auth.refresh_tokens values(1,$1)",[actors.worker.session]);
            await as('owner'); await run("select public.f1_staff_manage($1,'disable','test')",[actors.worker.id]);
            await as('worker'); assert.deepEqual(await context(),{}); await no(()=>run('select public.f1_work_counts()'),/STAFF_AUTHORIZATION_REQUIRED/);
            await as('ownerDB'); assert.equal(Number(await scalar('select count(*) from auth.refresh_tokens')),0);
            await db.exec('set role supabase_auth_admin'); const hook=await scalar("select public.f1_staff_token_hook($1::jsonb)",[JSON.stringify({user_id:actors.worker.id,claims:{}})]); assert.equal(hook.error.http_code,403);
            await as('owner'); await run("select public.f1_staff_manage($1,'reactivate')",[actors.worker.id]);
            await as('worker'); assert.deepEqual(await context(),{});
        });
        await check('last owner, legacy profile block and audit deletion protected',async()=>{
            await as('ownerDB');
            await no(()=>run("update f1_staff.accounts set role='admin' where user_id=$1",[actors.owner.id]),/LAST_ACTIVE_OWNER/);
            await no(()=>run("update public.profiles set blocked=true where id=$1",[actors.owner.id]),/USE_STAFF_MANAGEMENT/);
            await no(()=>db.exec('delete from f1_staff.events'),/HISTORY_IS_RETAINED/);
            await no(()=>db.exec('truncate f1_staff.events'),/HISTORY_IS_RETAINED/);
            await no(()=>db.exec('update f1_staff.events set action=action'),/HISTORY_IS_RETAINED/);
        });
        await check('Auth audit whitelist omits sensitive fields and ignores nonstaff',async()=>{
            await as('ownerDB');
            for (const id of [actors.owner.id,actors.customer.id]) {
                await run('insert into auth.audit_log_entries values(gen_random_uuid(),now(),$1::json)',[JSON.stringify({action:'login',actor_id:id,unused:'PRIVATE_FIXTURE'})]);
            }
            const events=(await run("select * from f1_staff.events where action='auth.login'")).rows;
            assert.equal(events.length,1); assert.equal(events[0].actor,actors.owner.id);
            assert.ok(!JSON.stringify(events).includes('PRIVATE_FIXTURE'));
        });
        await check('stale TOTP keeps read access but denies sensitive actions',async()=>{
            await as('ownerDB'); await db.exec("update auth.mfa_amr_claims set updated_at=now()-interval '1 hour',created_at=now()-interval '1 hour'");
            await as('owner'); const permissions=(await context()).permissions;
            for(const permission of ['orders.read','staff.read','audit.read']) assert.ok(permissions.includes(permission),`stale MFA unexpectedly blocked read permission ${permission}`);
            for(const permission of ['staff.create','staff.disable','products.manage','products.price.update','settings.manage']) assert.ok(!permissions.includes(permission),`stale MFA unexpectedly retained write permission ${permission}`);
            assert.equal(await scalar('select public.is_admin()'),false);
            await no(()=>run("select public.f1_staff_manage($1,'revoke')",[actors.worker.id]),/STAFF_AUTHORIZATION_REQUIRED/);
        });
    } finally { await db.close(); }
});

