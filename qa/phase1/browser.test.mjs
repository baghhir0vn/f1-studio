import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {test} from 'node:test';
const {chromium}=await import(process.env.F1_PLAYWRIGHT_ENTRY ? pathToFileURL(process.env.F1_PLAYWRIGHT_ENTRY) : 'playwright');
const root=fileURLToPath(new URL('../../dist/',import.meta.url));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg'};
const site='https://f1.test';
// Test-only SDK boundary. No external requests are continued. SQL authorization is tested separately.
function browserFixture({role,theme='light'}) {
    const id='5f437442-4a62-4d4f-86a5-678b32bc0132';
    const user={id,email:'staff@example.invalid'};
    const owner=['super_admin','super_admin_stale'].includes(role);
    const staleMfa=role==='super_admin_stale';
    const accessRole=owner?'super_admin':role;
    window.addEventListener('DOMContentLoaded',()=>{document.documentElement.dataset.theme=theme;},{once:true});
    window.fixtureCalls=[];
    const permissions=role==='customer'?[]:['orders.read','orders.update_status',...(owner?[
        'finance.read','staff.read','audit.read',...(staleMfa?[]:['staff.create','settings.manage','staff.disable'])
    ]:[])];
    const access=role==='customer'?{}:{role:accessRole,permissions,needsMfa:false};
    const rows=[{id:1,order_code:'F1-TEST-001',customer_name:'Sınaq müştərisi',status:'confirmed',total:25,order_items:[{product_name:'Fincan',qty:1}]}];
    function from(table) {
        const handler={get(_,key){
            if(key==='then')return resolve=>resolve({data:[],error:null});
            if(key==='maybeSingle'||key==='single')return async()=>({data:table==='profiles'?{...user,name:'Sınaq əməkdaşı',role:'customer',blocked:false}:null,error:null});
            return ()=>new Proxy({},handler);
        }};
        return new Proxy({},handler);
    }
    const client={
        auth:{getUser:async()=>({data:{user}}),getSession:async()=>({data:{session:{user}}}),
            onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),mfa:{listFactors:async()=>({data:{totp:[]}})}},
        from,
        rpc:async(name)=>{
            window.fixtureCalls.push(name);
            const data={f1_staff_context:access,f1_work_counts:{confirmed:1},f1_work_orders:rows,
                f1_staff_directory:[{user_id:id,full_name:'Sınaq sahibi',email:'owner@example.invalid',role:'super_admin',status:'active',created_at:'2026-12-08T09:00:00Z'}],
                f1_staff_log:[]};
            return Object.hasOwn(data,name)?{data:data[name],error:null}:{data:null,error:{code:'TEST_UNKNOWN_RPC'}};
        },
        channel(){ return {on(){return this},subscribe(){return this}}; },removeChannel:async()=>{}
    };
    window.supabase={createClient:()=>client};
}
test('packaged staff UI, isolated from remote services',async suite=>{
    const browser=await chromium.launch({headless:true,...(process.env.F1_CHROME_EXECUTABLE?{executablePath:process.env.F1_CHROME_EXECUTABLE}:{})});
    try {
        for(const role of ['admin','super_admin','super_admin_stale','customer']) {
            for(const theme of role==='customer'?['light']:['light','dark']) {
             for(const width of role==='customer'?[1280]:[1440,390]) {
                if(process.env.F1_BROWSER_CASE && process.env.F1_BROWSER_CASE!==`${role}-${theme}-${width}`) continue;
                await suite.test(role+' '+theme+' at '+width,async()=>{
                    const context=await browser.newContext({viewport:{width,height:width===390?844:900},serviceWorkers:'block'});
                    try {
                        await context.addInitScript(browserFixture,{role,theme});
                        await context.route('**/*',async route=>{
                            const url=new URL(route.request().url());
                            if(url.origin!==site)return route.abort();
                            const p=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
                            if(!p.startsWith(path.resolve(root)+path.sep))return route.abort();
                            try {await route.fulfill({contentType:mime[path.extname(p)]||'application/octet-stream',body:await readFile(p)});}
                            catch {await route.fulfill({status:404,body:''});}
                        });
                        const page=await context.newPage();
                        page.setDefaultTimeout(7000);
                        const errors=[];
                        page.on('pageerror',err=>errors.push(err.message));
                        await page.goto(site+'/#staff');
                        const dialog=page.locator('#staffDialog');
                        try { await dialog.waitFor(); }
                        catch (err) { throw new Error('Panel open failed: '+JSON.stringify({errors,calls:await page.evaluate(()=>window.fixtureCalls)}),{cause:err}); }
                        if(role==='customer'){
                            await dialog.getByText('Bu bölməyə giriş icazəniz yoxdur.').waitFor();
                            assert.ok(!(await page.evaluate(()=>window.fixtureCalls)).includes('f1_work_orders'));
                            return;
                        }
                        await dialog.getByText('F1-TEST-001',{exact:false}).waitFor();
                        assert.equal(await dialog.getByRole('button',{name:'Biznes paneli'}).count(),role.startsWith('super_admin')?1:0);
                        if(role==='super_admin'||role==='super_admin_stale'){
                            await dialog.getByRole('button',{name:'Adminlər',exact:true}).click();
                            await dialog.getByText('Sınaq sahibi',{exact:false}).waitFor();
                            assert.equal(await dialog.getByRole('button',{name:'Dəvət kodu yarat / yenilə'}).count(),
                                role==='super_admin'?1:0,'Sensitive staff creation controls must only render with fresh-MFA permission.');
                            assert.ok((await page.evaluate(()=>window.fixtureCalls)).includes('f1_staff_directory'),
                                'Super Admin read access remains available without fresh MFA.');
                        }else{
                            assert.equal(await dialog.getByRole('button',{name:'Fəaliyyət jurnalı'}).count(),0);
                            assert.ok(!(await page.evaluate(()=>window.fixtureCalls)).includes('f1_staff_directory'));
                        }
                        const colors=await dialog.evaluate(el=>({background:getComputedStyle(el).backgroundColor,color:getComputedStyle(el).color}));
                        assert.equal(colors.background,theme==='dark'?'rgb(27, 30, 25)':'rgb(255, 255, 255)');
                        assert.equal(colors.color,theme==='dark'?'rgb(240, 241, 233)':'rgb(25, 25, 25)');
                        assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
                        if (role.startsWith('super_admin')) {
                            await dialog.getByRole('button',{name:'Biznes paneli'}).click();
                            const legacy=page.locator('#adminModal');
                            await legacy.waitFor();
                            if(width<768){
                                await legacy.locator('#adminSidebarToggle').click();
                                await legacy.locator('.admin-shell.admin-sidebar-open').waitFor();
                            }
                            await legacy.locator('[data-admin-view="products"]').click();
                            const create=legacy.locator('[data-action="newAdminProduct"]').first();
                            assert.equal(await create.isVisible(),role==='super_admin');
                            assert.equal(await legacy.getByRole('button',{name:'Dəyişiklik etmək üçün MFA ilə təsdiqlə'}).isVisible(),role==='super_admin_stale');
                        }
                        assert.deepEqual(errors,[]);
                        if(process.env.F1_SCREENSHOT_DIR){
                            await mkdir(process.env.F1_SCREENSHOT_DIR,{recursive:true});
                            await page.screenshot({path:path.join(process.env.F1_SCREENSHOT_DIR,role+'-'+theme+'-'+width+'.png')});
                        }
                    } finally{await context.close();}
                });
             }
            }
        }
    } finally{await browser.close();}
});
