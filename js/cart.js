import { persist, escapeHTML, money, isValidPhone, showToast } from './ui.js';
import { safeUserError, sanitizeDesignPreview, sanitizeStoredCart } from './security.js';
import { CONFIG } from './config.js';
import { normalizeProductWhatsAppNumber } from './product-whatsapp.js?v=2';
import { storageService } from './services/storage-service.js';
import { state as s, ctx } from './state.js';
export function initCart() {
    let checkoutBusy=false;
    let lastOrderCode="";
    let receiptOwner="";
    let uncertainOrder=false;
    const ownerKey=()=>String(s.authUser?.id||"guest");
    function restoreReceipt(){
        try{
            const receipt=JSON.parse(sessionStorage.getItem("f1CheckoutReceiptV2")||"null");
            if(receipt?.owner===ownerKey() && /^F1-[A-Za-z0-9-]{1,80}$/.test(receipt.code)){
                lastOrderCode=receipt.code;receiptOwner=receipt.owner;
            }
        }catch(_){}
    }
    function showLastOrder(box){
        restoreReceipt();
        if(!lastOrderCode || receiptOwner!==ownerKey()) return;
        const row=document.createElement("div"); row.className="cart-item";
        const info=document.createElement("div"); info.style.flex="1";
        const label=document.createElement("b"); label.textContent=(CONFIG.securityPreview?"TEST bazasında sifariş: ":"Son sifariş: ")+lastOrderCode;
        const detail=document.createElement("p");
        detail.textContent=CONFIG.securityPreview?"Sifariş yalnız test bazasına yazılıb. Real WhatsApp mesajı göndərilməyib.":"Sifariş yaradılıb, təsdiq gözləyir. WhatsApp mesajını göndərməyi unutmayın.";
        const retry=document.createElement("button"); retry.type="button"; retry.className="cart-edit";
        retry.textContent="WhatsApp-ı yenidən aç";
        retry.onclick=()=>{
            const phone=CONFIG.securityPreview?"12025550100":normalizeProductWhatsAppNumber(CONFIG.whatsappNumber);
            if(!phone || ctx.getSiteSettingsLoadState?.()!=="ready") return showToast("WhatsApp ayarları hazır deyil. Yenidən cəhd edin.");
            const url="https://wa.me/"+phone+"?text="+encodeURIComponent("Salam! F1 Studio sifarişimi dəqiqləşdirmək istəyirəm. Sifariş kodu: "+lastOrderCode);
            if(CONFIG.securityPreview) return showToast("TEST: WhatsApp-a real mesaj göndərilmir.");
            window.open(url,"_blank","noopener,noreferrer");
        };
        const dismiss=document.createElement("button"); dismiss.type="button"; dismiss.className="cart-edit";
        dismiss.textContent="Bağla";
        dismiss.onclick=()=>{lastOrderCode="";try{sessionStorage.removeItem("f1CheckoutReceiptV2");}catch(_){}ctx.renderCart();};
        info.append(label,detail,retry,dismiss); row.appendChild(info); box.appendChild(row);
    }
    function normalizeCartLines(){
        const before = JSON.stringify(s.cart);
        s.cart = sanitizeStoredCart(s.cart);
        if (JSON.stringify(s.cart) !== before) persist("f1Cart", s.cart);
    }
    function openCart() { ctx.renderCart(); ctx.openDialog("modal", ".close"); }
    function closeCart() { ctx.closeDialog("modal"); }
    function handleDeliveryChange(){
        const select=document.getElementById("deliveryOption"), pickup=select.value==="pickup";
        const address=document.getElementById("address"), unknown=document.getElementById("unknownAddress"), label=document.getElementById("unknownAddressLabel");
        if(pickup){ unknown.checked=false; unknown.disabled=true; address.disabled=true; address.value=""; address.placeholder="Mağazadan götürüləcək — ünvan tələb olunmur."; label.style.opacity=".5"; }
        else { unknown.disabled=false; label.style.opacity="1"; ctx.toggleAddress(false); }
        ctx.updateTotal();
    }
    function toggleAddress(fromUser=true){
        const checked=document.getElementById("unknownAddress").checked, address=document.getElementById("address");
        address.disabled=checked;
        if(checked){ address.value=""; address.placeholder="Ünvanı telefonla dəqiqləşdirəcəyik."; }
        else address.placeholder="Çatdırılma ünvanı və ya xüsusi qeyd";
        if(fromUser) ctx.updateTotal();
    }
    function renderCart(){
        const box=document.getElementById("cartItems");
        box.innerHTML="";
        if(!s.cart.length){ box.innerHTML='<p style="text-align:center;color:var(--muted);padding:30px 0;">Səbətiniz hazırda boşdur.</p>'; }
        showLastOrder(box);
        s.cart.forEach(i=>{
            const p=s.serverCatalogReady ? ctx.getProduct(i.id) : null;
            const row=document.createElement("div"); row.className="cart-item";
            if(!p){
                const info=document.createElement("div"); info.style.flex="1";
                const label=document.createElement("b");
                label.textContent=s.serverCatalogReady ? "Məhsul artıq mövcud deyil" : "Məhsul məlumatı gözlənilir";
                const detail=document.createElement("p");
                detail.textContent=s.serverCatalogReady ? "Sifarişi davam etdirmək üçün bu məhsulu səbətdən çıxarın." : "Kataloqu yenilədikdən sonra məhsulun vəziyyəti yoxlanılacaq.";
                info.append(label,detail);
                if(s.serverCatalogReady){
                    const remove=document.createElement("button");
                    remove.type="button"; remove.className="cart-edit";
                    remove.textContent="Səbətdən çıxar";
                    remove.onclick=()=>{
                        // Preserve uploaded design files; removal here only affects the local cart.
                        s.cart=s.cart.filter(line=>line.lineId!==i.lineId);
                        ctx.saveCart(); ctx.renderCart();
                    };
                    info.appendChild(remove);
                }
                row.appendChild(info); box.appendChild(row); return;
            }
            const mini=document.createElement("div"); mini.className="mini"; ctx.renderProductMedia(mini,p); row.appendChild(mini);
            const info=document.createElement("div"); info.style.flex="1";
            const name=document.createElement("b"); name.textContent=p.name; info.appendChild(name);
            const unit=document.createElement("div"); unit.style.cssText="color:var(--accent);font-weight:600;margin:4px 0;"; unit.textContent=money(p.price); info.appendChild(unit);
            if(i.customization){
                const c=i.customization;
                const previewData=sanitizeDesignPreview(c.previewData);
                if(previewData){
                    const previewWrap=document.createElement("div"); previewWrap.className="cart-design-preview";
                    const previewLabel=document.createElement("small"); previewLabel.textContent="Dizayn önizləməsi"; previewWrap.appendChild(previewLabel);
                    const preview=document.createElement("img"); preview.className="cart-design-preview-image"; preview.alt=`${p.name} üçün dizayn önizləməsi`; preview.src=previewData;
                    preview.onerror=()=>previewWrap.remove();
                    previewWrap.appendChild(preview); info.appendChild(previewWrap);
                }
                const custom=document.createElement("div"); custom.className="cart-custom";
                const details=[];
                if(c.productContext?.variantId) details.push(`<b>Variant:</b> ${escapeHTML(c.productContext.variantId)}`);
                else if(c.productContext?.sku) details.push(`<b>SKU:</b> ${escapeHTML(c.productContext.sku)}`);
                if(c.text) details.push(`<b>Yazı:</b> ${escapeHTML(c.text)}`);
                if(c.color) details.push(`<b>Rəng:</b> ${escapeHTML(c.color)}`);
                if(c.size) details.push(`<b>Ölçü:</b> ${escapeHTML(c.sizeValue?`${c.size} (${c.sizeValue})`:c.size)}`);
                if(c.font) details.push(`<b>Şrift:</b> ${escapeHTML(c.font)}`);
                if(c.imageName) details.push(`<b>Şəkil:</b> ${escapeHTML(c.imageName)}`);
                if(Array.isArray(c.uploads)&&c.uploads.length>1) details.push(`<b>Fayllar:</b> ${c.uploads.length} fayl`);
                if(c.note) details.push(`<b>Qeyd:</b> ${escapeHTML(c.note)}`);
                if(c.layout){
                    const layers=Array.isArray(c.layout.layers)?c.layout.layers:null;
                    const hasText=layers?layers.some(layer=>layer.type==='text'&&layer.visible!==false&&String(layer.text||'').trim()):String(c.layout.text?.text||'').trim();
                    const hasImage=!!c.imageName&&c.layout.image?.visible!==false;
                    const hasDecor=!!layers?.some(layer=>layer.type==='ornament'&&layer.visible!==false);
                    const parts=[hasText?'mətn':'',hasImage?(c.imageType==='application/pdf'?'fayl':'şəkil'):'',hasDecor?'dekor':''].filter(Boolean);
                    details.push(`<b>Design Studio:</b> ${parts.length?escapeHTML(parts.join(' + ')):'quruluş yadda saxlanılıb'}`);
                }
                custom.innerHTML=details.join("<br>");
                info.appendChild(custom);
                const edit=document.createElement("button"); edit.className="cart-edit"; edit.type="button"; edit.textContent="✏️ Fərdiləşdirməni dəyiş"; edit.onclick=()=>ctx.openCustomization(p.id,i.lineId); info.appendChild(edit);
            }
            const qty=document.createElement("div"); qty.className="qty";
            [["−",-1],["+",1]].forEach(([label,delta])=>{ const b=document.createElement("button"); b.type="button"; b.textContent=label; b.onclick=()=>ctx.change(i.lineId,delta); qty.appendChild(b); if(delta===-1){const s=document.createElement("span");s.style.margin="0 8px";s.style.fontWeight="600";s.textContent=i.qty;qty.appendChild(s);} });
            info.appendChild(qty); row.appendChild(info);
            const sum=document.createElement("b"); sum.textContent=money(p.price*i.qty); row.appendChild(sum); box.appendChild(row);
        });
        document.getElementById("wrapContainer").style.display=s.cart.length?"flex":"none";
        ctx.handleDeliveryChange();
        document.getElementById("orderForm").style.display=s.cart.length && document.getElementById("orderForm").style.display!=="none" ? "grid":"none";
    }
    function updateTotal(){
        let total=s.cart.reduce((sum,i)=>{const p=ctx.getProduct(i.id);return sum+(p?p.price*i.qty:0)},0);
        if(document.getElementById("giftWrap").checked && s.cart.length) total += CONFIG.giftWrap;
        const select=document.getElementById("deliveryOption");
        if(select && s.cart.length) total += CONFIG.delivery[select.value] || 0;
        const incomplete=s.cart.length && (!s.serverCatalogReady || s.cart.some(i=>!ctx.getProduct(i.id)));
        document.getElementById("total").textContent=incomplete?"Cəmi: məhsullar yoxlanılmalıdır":s.cart.length?`Cəmi: ${money(total)}`:"";
    }
    function validateCartStock(){
        const totals=new Map();
        for(const item of s.cart){
            const qty=Number(item.qty);
            if(!Number.isInteger(qty) || qty<1 || qty>99) return {ok:false,item,message:"Səbətdə etibarsız məhsul miqdarı var."};
            totals.set(item.id,(totals.get(item.id)||0)+qty);
        }
        for(const [productId,qty] of totals){
            const product=ctx.getProduct(productId);
            if(!product) return {ok:false,item:s.cart.find(i=>i.id===productId),message:"Səbətdəki məhsullardan biri artıq mövcud deyil."};
            if(product.stockQuantity!=null && qty>Number(product.stockQuantity)){
                return {ok:false,item:s.cart.find(i=>i.id===productId),message:`${product.name} üçün stok yenilənib. Səbətdəki ümumi miqdarı azaldın.`};
            }
        }
        return {ok:true};
    }
    function change(lineId,d){
        const item=s.cart.find(i=>i.lineId===lineId); if(!item) return;
        const product=ctx.getProduct(item.id);
        if(d>0 && product?.stockQuantity!=null){
            const totalQty=s.cart.filter(i=>i.id===item.id).reduce((sum,i)=>sum+(Number(i.qty)||0),0);
            if(totalQty >= Number(product.stockQuantity)) return showToast("Bu məhsul üçün stok limiti dolub.");
        }
        item.qty += d;
        if(item.qty<=0){
            const paths=[item.customization?.imagePath,...(item.customization?.uploads||[]).map(upload=>upload?.path)].filter(Boolean);
            s.cart=s.cart.filter(i=>i.lineId!==lineId);
            if(paths.length) storageService.removeCustomerDesigns([...new Set(paths)]).catch(()=>{});
        }
        ctx.saveCart(); ctx.renderCart();
    }
    function clearCart(){
        if(!s.cart.length) return;
        const paths=s.cart.flatMap(i=>[i.customization?.imagePath,...(i.customization?.uploads||[]).map(upload=>upload?.path)]).filter(Boolean);
        s.cart=[]; ctx.saveCart();
        if(paths.length) storageService.removeCustomerDesigns(paths).catch(()=>{});
        document.getElementById("orderForm").style.display="none";
        document.getElementById("giftWrap").checked=false;
        document.getElementById("name").value="";
        document.getElementById("phone").value="";
        document.getElementById("address").value="";
        ctx.renderCart();
        showToast("Səbət təmizləndi.");
    }
    function validateOrder(){
        const name=document.getElementById("name").value.trim(), phone=document.getElementById("phone").value.trim(), address=document.getElementById("address").value.trim();
        const delivery=document.getElementById("deliveryOption").value, unknown=document.getElementById("unknownAddress").checked;
        if(name.length<2) return "Adınızı və soyadınızı daxil edin.";
        if(!isValidPhone(phone)) return "Telefon nömrəsini düzgün daxil edin.";
        if(delivery!=="pickup" && !unknown && address.length<5) return "Çatdırılma ünvanını daxil edin və ya 'ünvanı bilmirəm' seçin.";
        return "";
    }
    function getEstimatedOrderTotal(){
        let total=s.cart.reduce((sum,i)=>{const p=ctx.getProduct(i.id);return sum+(p?p.price*i.qty:0)},0);
        if(document.getElementById("giftWrap").checked && s.cart.length) total += CONFIG.giftWrap;
        const select=document.getElementById("deliveryOption");
        if(select && s.cart.length) total += CONFIG.delivery[select.value] || 0;
        return total;
    }
    function buildEnhancedWhatsAppUrl(baseUrl,orderCode=""){
        try{
            const url=new URL(baseUrl);
            const lines=["Salam! F1 Studio-dan sifariş vermək istəyirəm."];
            if(orderCode) lines.push(`Sifariş kodu: ${orderCode}`);
            lines.push("", "Məhsullar:");
            s.cart.forEach((i,idx)=>{
                const p=ctx.getProduct(i.id); if(!p) return;
                lines.push(`${idx+1}. ${p.name} × ${i.qty} — ${money(p.price*i.qty)}`);
                const c=i.customization;
                if(c){
                    if(c.productContext?.variantId) lines.push(`   • Variant: ${c.productContext.variantId}`);
                    else if(c.productContext?.sku) lines.push(`   • SKU: ${c.productContext.sku}`);
                    if(c.text) lines.push(`   • Yazı: ${c.text}`);
                    if(c.color) lines.push(`   • Rəng: ${c.color}`);
                    if(c.size) lines.push(`   • Ölçü: ${c.size}${c.sizeValue?` (${c.sizeValue})`:""}`);
                    if(c.font) lines.push(`   • Şrift: ${c.font}`);
                    if(c.imageName) lines.push(`   • Şəkil/Logo: ${c.imageName} (faylı WhatsApp-da ayrıca göndərəcəyəm)`);
                    if(c.note) lines.push(`   • Qeyd: ${c.note}`);
                }
            });
            const delivery=document.getElementById("deliveryOption").value;
            const deliveryLabel=delivery==="pickup"?"Mağazadan götürmə":delivery==="ganja"?"Gəncə daxili çatdırılma":"Rayonlara poçtla göndəriş";
            lines.push("",`Müştəri: ${ctx.customerNameSafe()}`,`Telefon: ${document.getElementById("phone").value.trim()}`,`Çatdırılma: ${deliveryLabel}`);
            if(delivery!=="pickup") lines.push(`Ünvan: ${document.getElementById("unknownAddress").checked?"Telefonla dəqiqləşdirilsin":document.getElementById("address").value.trim()}`);
            lines.push(`Hədiyyə qablaşdırması: ${document.getElementById("giftWrap").checked?`Bəli (+${money(CONFIG.giftWrap)})`:"Xeyr"}`,`Təxmini cəmi: ${money(ctx.getEstimatedOrderTotal())}`);
            if(url.searchParams.has("text") || url.searchParams.has("phone") || url.hostname.includes("wa.me")){
                url.searchParams.set("text",lines.join("\n"));
            } else {
                url.searchParams.set("text",lines.join("\n"));
            }
            return url.toString();
        }catch(_){ return baseUrl; }
    }
    function customerNameSafe(){return document.getElementById("name").value.trim();}
    // Dedicated checkout CAPTCHA: authentication CAPTCHA tokens must not be reused.
    let checkoutCaptchaToken = "";
    let checkoutCaptchaId = null;
    let checkoutCaptchaLoading = null;
    async function ensureCheckoutCaptcha(){
        const container = document.getElementById("checkoutCaptchaWidget");
        const status = document.getElementById("checkoutCaptchaStatus");
        if (!container || checkoutCaptchaId !== null) return;
        if (!checkoutCaptchaLoading) {
            checkoutCaptchaLoading = new Promise((resolve,reject)=>{
                if (window.turnstile?.render) return resolve(window.turnstile);
                const script = document.createElement("script");
                script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
                script.async = true;
                script.onload = () => window.turnstile?.render
                    ? resolve(window.turnstile) : reject(new Error("CAPTCHA_UNAVAILABLE"));
                script.onerror = () => reject(new Error("CAPTCHA_UNAVAILABLE"));
                document.head.appendChild(script);
            }).catch(error=>{checkoutCaptchaLoading=null;throw error;});
        }
        if(status) status.textContent="Təhlükəsizlik yoxlaması yüklənir...";
        try {
            const api=await checkoutCaptchaLoading;
            if(checkoutCaptchaId !== null) return;
            checkoutCaptchaId=api.render(container,{
                sitekey:CONFIG.securityPreview ? "0x4AAAAAAGeYy8jl5Uog8mPm" : CONFIG.turnstileSiteKey,
                action:"order_checkout",
                theme:"auto",
                callback:token=>{
                    checkoutCaptchaToken=typeof token==="string"?token:"";
                    if(status) status.textContent=checkoutCaptchaToken
                        ?"Təhlükəsizlik yoxlaması tamamlandı.":"Yoxlamanı tamamlayın.";
                },
                "expired-callback":()=>{
                    checkoutCaptchaToken="";
                    if(status) status.textContent="Yoxlamanın vaxtı bitdi. Yenidən təsdiqləyin.";
                },
                "error-callback":()=>{
                    checkoutCaptchaToken="";
                    if(status) status.textContent="Təhlükəsizlik yoxlaması alınmadı. Səhifəni yeniləyin.";
                }
            });
            if(checkoutCaptchaId === null || checkoutCaptchaId === undefined){
                throw new Error("CAPTCHA_UNAVAILABLE");
            }
            if(status) status.textContent="Sifarişdən əvvəl təhlükəsizlik yoxlamasını tamamlayın.";
        } catch {
            checkoutCaptchaId=null;
            checkoutCaptchaToken="";
            if(status) status.textContent="Təhlükəsizlik yoxlaması hazır deyil. Səhifəni yeniləyin.";
        }
    }
    function resetCheckoutCaptcha(){
        checkoutCaptchaToken="";
        if(checkoutCaptchaId !== null && window.turnstile?.reset){
            try{window.turnstile.reset(checkoutCaptchaId);}catch(_){}
        }
    }
    async function checkout(){
        if(checkoutBusy) return;
        if(uncertainOrder) return showToast("Əvvəlki sifarişin nəticəsi məlum deyil. Təkrar sifarişdən əvvəl mağaza ilə dəqiqləşdirin.");
        if(!ctx.ensureCatalogReady()) return;
        if(!s.cart.length) return showToast(lastOrderCode?"Son sifariş artıq yaradılıb. WhatsApp-ı yuxarıdakı düymə ilə açın.":"Səbətiniz boşdur.");
        const form=document.getElementById("orderForm");
        if(form.style.display==="none"){
            form.style.display="grid";
            if(s.authUser){document.getElementById("name").value=s.authUser.name||"";document.getElementById("phone").value=s.authUser.phone||"";}
            ctx.handleDeliveryChange();
            void ensureCheckoutCaptcha();
            return;
        }
        if(!checkoutCaptchaToken){void ensureCheckoutCaptcha();return showToast("Sifariş üçün təhlükəsizlik yoxlamasını tamamlayın.");}
        const error=ctx.validateOrder(); if(error) return showToast(error);
        if(s.cart.length>50) return showToast("Bir sifarişdə maksimum 50 məhsul sətri ola bilər.");
        const whatsappPhone=CONFIG.securityPreview?"12025550100":normalizeProductWhatsAppNumber(CONFIG.whatsappNumber);
        if(!whatsappPhone || ctx.getSiteSettingsLoadState?.()!=="ready") return showToast("WhatsApp ayarları hazır deyil. Bir az sonra yenidən cəhd edin.");
        const button=document.querySelector('button[data-action="checkout"]');
        if(button?.disabled) return;
        const oldText=button?.textContent;
        if(button){button.disabled=true;button.textContent="⏳ Sifariş yoxlanılır...";}
        checkoutBusy=true;
        let popup;
        try { popup=window.open("about:blank","_blank"); } catch (_) {}
        if(!popup){
            checkoutBusy=false;
            resetCheckoutCaptcha();
            if(button){button.disabled=false;button.textContent=oldText||"WhatsApp ilə Sifariş Et";}
            return showToast("WhatsApp pəncərəsi brauzer tərəfindən bloklandı. Sayt üçün popup icazəsi verin.");
        }
        try { popup.document.title="F1 Studio — WhatsApp sifarişi"; popup.opener=null; } catch (_) {}
        const deliverySelect=document.getElementById("deliveryOption"), delivery=deliverySelect.value, isWrap=document.getElementById("giftWrap").checked, unknown=document.getElementById("unknownAddress").checked;
        const customerName=document.getElementById("name").value.trim(), customerPhone=document.getElementById("phone").value.trim();
        const address=delivery==="pickup"?"":(unknown?"":document.getElementById("address").value.trim());
        let createdOrderCode="";
        let requestStarted=false;
        const originalOwner=ownerKey();
        const originalCart=JSON.stringify(s.cart);
        const formUnchanged=()=>document.getElementById("deliveryOption").value===delivery && document.getElementById("giftWrap").checked===isWrap && document.getElementById("unknownAddress").checked===unknown && document.getElementById("name").value.trim()===customerName && document.getElementById("phone").value.trim()===customerPhone && (delivery==="pickup"||unknown||document.getElementById("address").value.trim()===address);
        try {
            await ctx.loadServerProducts?.(true);
            if(!s.serverCatalogReady){
                popup.close();
                ctx.renderCart();
                return showToast("Aktual kataloq yoxlanılmadı. Sifariş yaradılmadı. Yenidən cəhd edin.");
            }
            ctx.normalizeCartLines?.();
            if(JSON.stringify(s.cart)!==originalCart || !formUnchanged() || ownerKey()!==originalOwner){popup.close();ctx.renderCart();return showToast("Səbət və ya sifariş məlumatı dəyişdi. Yenidən yoxlayın.");}
            if(!s.cart.length){ popup.close(); return showToast("Səbət yenilənib və artıq boşdur."); }
            const stockCheck=ctx.validateCartStock();
            if(!stockCheck.ok){
                popup.close();
                ctx.renderCart();
                return showToast(stockCheck.message);
            }
            if(s.authUser){
                const fresh=await ctx.api("/api/me");
                if(fresh?.user?.id!==s.authUser?.id || ownerKey()!==originalOwner){popup.close();return showToast("Hesab dəyişdi. Yenidən cəhd edin.");}
                s.authUser=fresh.user; s.profile=fresh.user;
                if(s.authUser?.blocked){ popup.close(); return showToast("Bu hesab bloklanıb. Sifariş yaratmaq mümkün deyil."); }
            }
            if(JSON.stringify(s.cart)!==originalCart || !formUnchanged() || ownerKey()!==originalOwner){popup.close();return showToast("Sifariş məlumatı dəyişdi. Yenidən cəhd edin.");}
            const submittedLines=s.cart.map(i=>({lineId:i.lineId,qty:i.qty,serialized:JSON.stringify(i)}));
            if(ctx.getSiteSettingsLoadState?.()!=="ready" || (!CONFIG.securityPreview && normalizeProductWhatsAppNumber(CONFIG.whatsappNumber)!==whatsappPhone)){popup.close();return showToast("WhatsApp ayarları dəyişdi. Yenidən cəhd edin.");}
            const draftUrl=ctx.buildWhatsAppUrl(whatsappPhone,"");
            if(!draftUrl || new URL(draftUrl).origin!=="https://wa.me" || new URL(draftUrl).pathname!=="/"+whatsappPhone){popup.close();return showToast("WhatsApp keçidi hazırlana bilmədi. Sifariş yaradılmadı.");}
            requestStarted=true;
            const result=await ctx.api("/api/orders",{method:"POST",body:JSON.stringify({
                items:s.cart.map(i=>({productId:Number(i.id),qty:Number(i.qty),customization:i.customization||null})),
                customer:{name:customerName,phone:customerPhone,email:s.authUser?.email||""},
                delivery,address,addressUnknown:unknown,giftWrap:isWrap,captchaToken:checkoutCaptchaToken,checkoutLineIds:submittedLines.map(line=>line.lineId)
            })});
            createdOrderCode=String(result?.order?.orderCode||"");
            if(!/^F1-[A-Za-z0-9-]{1,80}$/.test(createdOrderCode)) throw new Error("ORDER_RESPONSE_UNCERTAIN");
            lastOrderCode=createdOrderCode;
            receiptOwner=originalOwner;
            if(ownerKey()!==originalOwner){popup.close();return;}
            try{sessionStorage.setItem("f1CheckoutReceiptV2",JSON.stringify({owner:originalOwner,code:createdOrderCode}));}catch(_){}
            // Remove only unchanged submitted lines; leave unrelated new cart items intact.
            s.cart=s.cart.filter(i=>!submittedLines.some(line=>line.lineId===i.lineId&&line.serialized===JSON.stringify(i)));
            ctx.saveCart();
            const url=new URL(draftUrl);
            const original=url.searchParams.get("text")||"";
            const total=result.order.total_cents;
            const details=original.replace(/\nTəxmini cəmi:[^\n]*/,"");
            url.searchParams.set("text", "Sifariş kodu: "+createdOrderCode+"\n"+details+(Number.isSafeInteger(total)&&total>=0?"\nYekun məbləğ: "+money(total/100):""));
            if(formUnchanged()){
                document.getElementById("orderForm").style.display="none";
                document.getElementById("giftWrap").checked=false;
                ["name","phone","address"].forEach(id=>document.getElementById(id).value="");
            }
            ctx.renderCart();
            if(!popup.closed){try{if(CONFIG.securityPreview) popup.close(); else popup.location=url.toString();}catch(_){try{popup.close();}catch(_){}}}
            try{await ctx.renderOrderHistory();}catch(_){}
            showToast(CONFIG.securityPreview?"TEST: Sifariş yalnız test bazasında yaradıldı.":"Sifariş "+createdOrderCode+" yaradıldı. Təsdiq üçün WhatsApp mesajını göndərin.");
        } catch(e) {
            try{popup.close();}catch(_){}
            if(createdOrderCode && lastOrderCode===createdOrderCode){
                showToast("Sifariş "+createdOrderCode+" yaradılıb. WhatsApp-ı yenidən açmaq üçün səbətə baxın.");
                return;
            }
            const raw = safeUserError(e, "Sifariş göndərilmədi.");
            const messages={WHATSAPP_NOT_CONFIGURED:"WhatsApp nömrəsi serverdə hələ təyin edilməyib.",OUT_OF_STOCK:"Məhsul stokda kifayət qədər yoxdur. Səbəti yeniləyin.",PRODUCT_NOT_FOUND:"Məhsul artıq mövcud deyil. Səbəti yeniləyin.",ADDRESS_REQUIRED:"Çatdırılma ünvanını daxil edin.",INVALID_ORDER:"Sifariş məlumatlarını düzgün daxil edin.",INVALID_ORDER_ITEMS:"Sifariş məlumatları düzgün deyil.",AUTH_REQUIRED:"Hesaba giriş etmək lazımdır.",ORDER_RATE_LIMITED:"Çox sayda sifariş cəhdi oldu. Bir az sonra yenidən cəhd edin.",DESIGN_SCAN_REQUIRED:"Faylın təhlükəsizlik yoxlaması hələ tamamlanmayıb. Bir az sonra yenidən cəhd edin.",DESIGN_SCAN_REJECTED:"Fayl təhlükəsizlik yoxlamasından keçmədi. Başqa fayl seçin.",DESIGN_SCAN_UNAVAILABLE:"Faylın təhlükəsizlik yoxlaması hazır deyil. Bir az sonra yenidən cəhd edin."};
            const known=({CHECKOUT_NOT_CONFIGURED:'Test gateway üçün məxfi server ayarları çatışmır. Sifariş yaradılmadı.',CAPTCHA_REQUIRED:'Təhlükəsizlik yoxlamasını tamamlayın.',CAPTCHA_FAILED:'Təhlükəsizlik yoxlaması keçmədi. Yenidən yoxlayın.'})[String(e?.code || e?.message || '')] || messages[String(e?.code || e?.message || "")];
            if(requestStarted&&!known) uncertainOrder=true;
            showToast(known || (requestStarted?"Sifarişin nəticəsi təsdiqlənmədi. Təkrar sifarişdən əvvəl mağaza ilə dəqiqləşdirin.":raw));
            console.error("F1 order error", e);
        } finally {
            checkoutBusy=false;
            resetCheckoutCaptcha(); // Never reuse a potentially consumed token.
            if(button){button.disabled=false;button.textContent=oldText||"WhatsApp ilə Sifariş Et";}
        }
    }
    Object.assign(ctx, {
    normalizeCartLines,
    openCart,
    closeCart,
    handleDeliveryChange,
    toggleAddress,
    renderCart,
    updateTotal,
    change,
    clearCart,
    validateOrder,
    getEstimatedOrderTotal,
    buildEnhancedWhatsAppUrl,
    customerNameSafe,
    validateCartStock,
    checkout
    });
}
