// @ts-check
import { sb } from './config.js';
import { state, ctx } from './state.js';
import { storageService } from './services/storage-service.js';
import { isCustomerDesignPathOwnedBy } from './security.js';

const statuses = { pending_confirmation:'Yeni', confirmed:'Qəbul edilib', preparing:'Hazırlanır', ready:'Hazır', shipped:'Göndərilib', completed:'Təhvil verilib', cancelled:'Ləğv edilib' };
const accountStates = { active:'Aktiv', disabled:'Deaktiv', pending_activation:'Dəvət edilib' };
const date = value => value ? new Date(value).toLocaleString('az-AZ') : '—';

function node(tag, text) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    return el;
}
async function rpc(name, args = {}) {
    const {data,error} = await sb.rpc(name,args);
    if (error) throw error;
    return data;
}
function field(form, label, type, maxLength) {
    const wrap = node('label',label);
    const input = node('input');
    input.type = type;
    input.required = true;
    if (maxLength) input.maxLength = maxLength;
    wrap.append(input);
    form.append(wrap);
    return input;
}
export function installStaffPanel(openBusiness) {
    const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('staffDialog'));
    if (!(dialog instanceof HTMLDialogElement)) throw new Error('Missing staff dialog');
    const body = document.getElementById('staffBody');
    const nav = document.getElementById('staffNav');
    const notice = document.getElementById('staffNotice');
    let epoch = 0;
    let access = {};
    let page = '';
    let lastPending = null;
    const allowed = key => access.permissions?.includes(key) === true;
    const notify = text => { notice.textContent = text; };
    function clearPanel() {
        epoch++;
        access = {};
        lastPending = null;
        body.replaceChildren();
        nav.replaceChildren();
        notify('');
    }
    dialog.addEventListener('close', clearPanel);
    document.getElementById('staffClose').onclick = () => dialog.close();
    function run(action) {
        const revision = epoch;
        return async event => {
            event?.preventDefault();
            if (revision !== epoch) return;
            const control = event?.submitter || event?.currentTarget;
            if (control) control.disabled = true;
            try { await action(); }
            catch { if (revision === epoch) notify('Əməliyyat tamamlanmadı. Sessiyanı, MFA təsdiqini və daxil etdiyiniz məlumatı yoxlayın.'); }
            finally { if (control) control.disabled = false; }
        };
    }
    function button(parent,text,action) {
        const b = node('button',text);
        b.type = 'button';
        b.onclick = run(action);
        parent.append(b);
        return b;
    }
    function submit(form,text,action) {
        const b = node('button',text);
        b.type = 'submit';
        form.append(b);
        form.onsubmit = run(action);
    }
    function entry(parent,title,detail) {
        const article = node('article');
        article.className = 'staff-entry';
        article.append(node('strong',title),node('span',detail));
        parent.append(article);
        return article;
    }
    async function refresh() {
        const identity = state.authUser;
        const result = await rpc('f1_staff_context');
        if (!identity || state.authUser !== identity) throw Error('Session changed');
        access = result || {};
        identity.staff = access;
        ctx.updateAdminButton();
    }
    async function workspace(view='orders',cursor=null,filter=null) {
        const revision = ++epoch;
        page = view;
        nav.replaceChildren();
        body.replaceChildren();
        notify('Yüklənir…');
        await refresh();
        if (revision !== epoch || !dialog.open) return;
        const host = node('div');
        body.append(host);
        const tabs = [
            ['orders','Sifarişlər','orders.read'],['staff','Adminlər','staff.read'],['audit','Fəaliyyət jurnalı','audit.read']
        ];
        for (const [key,label,permission] of tabs) {
            if (!allowed(permission)) continue;
            button(nav,label,()=>workspace(key)).setAttribute('aria-current',key===view?'page':'false');
        }
        if (access.role) button(nav,'İki mərhələli giriş',()=>workspace('mfa'));
        if (allowed('finance.read')) button(nav,'Biznes paneli',()=>{ dialog.close(); openBusiness(); syncBusinessControls(); });
        if (access.role) {
            button(nav,'Şəxsi profil',()=>{ dialog.close(); ctx.openAccountPage(); });
            button(nav,'Çıxış',async()=>{ dialog.close(); await ctx.logoutProfile(); });
        }
        notify('');
        if (access.needsMfa || view==='mfa' && access.role) return mfa(host);
        if (view==='invite') return acceptInvite(host);
        if (!allowed(tabs.find(([key])=>key===view)?.[2])) { notify('Bu bölməyə giriş icazəniz yoxdur.'); return; }
        if (view==='orders') await orders(host,cursor);
        if (view==='staff') await staff(host,cursor || 0);
        if (view==='audit') await audit(host,cursor,filter);
    }
    async function mfa(host) {
        host.append(node('h3','Tətbiqdən təsdiq kodu'));
        const { data, error } = await sb.auth.mfa.listFactors();
        if (error) throw error;
        const factors = data.totp || [];
        async function verify(id) {
            const form = node('form');
            const otp = field(form,'Altırəqəmli kod','text',6);
            otp.inputMode='numeric';
            otp.pattern='[0-9]{6}';
            otp.autocomplete='one-time-code';
            submit(form,'Təsdiqlə',async()=>{
                const result = await sb.auth.mfa.challengeAndVerify({factorId:id,code:otp.value});
                otp.value='';
                if (result.error) throw result.error;
                await workspace();
            });
            host.append(form);
        }
        if (factors.length) {
            const select=node('select');
            select.setAttribute('aria-label','Autentifikator');
            for (const factor of factors) select.add(new Option(factor.friendly_name || 'Autentifikator',factor.id));
            host.append(select);

            const choose=()=>{ host.querySelector('form')?.remove(); verify(select.value); };
            select.onchange=choose;
            choose();
        } else {
            button(host,'Autentifikator qoş',async()=>{
                const {data:factor,error:problem}=await sb.auth.mfa.enroll({factorType:'totp'});
                if (problem) throw problem;
                host.replaceChildren(node('p','Şəxsi autentifikator tətbiqinizlə QR kodu oxudun.'));
                const qr=node('img');
                qr.alt='Autentifikatorun qoşulması üçün QR kod';
                qr.src=factor.totp.qr_code;
                host.append(qr);
                await verify(factor.id);
            });
        }
    }
    function acceptInvite(host) {
        const form=node('form'), token=field(form,'Birdəfəlik dəvət kodu','password',72);
        token.autocomplete='off';
        submit(form,'Dəvəti qəbul et',async()=>{
            await rpc('f1_staff_accept',{p_token:token.value.trim()});
            token.value='';
            await workspace();
        });
        host.append(form);
    }
    async function orders(host,cursor) {
        const [counts,rows]=await Promise.all([rpc('f1_work_counts'),rpc('f1_work_orders',{p_before:cursor})]);
        host.append(node('h3','Sifarişlər'));
        const summary=node('dl');
        summary.className='staff-counts';
        for (const key of ['pending_confirmation','confirmed','preparing','ready']) {
            const pair=node('div');
            pair.append(node('dt',statuses[key]),node('dd',String(counts[key]||0)));
            summary.append(pair);
        }
        host.append(summary);
        lastPending=counts.pending_confirmation || 0;
        for (const order of rows) {
            const item=entry(host,order.order_code+' · '+(statuses[order.status]||order.status),[order.customer_name,order.customer_phone,order.customer_email,order.address,order.delivery,order.total+' ₼'].filter(Boolean).join(' · '));
            for (const line of order.order_items || []) {
                item.append(node('span',line.product_name+' × '+line.qty));
                const c=line.customization || {};
                const files=c.uploads?.length ? c.uploads : [{path:c.imagePath}];
                for (const file of files) {
                    if (!isCustomerDesignPathOwnedBy(file.path,order.user_id)) continue;
                    button(item,'Dizayn faylını aç',async()=>{
                        const url=await storageService.createCustomerDesignSignedUrl(file.path,60);
                        const link=node('a','Fayla keç');
                        link.href=url; link.target='_blank'; link.rel='noopener noreferrer';
                        item.append(link);
                        setTimeout(()=>link.remove(),60_000);
                    });
                }
            }
            if (['completed','cancelled'].includes(order.status) || !allowed('orders.update_status')) continue;
            const select=node('select');
            select.setAttribute('aria-label','Sifariş statusu');
            for (const [value,label] of Object.entries(statuses)) {
                if (value!=='cancelled' || allowed('orders.cancel_paid')) select.add(new Option(label,value));
            }
            select.value=order.status;
            item.append(select);
            button(item,'Statusu saxla',async()=>{
                if (!confirm('Sifarişin statusu dəyişdirilsin?')) return;
                await rpc('admin_set_order_status',{p_order_id:order.id,p_status:select.value});
                await workspace('orders',cursor);
            });
        }
        if (!rows.length) host.append(node('p','Sifariş yoxdur.'));
        if (rows.length===25) button(host,'Sonrakı sifarişlər',()=>workspace('orders',rows.at(-1).id));
    }
    async function staff(host,offset) {
        const rows=await rpc('f1_staff_directory',{p_offset:offset});
        host.append(node('h3','Admin hesabları'));
        if (allowed('staff.create')) {
            const form=node('form'),name=field(form,'Ad və soyad','text',100),email=field(form,'Email','email',254);
            const output=node('output');
            submit(form,'Dəvət kodu yarat / yenilə',async()=>{
                if (!confirm('Bu ünvan üçün yeni 24 saatlıq dəvət yaradılsın?')) return;
                const code=await rpc('f1_staff_invite',{p_name:name.value,p_email:email.value});
                output.textContent='Kodu işçiyə məxfi kanalla çatdırın. Hesabına daxil olub #staff-invite səhifəsini açmalıdır. '+code;
            });
            form.append(output); host.append(form);
        } else host.append(node('p','Hesab əməliyyatları üçün iki mərhələli girişi yenidən təsdiqləyin.'));
        const table=node('table');
        const heading=table.createTHead().insertRow();
        for (const text of ['Əməkdaş','Rol və status','Giriş məlumatı','Əməliyyatlar']) {
            const th=node('th',text); th.scope='col'; heading.append(th);
        }
        const records=table.createTBody();
        host.append(table);
        for (const row of rows) {
            const tr=records.insertRow();
            const identity=tr.insertCell();
            identity.append(node('strong',row.full_name),node('small',row.email));
            tr.insertCell().append(node('span',row.role==='super_admin'?'Super Admin':'Admin'),node('small',accountStates[row.status]));
            tr.insertCell().append(node('small','Yaradılıb '+date(row.created_at)),node('small','Son giriş '+date(row.last_sign_in_at)));
            const item=tr.insertCell();
            button(item,'Fəaliyyət tarixçəsi',()=>workspace('audit',null,{actor:row.user_id}));
            if (row.role!=='admin' || !allowed('staff.disable')) continue;
            for (const [operation,label] of [['disable','Deaktiv et'],['reactivate','Aktiv et'],['revoke','Sessiyaları ləğv et']]) {
                if (operation==='disable' && row.status!=='active' || operation==='reactivate' && row.status!=='disabled') continue;
                button(item,label,async()=>{
                    if (!confirm(row.full_name+' — '+label+'?')) return;
                    const reason=operation==='disable'?prompt('Deaktivasiya səbəbi') : null;
                    if (operation==='disable' && !reason?.trim()) return;
                    await rpc('f1_staff_manage',{p_target:row.user_id,p_operation:operation,p_reason:reason});
                    await workspace('staff',offset);
                });
            }
        }
        if (rows.length===30) button(host,'Növbəti səhifə',()=>workspace('staff',offset+30));
    }
    async function audit(host,cursor,filter) {
        const form=node('form'), action=field(form,'Əməliyyat adı','search',100);
        action.required=false; action.value=filter?.action || '';
        submit(form,'Axtar',()=>workspace('audit',null,{...filter,action:action.value.trim() || null}));
        host.append(form);
        const rows=await rpc('f1_staff_log',{p_before:cursor,p_action:filter?.action||null,p_actor:filter?.actor||null});
        for (const row of rows) entry(host,row.action+' · '+date(row.occurred_at),[row.actor_role,row.resource,row.resource_id,row.before_state,row.after_state].filter(Boolean).join(' · '));
        if (!rows.length) host.append(node('p','Qeyd tapılmadı.'));
        if (rows.length===30) button(host,'Əvvəlki qeydlər',()=>workspace('audit',rows.at(-1).event_id,filter));
    }
    async function open() {
        if (!state.authUser) { ctx.openLogin(); return; }
        if (!dialog.open) dialog.showModal();
        try { await workspace(location.hash==='#staff-invite'?'invite':'orders'); }
        catch { notify('Paneli açmaq mümkün olmadı. Yenidən daxil olun.'); }
    }
    ctx.openAdmin=open;
    const businessModal = document.getElementById('adminModal');
    const businessReadActions = new Set([
        'switchAdminView','setAdminDashboardRange','loadAdminDashboard','loadAdminProducts','loadAdminOrders',
        'loadAdminReviews','loadAdminCustomers','loadSiteSettings','renderAdminOrders','renderAdminCustomers',
        'renderAdminProducts','renderAdminReviews','openAdminCustomerOrders','closeAdminCustomerDetails',
        'copyAdminOrderSummary','closeAdmin','toggleAdminSidebar','logoutProfile'
    ]);
    const controls = '[data-action],[data-actions],[data-submit-action],[data-change-action],[data-input-action],[data-enter-action]';
    function requiresBusinessWrite(element) {
        return Object.entries(element.dataset).some(([key,action]) =>
            key === 'actions' || (['action','submitAction','changeAction','inputAction','enterAction'].includes(key)
                && !businessReadActions.has(action)));
    }
    const stepUp = node('button','Dəyişiklik etmək üçün MFA ilə təsdiqlə');
    stepUp.type = 'button';
    stepUp.onclick = async () => {
        ctx.closeAdmin();
        if (!dialog.open) dialog.showModal();
        try { await workspace('mfa'); } catch { notify('MFA təsdiqi açılmadı.'); }
    };
    businessModal.querySelector('.admin-main').prepend(stepUp);
    function syncBusinessControls() {
        const writable = ctx.isAdminUser();
        stepUp.hidden = writable;
        for (const el of businessModal.querySelectorAll(controls)) {
            if (!requiresBusinessWrite(el)) continue;
            if (!writable && !el.hasAttribute('hidden')) {
                el.setAttribute('data-hidden-for-mfa','1');
                el.setAttribute('hidden','');
            } else if (writable && el.hasAttribute('data-hidden-for-mfa')) {
                el.removeAttribute('data-hidden-for-mfa');
                el.removeAttribute('hidden');
            }
        }
    }
    // Lists re-render while the same dialog is open. Apply the gate to new controls too.
    new MutationObserver(() => {
        if (businessModal.classList.contains('open')) syncBusinessControls();
    }).observe(businessModal,{childList:true,subtree:true});
    for (const type of ['click','submit','input','change','keydown']) {
        businessModal.addEventListener(type,event=>{
            if (!(event.target instanceof Element)) return;
            const el=event.target.closest(controls);
            if (!el || ctx.isAdminUser() || !requiresBusinessWrite(el)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
        },true);
    }
    let openedRoute='';
    ctx.syncStaffRoute=()=>{
        if (!['#staff','#staff-invite'].includes(location.hash)) { openedRoute=''; return; }
        if (state.authUser && openedRoute!==location.hash && !dialog.open) {
            openedRoute=location.hash;
            void open();
        }
    };
    window.addEventListener('hashchange',()=>{ if (['#staff','#staff-invite'].includes(location.hash)) open(); });
    let identity;
    sb.auth.onAuthStateChange((event,session)=>{
        const next=session?.user.id;
        if (identity && identity!==next) {
            const hadStaffData=Boolean(state.authUser?.staff?.role || access.role || state.adminOrders.length || state.adminCustomers.length);
            state.adminOrders=[]; state.adminCustomers=[]; state.adminReviews=[]; state.adminProducts=[];
            state.adminCustomerDesignSignedUrlCache.clear();
            clearPanel();
            if (dialog.open) dialog.close();
            if (hadStaffData) setTimeout(()=>location.reload(),0);
        }
        identity=next;
    });
    // Poll only an open workspace. Ordinary staff never subscribe to full order rows.
    setInterval(async()=>{
        const businessOpen=document.getElementById('adminModal')?.classList.contains('open');
        if (document.hidden || !(dialog.open && access.role || businessOpen)) return;
        const previous=JSON.stringify(access);
        try {
            await refresh();
            if (businessOpen) {
                if (!allowed('finance.read')) location.reload();
                else syncBusinessControls();
                return;
            }
            if (previous!==JSON.stringify(access)) { await workspace(); return; }
            if (page==='orders' && allowed('orders.notifications')) {
                const counts=await rpc('f1_work_counts');
                const pending=counts.pending_confirmation||0;
                if (lastPending!==null && pending>lastPending) notify('Yeni sifariş var. Siyahını yeniləmək üçün Sifarişlər düyməsini seçin.');
                lastPending=pending;
            }
        } catch {
            clearPanel();
            dialog.close();
            if (businessOpen) location.reload();
        }
    },30_000);
}
