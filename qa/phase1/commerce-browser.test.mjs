import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {test} from 'node:test';

const {chromium}=await import(process.env.F1_PLAYWRIGHT_ENTRY ? pathToFileURL(process.env.F1_PLAYWRIGHT_ENTRY) : 'playwright');
const root=fileURLToPath(new URL('../../dist/',import.meta.url));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg'};
const site='https://f1.test';

function commerceFixture(){
    const product={id:91001,name:'CI sintetik fincan',price:10,cat:'Sınaq',image:'/assets/reference/cat-1.jpg',images:[],emoji:'',badge:'',material:'',size:'',production_time:'1 gün',stock:'Stokda',stock_quantity:2,description:'Sintetik UI test məhsulu',tags:[],customizable:false,updated_at:'2026-12-09T00:00:00Z'};
    const settings={id:1,whatsapp_number:'994501234567',instagram_url:null,tiktok_url:null,address:'',weekday_hours:'',weekend_hours:'',delivery_pickup:0,delivery_ganja:0,delivery_region:0,gift_wrap:0,updated_at:'2026-12-09T00:00:00Z',homepage_content_json:null};
    window.__commerceTest={rpcCalls:[],externalRequests:[],popup:null};
    localStorage.removeItem('f1Cart');
    const builder=(table)=>{
        const rows=table==='products'?[product]:table==='site_settings'?settings:[];
        const single=table==='site_settings'?settings:null;
        let proxy;
        proxy=new Proxy({}, {get(_target,key){
            if(key==='then')return (resolve,reject)=>Promise.resolve({data:rows,error:null}).then(resolve,reject);
            if(key==='maybeSingle'||key==='single')return async()=>({data:single,error:null});
            return ()=>proxy;
        }});
        return proxy;
    };
    const client={
        auth:{getUser:async()=>({data:{user:null},error:null}),getSession:async()=>({data:{session:null},error:null}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),mfa:{listFactors:async()=>({data:{totp:[]},error:null})}},
        from:builder,
        rpc:async(name,args)=>{
            window.__commerceTest.rpcCalls.push({name,args});
            if(name==='create_order')return {data:{order:{order_code:'F1-CI-SYNTHETIC-01',status:'pending_confirmation',total:20}},error:null};
            return {data:null,error:{code:'CI_UNEXPECTED_RPC',message:'Unexpected RPC in isolated commerce UI test'}};
        },
        channel:()=>({on(){return this;},subscribe(){return this;}}),
        removeChannel:async()=>{}
    };
    window.supabase={createClient:()=>client};
    window.open=(url)=>{
        const popup={document:{title:''},closed:false,_location:url||'about:blank',close(){this.closed=true;},
            get location(){return this._location;},set location(value){this._location=String(value);window.__commerceTest.whatsappUrl=this._location;}};
        window.__commerceTest.popup=popup;
        return popup;
    };
}

test('synthetic catalog-to-cart-to-checkout flow stays local and prepares WhatsApp',async()=>{
    const browser=await chromium.launch({headless:true,...(process.env.F1_CHROME_EXECUTABLE?{executablePath:process.env.F1_CHROME_EXECUTABLE}:{})});
    const forbiddenHostedRequests=[];
    try{
        const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
        try{
            await context.addInitScript(commerceFixture);
            await context.route('**/*',async route=>{
                const url=new URL(route.request().url());
                if(url.origin!==site){
                    if(url.hostname==='f1studio-nine.vercel.app'||url.hostname.endsWith('.supabase.co'))forbiddenHostedRequests.push(url.href);
                    return route.abort();
                }
                const decoded=decodeURIComponent(url.pathname);
                const file=path.resolve(root,'.'+(decoded==='/'?'/index.html':decoded));
                if(!file.startsWith(path.resolve(root)+path.sep))return route.abort();
                try{await route.fulfill({contentType:mime[path.extname(file)]||'application/octet-stream',body:await readFile(file)});}
                catch{await route.fulfill({status:404,body:''});}
            });
            const page=await context.newPage();
            page.setDefaultTimeout(10000);
            const errors=[];
            page.on('pageerror',error=>errors.push(error.message));
            await page.goto(site+'/',{waitUntil:'domcontentloaded'});
            const product=page.locator('#product-91001');
            await product.waitFor();
            await product.getByRole('button',{name:'CI sintetik fincan səbətə əlavə et'}).click();

            const cart=page.locator('#modal');
            await cart.waitFor({state:'visible'});
            assert.equal(await page.locator('#count').textContent(),'1');
            await assert.doesNotReject(()=>cart.getByText('CI sintetik fincan',{exact:true}).waitFor());
            assert.match(await page.locator('#total').textContent(),/10\.00/);

            const plus=page.locator('#cartItems .qty button').nth(1);
            await plus.click();
            assert.equal(await page.locator('#count').textContent(),'2');
            assert.match(await page.locator('#total').textContent(),/20\.00/);
            await plus.click();
            assert.equal(await page.locator('#count').textContent(),'2','the cart must refuse quantity beyond synthetic stock');
            await page.getByText('Bu məhsul üçün stok limiti dolub.').waitFor();

            const checkout=page.locator('button[data-action="checkout"]');
            await checkout.click();
            await page.locator('#orderForm').waitFor({state:'visible'});
            await page.locator('#name').fill('Sınaq Müştərisi');
            await page.locator('#phone').fill('+994 50 123 45 67');
            await checkout.click();
            await page.waitForFunction(()=>Boolean(window.__commerceTest.whatsappUrl));

            const state=await page.evaluate(()=>window.__commerceTest);
            const orderCall=state.rpcCalls.find(call=>call.name==='create_order');
            assert.ok(orderCall,'checkout must call the create_order RPC');
            assert.equal(orderCall.args.p_items.length,1);
            assert.equal(orderCall.args.p_items[0].productId,91001);
            assert.equal(orderCall.args.p_items[0].qty,2);
            assert.equal(orderCall.args.p_customer_name,'Sınaq Müştərisi');
            assert.equal(orderCall.args.p_customer_phone,'+994 50 123 45 67');
            assert.equal(orderCall.args.p_delivery,'pickup');
            assert.match(state.whatsappUrl,/^https:\/\/wa\.me\/994501234567\?/);
            const message=new URL(state.whatsappUrl).searchParams.get('text');
            assert.match(message,/F1-CI-SYNTHETIC-01/);
            assert.match(message,/CI sintetik fincan × 2/);
            assert.match(message,/Müştəri: Sınaq Müştərisi/);
            assert.equal(await page.locator('#count').textContent(),'0','successful checkout must clear the synthetic cart');
            assert.deepEqual(errors,[]);
            assert.deepEqual(forbiddenHostedRequests,[],'the isolated storefront must not contact production or a hosted Supabase project');
        }finally{await context.close();}
    }finally{await browser.close();}
});

