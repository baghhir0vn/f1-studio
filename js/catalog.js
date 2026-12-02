import { safeHttpUrl, safeResourceUrl } from './security.js';
import { persist, escapeHTML, money, normalizeText, showToast } from './ui.js';
import { state as s, ctx } from './state.js';
import { CONFIG } from './config.js';
import { buildProductCustomizationWhatsAppLink, buildPublicProductUrl, normalizeProductWhatsAppNumber } from './product-whatsapp.js?v=2';
const WHATSAPP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 11.5a8.5 8.5 0 0 1-12.6 7.4L3 20l1.2-4.6A8.5 8.5 0 1 1 20.5 11.5Z"></path><path d="M8.5 8.3c.3-.6.6-.6 1-.6h.4l1 2.3-.8.8c.7 1.3 1.5 2.1 2.8 2.7l.8-.8 2.2 1c.1.4 0 .8-.2 1.1-.4.5-1 .8-1.7.7-2.5-.4-5.7-3.3-6.3-5.7-.2-.6.1-1.2.8-1.5Z"></path></svg>';
function setProductWhatsAppButton(button, product) {
    button.classList.add('product-whatsapp-btn');
    button.classList.remove('add', 'product-add-btn');
    button.dataset.productId = String(product.id ?? '');
    button.setAttribute('aria-label', `${product.name} üçün WhatsApp-da fərdiləşdirmə sorğusu göndər`);
    button.innerHTML = `${WHATSAPP_ICON}<span>WhatsApp-da fərdiləşdir</span>`;
}
export function initCatalog() {
    s.showAllProducts = s.showAllProducts === true;
    let productDeepLinkHandled = false;
    let productWhatsAppSettingsState = ctx.getSiteSettingsLoadState?.() || 'idle';
    const synonymMap = {
        "lipa":[1,2], "nömrə":[1,2], "nomre":[1,2], "alışqan":[3], "domino":[4], "taxta":[4,5,6,12],
        "lazer":[4,5,6,12], "masaüstü":[6], "saat":[7,8], "qol saatı":[8], "şəkil":[9], "3x4":[9],
        "foto":[9], "banner":[10], "vinil":[10], "stiker":[11], "brelok":[11], "maket":[12]
    };
    function getProduct(id){ return s.products.find(p => p.id === Number(id)); }
    function applyProductWhatsAppAvailability(button, product) {
        const outOfStock = button.dataset.productOutOfStock === 'true';
        button.removeAttribute('aria-busy');
        button.removeAttribute('title');
        if (outOfStock) {
            button.disabled = true;
            button.innerHTML = '<span>Stokda yoxdur</span>';
            button.setAttribute('aria-label', `${product.name}: stokda yoxdur`);
            return;
        }

        if (productWhatsAppSettingsState === 'idle' || productWhatsAppSettingsState === 'loading') {
            button.disabled = true;
            button.setAttribute('aria-busy', 'true');
            button.title = 'Mağazanın WhatsApp nömrəsi yüklənir.';
            button.setAttribute('aria-label', `${product.name} üçün WhatsApp nömrəsi yüklənir`);
            button.innerHTML = `${WHATSAPP_ICON}<span>Yüklənir…</span>`;
            return;
        }

        const phone = normalizeProductWhatsAppNumber(CONFIG.whatsappNumber);
        if (productWhatsAppSettingsState !== 'ready' || !phone) {
            const message = productWhatsAppSettingsState === 'error'
                ? 'WhatsApp ayarlarını yükləmək mümkün olmadı. Yenidən yoxlamaq üçün düyməyə basın.'
                : productWhatsAppSettingsState === 'empty' || !CONFIG.whatsappNumber
                    ? 'Mağazanın WhatsApp nömrəsi təyin edilməyib.'
                    : 'Mağazanın WhatsApp nömrəsi düzgün formatda deyil.';
            button.disabled = false;
            button.title = message;
            button.setAttribute('aria-label', `${product.name} üçün WhatsApp hazır deyil. ${message}`);
            button.innerHTML = `${WHATSAPP_ICON}<span>WhatsApp hazır deyil</span>`;
            return;
        }

        button.disabled = false;
        button.setAttribute('aria-label', `${product.name} üçün WhatsApp-da fərdiləşdirmə sorğusu göndər`);
        button.innerHTML = `${WHATSAPP_ICON}<span>WhatsApp-da fərdiləşdir</span>`;
    }
    function updateProductWhatsAppAvailability(state) {
        productWhatsAppSettingsState = state || 'error';
        document.querySelectorAll('.product-whatsapp-btn[data-product-id]').forEach(button => {
            const product = getProduct(button.dataset.productId);
            if (product) applyProductWhatsAppAvailability(button, product);
        });
    }
    function clearProductDeepLink() {
        const url = new URL(window.location.href);
        if (!url.searchParams.has('product')) return;
        url.searchParams.delete('product');
        window.history.replaceState(window.history.state, '', url.href);
    }
    function openProductFromDeepLink() {
        if (productDeepLinkHandled || !s.serverCatalogReady) return;
        const url = new URL(window.location.href);
        const productId = url.searchParams.get('product');
        if (productId === null) {
            productDeepLinkHandled = true;
            return;
        }

        productDeepLinkHandled = true;
        const product = getProduct(productId);
        if (!product) {
            clearProductDeepLink();
            showToast('Bu məhsul hazırda tapılmadı. Kataloqu yeniləyib yenidən cəhd edin.');
            return;
        }
        openProductModal(product.id);
    }
    function renderCatalogSkeleton() {
        const grid = document.getElementById("grid");
        if (!grid) return;
        grid.classList.add("catalog-skeleton-grid");
        grid.innerHTML = Array.from({length: 6}, () => `
            <article class="product product-skeleton" aria-hidden="true">
                <div class="pic skeleton-block"></div>
                <div class="info">
                    <div class="skeleton-line skeleton-title"></div>
                    <div class="skeleton-line skeleton-meta"></div>
                    <div class="skeleton-line skeleton-price"></div>
                    <div class="skeleton-button"></div>
                </div>
            </article>
        `).join("");
    }
    const picker = document.getElementById("designPicker");
    const pickerSelect = document.getElementById("designPickerProduct");
    const pickerStart = document.getElementById("designPickerStart");
    const pickerStatus = document.getElementById("designPickerStatus");
    const pickerRetry = document.getElementById("designPickerRetry");
    let catalogState = "loading";
    function refreshDesignPicker() {
        const previous = pickerSelect.value;
        pickerSelect.replaceChildren();
        const products = s.serverCatalogReady ? s.products.filter(p =>
            p.customizable && (p.stockQuantity == null || p.stockQuantity > 0)
        ) : [];
        for (const product of products) {
            pickerSelect.add(new Option(product.name + " · " + money(product.price), String(product.id)));
        }
        if (products.some(p => String(p.id) === previous)) pickerSelect.value = previous;
        pickerSelect.disabled = pickerStart.disabled = !products.length;
        pickerRetry.hidden = catalogState !== "error";
        pickerStatus.textContent = products.length ? "" : catalogState === "error"
            ? "Kataloqu yükləmək mümkün olmadı." : !s.serverCatalogReady
            ? "Məhsullar yüklənir…" : "Hazırda fərdiləşdirmə üçün məhsul yoxdur.";
    }
    document.querySelectorAll("[data-design-picker]").forEach(link => {
        link.addEventListener("click", event => {
            event.preventDefault();
            refreshDesignPicker();
            ctx.openDialog("designPicker", pickerSelect.disabled ? ".close" : "select");
        });
    });
    ctx.closeDesignPicker = () => ctx.closeDialog("designPicker");
    pickerStart.addEventListener("click", () => {
        const product = getProduct(pickerSelect.value);
        if (!s.serverCatalogReady || !product?.customizable || (product.stockQuantity != null && product.stockQuantity <= 0)) {
            refreshDesignPicker();
            return;
        }
        ctx.openCustomization(product);
        if (document.getElementById("customModal").classList.contains("open")) ctx.closeDesignPicker();
    });

    function clearCatalogSkeleton() {
        const grid = document.getElementById("grid");
        grid?.classList.remove("catalog-skeleton-grid");
    }
    async function loadServerProducts(force=false) {
        catalogState = "loading";
        if (picker.classList.contains("open")) refreshDesignPicker();
        const status=document.getElementById("catalogStatus");
        if(status && !s.serverCatalogReady){
            status.className="notice catalog-status catalog-status-loading";
            status.style.display="block";
            status.setAttribute("aria-busy","true");
            status.innerHTML='<span class="status-spinner" aria-hidden="true"></span><span><b>Kataloq yenilənir…</b><small>Aktual məhsul və stok məlumatları gətirilir.</small></span>';
        } else if(status && force){
            status.className="notice catalog-status catalog-status-loading";
            status.style.display="block";
            status.setAttribute("aria-busy","true");
            status.innerHTML='<span class="status-spinner" aria-hidden="true"></span><span><b>Kataloq yenilənir…</b><small>Aktual məhsul və stok məlumatları yoxlanılır.</small></span>';
        }
        if (!s.serverCatalogReady) renderCatalogSkeleton();
        try {
            const data = await ctx.api("/api/products");
            if(Array.isArray(data.products) && data.products.length){
                s.products=data.products;
                s.serverCatalogReady=true;
                if(status){status.style.display="none";status.setAttribute("aria-busy","false");status.innerHTML="";status.className="notice catalog-status";}
                ctx.updateProductStructuredData(s.products);
                ctx.render();
                ctx.updateAboutMetrics?.();
                openProductFromDeepLink();
            }else{
                s.serverCatalogReady=false;
                if(status){
                    status.className="notice catalog-status catalog-status-error";
                    status.style.display="block";
                    status.setAttribute("aria-busy","false");
                    status.innerHTML='<span class="status-icon" aria-hidden="true">!</span><span><b>Kataloq hazırda əlçatan deyil.</b><small>Bu ekrandakı ilkin məhsullar yalnız önbaxış üçündür; sifariş üçün aktual kataloqu yükləyin.</small></span><button type="button" class="status-retry" data-action="loadServerProducts">↻ Yenidən yoxla</button>';
                }
                ctx.render();
            }
        } catch (e) {
            s.serverCatalogReady=false;
            if(status){
                status.className="notice catalog-status catalog-status-error";
                status.style.display="block";
                status.setAttribute("aria-busy","false");
                status.innerHTML='<span class="status-icon" aria-hidden="true">!</span><span><b>Kataloq serverdən yüklənmədi.</b><small>Bağlantını yoxlayıb yenidən cəhd edə bilərsiniz.</small></span><button type="button" class="status-retry" data-action="loadServerProducts">↻ Yenidən yoxla</button>';
            }
            ctx.render();
            if(!s.catalogLoadErrorShown){s.catalogLoadErrorShown=true;console.error("F1 catalog load error",e);}
        } finally {
            catalogState = s.serverCatalogReady ? "ready" : "error";
            if (picker.classList.contains("open")) refreshDesignPicker();
        }
    }
    async function loadServerReviews() {
        try {
            const data = await ctx.api("/api/reviews");
            if (Array.isArray(data.reviews)) {
                s.localReviews = data.reviews;
                s.serverReviewsLoaded = true;
                ctx.renderReviews();
                ctx.updateAboutMetrics?.();
            }
        } catch (_) {}
    }
    function openProductModal(id, e) {
        if(!ctx.ensureCatalogReady()) return;
        if (e && e.target.closest("button")) return;
        const p = ctx.getProduct(id); if (!p) return;
        closeProductSearch();
        document.getElementById("modalProdTitle").textContent = p.name;
        document.getElementById("modalProdDesc").textContent = p.desc;
        document.getElementById("modalProdPrice").textContent = money(p.price);
        const media = document.getElementById("modalProdMedia");
        ctx.renderProductMedia(media, p, true);
        const detail = document.getElementById("modalProdDesc");
        const existing = detail.parentElement.querySelectorAll(".product-meta");
        existing.forEach(el => el.remove());
        const meta = document.createElement("div");
        meta.className = "product-meta";
        ["material","size","productionTime","stock"].forEach((key, idx) => {
            const labels = ["Material", "Ölçü", "Hazırlanma", "Status"];
            const chip = document.createElement("span"); chip.className = "meta-chip"; chip.textContent = `${labels[idx]}: ${key==="stock" && p.stockQuantity!=null ? (Number(p.stockQuantity)>0 ? `${p.stockQuantity} ədəd` : "Stokda yoxdur") : p[key]}`; meta.appendChild(chip);
        });
        detail.insertAdjacentElement("afterend", meta);
        const btn = document.getElementById("modalAddToCartBtn");
        const customizeBtn = document.getElementById("modalCustomizeBtn");
        const actions = document.getElementById("productModalActions");
        const outOfStock=p.stockQuantity!=null && Number(p.stockQuantity)<=0;
        btn.disabled=outOfStock;
        btn.dataset.productOutOfStock=String(outOfStock);
        btn.style.opacity=outOfStock?".55":"1";
        btn.style.cursor=outOfStock?"not-allowed":"pointer";
        if(p.customizable){
            setProductWhatsAppButton(btn,p);
            applyProductWhatsAppAvailability(btn,p);
            btn.onclick = () => openProductWhatsApp(p, btn);
        }else{
            btn.classList.remove("product-whatsapp-btn");
            delete btn.dataset.productId;
            delete btn.dataset.productOutOfStock;
            btn.removeAttribute("aria-busy");
            btn.removeAttribute("title");
            btn.classList.add("add");
            btn.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h2l1.6 10.2a2 2 0 0 0 2 1.8h7.9a2 2 0 0 0 1.9-1.5L20 8H6"></path><circle cx="9" cy="19" r="1"></circle><circle cx="17" cy="19" r="1"></circle></svg><span>Səbətə at</span>';
            btn.setAttribute("aria-label",`${p.name} səbətə əlavə et`);
            btn.onclick=()=>{if(outOfStock)return;ctx.closeProductModal();ctx.add(p.id,{skipCustomization:true});};
        }
        customizeBtn.hidden=!p.customizable;
        customizeBtn.disabled=outOfStock;
        customizeBtn.setAttribute("aria-hidden",String(!p.customizable));
        customizeBtn.onclick=()=>{
            if(outOfStock || !p.customizable) return;
            try { ctx.openCustomization(p); }
            catch (error) {
                console.error("F1 Studio product customization failed to open", error);
                showToast("Fərdiləşdirmə açıla bilmədi. Səhifəni yeniləyib yenidən cəhd edin.");
                return;
            }
            // Keep the product context visible until the editor confirms it has
            // opened. If catalog/session state blocks the transition, the
            // customer stays on the product instead of landing on the homepage.
            if(document.getElementById("customModal")?.classList.contains("open")) ctx.closeProductModal();
        };
        actions?.classList.toggle("product-modal-only-cart",!p.customizable);
        ctx.openDialog("productModal", ".close");
    }
    function closeProductModal() {
        ctx.closeDialog("productModal");
        clearProductDeepLink();
    }
    function openProductWhatsApp(product, trigger) {
        if (!product || !String(product.name || '').trim()) {
            showToast("Məhsul məlumatı tapılmadı.");
            return false;
        }
        if (trigger?.disabled || trigger?.dataset.whatsappBusy === "true") return false;

        if (productWhatsAppSettingsState === 'error') {
            showToast('WhatsApp ayarlarını yükləmək mümkün olmadı. Yenidən cəhd edilir; hazır olduqda düyməyə yenidən basın.');
            ctx.loadSiteSettings?.(true);
            return false;
        }
        if (productWhatsAppSettingsState !== 'ready') {
            showToast(productWhatsAppSettingsState === 'empty'
                ? 'Mağazanın WhatsApp nömrəsi təyin edilməyib.'
                : 'WhatsApp ayarları hələ hazır deyil. Bir az sonra yenidən cəhd edin.');
            return false;
        }
        if (!normalizeProductWhatsAppNumber(CONFIG.whatsappNumber)) {
            showToast(CONFIG.whatsappNumber
                ? 'Mağazanın WhatsApp nömrəsi düzgün formatda deyil.'
                : 'Mağazanın WhatsApp nömrəsi təyin edilməyib.');
            return false;
        }

        const productUrl = buildPublicProductUrl(product, CONFIG.siteUrl);
        if (!productUrl) {
            showToast("Məhsul linki hazırda qurulmayıb. Sayt ünvanı konfiqurasiyasını yoxlayın.");
            return false;
        }
        const link = buildProductCustomizationWhatsAppLink(product, CONFIG.whatsappNumber, productUrl);
        if (!link) {
            showToast(CONFIG.whatsappNumber ? "WhatsApp nömrəsi düzgün konfiqurasiya edilməyib." : "WhatsApp nömrəsi hazırda təyin edilməyib.");
            return false;
        }

        // Keep the user's click as the direct activation for the universal WhatsApp URL.
        window.open(link.url, "_blank", "noopener,noreferrer");

        if (trigger) {
            trigger.dataset.whatsappBusy = "true";
            trigger.disabled = true;
            window.setTimeout(() => {
                if (!trigger.isConnected) return;
                delete trigger.dataset.whatsappBusy;
                trigger.disabled = false;
            }, 900);
        }
        return true;
    }
    function renderProductMedia(box, p, large=false) {
        box.innerHTML="";
        box.classList.remove("media-loading");
        const gallery=(Array.isArray(p.images)&&p.images.length?p.images:[p.image]).map(url=>safeResourceUrl(url,{allowData:false,allowBlob:false,allowRelative:true})).filter(Boolean).slice(0,6);
        if (large) {
            const note = box.parentElement.querySelector(".product-modal-gallery-note");
            if (note) note.hidden = gallery.length < 2;
        }
        if(!gallery.length){
            box.innerHTML=`<div class="product-media-fallback" style="width:100%;height:100%;"><div class="emoji">${escapeHTML(p.emoji)}</div><span>Foto faylı əlavə edilməyib</span></div>`;
            return;
        }
        if(!large){
            const img=document.createElement("img");
            box.classList.add("media-loading");
            img.alt=p.name; img.loading="lazy"; img.decoding="async";
            img.style.cssText="width:100%;height:100%;object-fit:cover";
            img.onload=()=>{if(box.contains(img))box.classList.remove("media-loading");};
            img.onerror=()=>{if(!box.contains(img))return;box.classList.remove("media-loading");box.innerHTML=`<div class="product-media-fallback"><div class="emoji">${escapeHTML(p.emoji)}</div><span>Foto faylı açılmadı</span></div>`;};
            img.src=gallery[0];
            box.appendChild(img);
            return;
        }
        // Native horizontal scrolling keeps vertical modal scrolling available.
        const main=document.createElement("div");
        main.className="product-gallery-main product-gallery-carousel";
        const track=document.createElement("div");
        track.className="product-gallery-track";
        track.tabIndex=0;
        track.setAttribute("role","region");
        track.setAttribute("aria-label",p.name+" — məhsul şəkilləri");
        const count=document.createElement("span");
        count.className="product-gallery-count";
        count.setAttribute("role","status");
        count.setAttribute("aria-live","polite");
        const controls=document.createElement("div");
        controls.className="product-gallery-controls";
        const prev=document.createElement("button");
        const next=document.createElement("button");
        for(const [button,label,symbol] of [[prev,"Əvvəlki şəkil","‹"],[next,"Növbəti şəkil","›"]]){
            button.type="button";
            button.className="product-gallery-arrow";
            button.textContent=symbol;
            button.setAttribute("aria-label",label);
        }
        const dots=document.createElement("div");
        dots.className="product-gallery-dots";
        controls.append(prev,dots,next);
        let current=0;
        const slides=[];
        const indicators=[];
        function loadSlide(index){
            const slide=slides[index];
            if(!slide || slide.loaded) return;
            slide.loaded=true;
            const image=document.createElement("img");
            image.alt=p.name+" — şəkil "+(index+1);
            image.loading="eager";
            image.decoding="async";
            image.fetchPriority=index===0?"high":"low";
            image.draggable=false;
            slide.element.classList.add("media-loading");
            image.onload=()=>slide.element.classList.remove("media-loading");
            image.onerror=()=>{
                slide.element.classList.remove("media-loading");
                const fallback=document.createElement("div");
                fallback.className="product-media-fallback";
                fallback.textContent="Foto faylı açılmadı";
                slide.element.replaceChildren(fallback);
            };
            slide.element.appendChild(image);
            image.src=gallery[index];
        }
        function update(index){
            current=Math.max(0,Math.min(index,gallery.length-1));
            count.textContent=(current+1)+"/"+gallery.length;
            prev.disabled=current===0;
            next.disabled=current===gallery.length-1;
            indicators.forEach((dot,i)=>{
                dot.classList.toggle("active",i===current);
                dot.setAttribute("aria-current",i===current?"true":"false");
            });
            loadSlide(current);
            loadSlide(current+1);
            loadSlide(current-1);
        }
        function go(index){
            const target=Math.max(0,Math.min(index,gallery.length-1));
            if(track.clientWidth>0){
                const left=target*track.clientWidth;
                // Instant movement prevents repeated clicks during animation
                // from selecting a stale slide; touch scrolling remains native.
                if(typeof track.scrollTo==="function") track.scrollTo({left,behavior:"auto"});
                else track.scrollLeft=left;
            }
            update(target);
        }
        gallery.forEach((_,index)=>{
            const slide=document.createElement("div");
            slide.className="product-gallery-slide";
            slide.setAttribute("role","group");
            slide.setAttribute("aria-label",(index+1)+"/"+gallery.length);
            track.appendChild(slide);
            slides.push({element:slide,loaded:false});
            const dot=document.createElement("button");
            dot.type="button";
            dot.className="product-gallery-dot";
            dot.setAttribute("aria-label","Şəkil "+(index+1));
            dot.onclick=()=>go(index);
            indicators.push(dot);
            dots.appendChild(dot);
        });
        prev.onclick=()=>go(current-1);
        next.onclick=()=>go(current+1);
        track.addEventListener("scroll",()=>{
            if(track.clientWidth>0) update(Math.round(track.scrollLeft/track.clientWidth));
        },{passive:true});
        track.addEventListener("keydown",event=>{
            if(event.key==="ArrowLeft"||event.key==="ArrowRight"||event.key==="Home"||event.key==="End"){
                event.preventDefault();
                go(event.key==="Home"?0:event.key==="End"?gallery.length-1:current+(event.key==="ArrowLeft"?-1:1));
            }
        });
        main.append(track,count);
        box.appendChild(main);
        if(gallery.length>1) box.appendChild(controls);
        update(0);
    }
    function toggleFav(id, event) {
        event?.stopPropagation();
        const n = Number(id);
        s.favs = s.favs.includes(n) ? s.favs.filter(x => x !== n) : [...s.favs, n];
        persist("f1Favs", s.favs); ctx.render();
    }
    function updateFavCount() { document.getElementById("favCount").textContent = s.favs.length; }
    let searchOpener = null;
    function focusProductSearch() {
        const panel=document.getElementById("catalogSearchPanel");
        const input=document.getElementById("search");
        if(panel){
            searchOpener=document.activeElement;
            panel.hidden=false;
            panel.setAttribute("aria-hidden","false");
            document.body.classList.add("catalog-search-open");
            requestAnimationFrame(()=>input?.focus({preventScroll:true}));
        }else if(input){
            input.focus({preventScroll:true});
            document.getElementById("products")?.scrollIntoView({behavior:"smooth",block:"start"});
        }
    }
    function closeProductSearch() {
        const panel=document.getElementById("catalogSearchPanel");
        if(!panel || panel.hidden) return;
        panel.hidden=true;
        panel.setAttribute("aria-hidden","true");
        document.body.classList.remove("catalog-search-open");
        if(searchOpener?.isConnected) searchOpener.focus({preventScroll:true});
        searchOpener=null;
    }
    function submitProductSearch() {
        ctx.closeCategoryPage?.(false);
        s.showAllProducts=true;
        closeProductSearch();
        ctx.render();
        document.getElementById("products")?.scrollIntoView({behavior:"smooth",block:"start"});
    }
    function showAllProducts() {
        ctx.closeCategoryPage?.(false);
        s.showAllProducts=true;
        s.viewingFavs=false; s.smartFilterActive=false; s.activeCat=""; s.activeTag="";
        document.getElementById("search").value="";
        ctx.render();
        document.getElementById("products")?.scrollIntoView({behavior:"smooth",block:"start"});
    }
    function showFavorites() {
        ctx.closeCategoryPage?.(false);
        s.showAllProducts=true;
        s.viewingFavs = true; s.smartFilterActive = false; s.activeCat = ""; s.activeTag = "";
        document.getElementById("search").value = "";
        ctx.render(); document.getElementById("products").scrollIntoView({ behavior:"smooth", block:"start" });
    }
    function applySmartFilter() {
        ctx.closeCategoryPage?.(false);
        s.smartFilterActive = true; s.viewingFavs = false; s.activeCat = ""; s.activeTag = "";
        ctx.render(); document.getElementById("products").scrollIntoView({ behavior:"smooth", block:"start" });
    }
    function clearFilters() {
        if (ctx.categoryPageIsOpen?.()) { ctx.clearCategoryPageFilters?.(); return; }
        s.smartFilterActive = false; s.viewingFavs = false; s.activeCat = ""; s.activeTag = ""; s.showAllProducts=false;
        ["smartPrice","smartPerson","smartType","search"].forEach(id => {
            const input = document.getElementById(id);
            if (input) input.value = "";
        });
        ctx.render();
    }
    function filterByTag(tag) { ctx.closeCategoryPage?.(false); s.showAllProducts=true; s.activeTag = tag; s.activeCat = ""; s.viewingFavs = false; s.smartFilterActive = false; document.getElementById("search").value=""; ctx.render(); document.getElementById("products").scrollIntoView({behavior:"smooth", block:"start"}); }
    function filterCat(cat) { s.showAllProducts=true; s.activeCat = cat || ""; s.activeTag = ""; s.viewingFavs=false; s.smartFilterActive=false; document.getElementById("search").value=""; ctx.openCategoryPage?.(cat || ""); ctx.render(); document.getElementById("categoryPageView")?.scrollIntoView({behavior:"smooth", block:"start"}); }
    function matchesSearch(p,q) {
        if (!q) return true;
        const hay = normalizeText([p.name,p.desc,p.cat,p.material,...Object.keys(synonymMap).filter(k => synonymMap[k].includes(p.id))].join(" "));
        return hay.includes(normalizeText(q));
    }
    function renderCategories() {
        const grid = document.getElementById("categoryGrid");
        if (!grid) return;
        const products = Array.isArray(s.products) ? s.products : [];
        const categories = new Map();
        products.forEach(product => {
            const name = String(product.cat || "").trim();
            if (!name) return;
            if (!categories.has(name)) categories.set(name, []);
            categories.get(name).push(product);
        });
        const cards = [];
        categories.forEach((items, name) => {
            const card = document.createElement("button");
            card.type = "button";
            card.className = "cat category-card";
            card.setAttribute("data-action", "filterCat");
            card.setAttribute("data-action-args", JSON.stringify([name]));
            card.setAttribute("aria-pressed", String(s.activeCat === name));
            const photo = document.createElement("span");
            photo.className = "category-photo";
            photo.setAttribute("aria-hidden", "true");
            const imageProduct = items.find(product => {
                const source = Array.isArray(product.images) && product.images.length ? product.images[0] : product.image;
                return !!safeResourceUrl(source, {allowData:false, allowBlob:false, allowRelative:true});
            });
            const source = imageProduct && (Array.isArray(imageProduct.images) && imageProduct.images.length ? imageProduct.images[0] : imageProduct.image);
            const imageUrl = safeResourceUrl(source, {allowData:false, allowBlob:false, allowRelative:true});
            if (imageUrl) {
                const image = document.createElement("img");
                image.src = imageUrl;
                image.alt = "";
                image.loading = "lazy";
                image.decoding = "async";
                photo.appendChild(image);
            } else {
                const icon = document.createElement("span");
                icon.className = "category-fallback-emoji";
                icon.textContent = items[0]?.emoji || "✦";
                photo.appendChild(icon);
            }
            const title = document.createElement("b");
            title.textContent = name;
            const count = document.createElement("small");
            count.className = "category-count";
            count.textContent = `${items.length} məhsul`;
            card.setAttribute("aria-label", `${name} — ${items.length} məhsul`);
            card.append(photo, title, count);
            cards.push(card);
        });
        if (products.length) {
            const more = document.createElement("button");
            more.type = "button";
            more.className = "cat category-card category-card-all";
            more.setAttribute("data-action", "filterCat");
            more.setAttribute("data-action-args", JSON.stringify([""]));
            more.setAttribute("aria-pressed", String(!s.activeCat));
            const photo = document.createElement("span");
            photo.className = "category-photo";
            photo.setAttribute("aria-hidden", "true");
            const icon = document.createElement("span");
            icon.className = "category-fallback-emoji";
            icon.textContent = "▦";
            photo.appendChild(icon);
            const title = document.createElement("b");
            title.textContent = "Daha çox";
            const count = document.createElement("small");
            count.className = "category-count";
            count.textContent = `${products.length} məhsul`;
            more.setAttribute("aria-label", `Bütün məhsullar — ${products.length} məhsul`);
            more.append(photo, title, count);
            cards.push(more);
        }
        grid.replaceChildren(...cards);
    }
    function updateCategoryCounts() {
        const buttons = document.querySelectorAll('.categories .cat[data-action="filterCat"]');
        buttons.forEach(btn => {
            const args = btn.getAttribute('data-action-args') || '';
            let cat = '';
            try { cat = JSON.parse(args.replace(/&quot;/g, '"'))[0] || ''; } catch (_) {}
            const count = cat ? s.products.filter(p => p.cat === cat).length : s.products.length;
            let badge = btn.querySelector('.category-count');
            if (!badge) { badge = document.createElement('span'); badge.className = 'category-count'; btn.appendChild(badge); }
            badge.textContent = `${count} məhsul`;
            btn.setAttribute('aria-label', `${cat || 'Bütün məhsullar'} — ${count} məhsul`);
        });
    }
    function render() {
        renderCategories();
        const q = document.getElementById("search").value;
        const sort = document.getElementById("sort").value;
        let list = [...s.products];
        const titleEl = document.getElementById("sectionTitle");
        if (s.viewingFavs) {
            list = list.filter(p => s.favs.includes(p.id));
            titleEl.innerHTML = `❤️ Sevimlilərim <button data-action="clearFilters" style="margin-left:12px;font-size:13px;padding:6px 14px;border-radius:8px;border:1px solid var(--line);background:var(--card);cursor:pointer;color:var(--ink);">Bütün məhsullar</button>`;
        } else if (s.smartFilterActive) {
            const price = document.getElementById("smartPrice").value;
            const person = document.getElementById("smartPerson").value;
            const type = document.getElementById("smartType").value;
            if (price === "0-20") list = list.filter(p => p.price <= 20);
            if (price === "20-50") list = list.filter(p => p.price > 20 && p.price <= 50);
            if (price === "50+") list = list.filter(p => p.price > 50);
            if (person) list = list.filter(p => p.tags?.includes(person));
            if (type) list = list.filter(p => p.cat === type);
            list = list.filter(p => ctx.matchesSearch(p,q));
            titleEl.innerHTML = `🔎 Axtarış Nəticələri <button data-action="clearFilters" style="margin-left:12px;font-size:13px;padding:6px 14px;border-radius:8px;border:1px solid var(--line);background:var(--card);cursor:pointer;color:var(--ink);">Filtri təmizlə</button>`;
        } else if (s.activeTag) {
            list = list.filter(p => p.tags?.includes(s.activeTag) && ctx.matchesSearch(p,q));
            titleEl.innerHTML = `🎁 Seçilmiş Hədiyyələr <button data-action="clearFilters" style="margin-left:12px;font-size:13px;padding:6px 14px;border-radius:8px;border:1px solid var(--line);background:var(--card);cursor:pointer;color:var(--ink);">Bütün məhsullar</button>`;
        } else {
            list = list.filter(p => (!s.activeCat || p.cat === s.activeCat) && ctx.matchesSearch(p,q));
            titleEl.textContent = q.trim() ? "Axtarış nəticələri" : s.showAllProducts ? "Bütün məhsullar" : (s.homepageContent?.shopSectionTitle || "Seçilmiş Məhsullar");
        }
        if (!s.showAllProducts && !s.viewingFavs && !s.smartFilterActive && !s.activeTag && !s.activeCat && !q.trim()) {
            list = list.filter(p => {
                const sources = [...(Array.isArray(p.images) ? p.images : []), p.image];
                return sources.some(source => !!safeResourceUrl(source, {allowData:false, allowBlob:false, allowRelative:true}));
            }).slice(0, 5);
        }
        if (sort === "low") list.sort((a,b) => a.price-b.price);
        if (sort === "high") list.sort((a,b) => b.price-a.price);
        updateCategoryCounts();
        ctx.drawGrid(list); ctx.updateFavCount(); ctx.renderReviews(); ctx.categoryPageRefresh?.();
    }
    function drawGrid(list, grid = document.getElementById("grid")) {
        if (!grid) return;
        clearCatalogSkeleton();
        if (!list.length) {
            const hasFilters = s.viewingFavs || s.smartFilterActive || s.activeTag || s.activeCat || document.getElementById("search").value.trim();
            if (!hasFilters && !s.serverCatalogReady && !s.catalogLoadErrorShown) {
                grid.classList.add("catalog-skeleton-grid");
                grid.innerHTML = Array.from({length: 5}, () => '<article class="product product-skeleton" aria-hidden="true"><div class="pic skeleton-block"></div><div class="info"><div class="skeleton-line skeleton-title"></div><div class="skeleton-line skeleton-meta"></div><div class="skeleton-line skeleton-price"></div></div></article>').join("");
                return;
            }
            grid.innerHTML = `<div class="catalog-empty-state"><div class="empty-icon" aria-hidden="true">${hasFilters ? "⌕" : "◌"}</div><div><b>${hasFilters ? "Uyğun məhsul tapılmadı" : "Hazırda məhsul görünmür"}</b><span>${hasFilters ? "Axtarış və filtr meyarlarını dəyişib yenidən yoxlaya bilərsən." : "Kataloq yenilənəndən sonra məhsullar burada görünəcək."}</span></div>${hasFilters ? '<button type="button" class="empty-action" data-action="clearFilters">Filtrləri təmizlə</button>' : '<button type="button" class="empty-action" data-action="loadServerProducts">↻ Kataloqu yenilə</button>'}</div>`;
            return;
        }
        clearCatalogSkeleton();
        grid.innerHTML = "";
        list.forEach(p => {
            const article = document.createElement("article"); article.className="product"; article.id=`product-${p.id}`; article.setAttribute("tabindex","0"); article.setAttribute("role","button"); article.setAttribute("aria-label",`${p.name} detallarını aç`); article.onclick = e => ctx.openProductModal(p.id,e); article.onkeydown=e=>{if((e.key==="Enter"||e.key===" ") && !e.target.closest("button")){e.preventDefault();ctx.openProductModal(p.id,e);}};
            if (p.badge) { const b=document.createElement("span"); b.className="badge"; b.textContent=p.badge; article.appendChild(b); }
            const fav=document.createElement("button"); fav.className="fav-btn"; fav.type="button"; fav.textContent=s.favs.includes(p.id)?"❤️":"🤍"; fav.setAttribute("aria-label", s.favs.includes(p.id)?"Sevimlilərdən sil":"Sevimlilərə əlavə et"); fav.onclick=e=>ctx.toggleFav(p.id,e); article.appendChild(fav);
            const pic=document.createElement("div"); pic.className="pic"; ctx.renderProductMedia(pic,p);
            const picOverlay=document.createElement("div"); picOverlay.className="pic-overlay";
            const quick=document.createElement("span"); quick.className="quick-view"; quick.textContent="Baxışa keç →"; picOverlay.appendChild(quick); pic.appendChild(picOverlay);
            article.appendChild(pic);
            const info=document.createElement("div"); info.className="info";
            const h3=document.createElement("h3"); h3.textContent=p.name; info.appendChild(h3);
            const categoryRow=document.createElement("div"); categoryRow.className="product-category-row";
            const small=document.createElement("small"); small.className="product-category"; small.textContent=p.desc || p.cat; categoryRow.appendChild(small);
            if (p.customizable) { const customPill=document.createElement("span"); customPill.className="custom-pill"; customPill.textContent="✨ Fərdi"; categoryRow.appendChild(customPill); }
            info.appendChild(categoryRow);
            const meta=document.createElement("div"); meta.className="product-meta";
            const c1=document.createElement("span"); c1.className="meta-chip"; c1.textContent=p.customizable?"Fərdi dizayn":"Standart"; meta.appendChild(c1);
            const c2=document.createElement("span"); c2.className="meta-chip"; c2.textContent=p.productionTime; meta.appendChild(c2);
            if(p.stockQuantity!=null){
                const qty=Number(p.stockQuantity);
                const c3=document.createElement("span"); c3.className="meta-chip";
                c3.textContent=qty>0?(qty<=5?`Az qalıb: ${qty}`:`Stok: ${qty}`):"Stokda yoxdur";
                c3.classList.toggle("stock-low",qty>0 && qty<=5);
                c3.classList.toggle("stock-out",qty<=0);
                meta.appendChild(c3);
            }
            info.appendChild(meta);
            const price=document.createElement("div"); price.className="price"; price.textContent=money(p.price); info.appendChild(price);
            const outOfStock=p.stockQuantity!=null && Number(p.stockQuantity)<=0;
            const cardActions=document.createElement("div"); cardActions.className="product-card-actions";
            const addBtn=document.createElement("button");
            addBtn.type="button";
            addBtn.disabled=outOfStock;
            addBtn.style.opacity=outOfStock?".55":"1";
            addBtn.style.cursor=outOfStock?"not-allowed":"pointer";
            if(p.customizable){
                setProductWhatsAppButton(addBtn,p);
                addBtn.dataset.productOutOfStock=String(outOfStock);
                applyProductWhatsAppAvailability(addBtn,p);
                addBtn.onclick=e=>{e.stopPropagation();openProductWhatsApp(p,addBtn)};
            }else{
                addBtn.className="add product-add-btn";
                addBtn.textContent=outOfStock?"Stokda yoxdur":"🛒 Səbətə at";
                addBtn.setAttribute("aria-label",outOfStock?`${p.name}: stokda yoxdur`:`${p.name} səbətə əlavə et`);
                addBtn.onclick=e=>{e.stopPropagation();if(!outOfStock)ctx.add(p.id,{skipCustomization:true})};
            }
            cardActions.appendChild(addBtn); info.appendChild(cardActions);
            article.appendChild(info); grid.appendChild(article);
        });
    }
    function add(id, options={}) {
        if(!ctx.ensureCatalogReady()) return;
        const p=ctx.getProduct(id); if(!p) return;
        const current=s.cart.filter(i=>i.id===p.id).reduce((sum,i)=>sum+(Number(i.qty)||0),0);
        if(p.stockQuantity!=null && current >= Number(p.stockQuantity)) return showToast("Bu məhsul üçün stok limiti dolub.");
        if(p.stockQuantity!=null && Number(p.stockQuantity)<=0) return showToast("Bu məhsul hazırda stokda yoxdur.");
        if(p.customizable && !options?.skipCustomization){ ctx.openCustomization(p.id); return; }
        const item=s.cart.find(i=>i.id===p.id && !i.customization);
        item ? item.qty++ : s.cart.push({id:p.id,qty:1,lineId:ctx.makeClientId(`line-${p.id}`),customization:null});
        ctx.saveCart(); ctx.openCart();
        showToast(`${p.name} səbətə əlavə olundu.`);
    }
    function saveCart(){ persist("f1Cart",s.cart); ctx.updateCount(); }
    function updateCount(){ document.getElementById("count").textContent=s.cart.reduce((sum,i)=>sum+Math.max(0,Number(i.qty)||0),0); }
    document.addEventListener("keydown", event => {
        if (event.key === "Escape") closeProductSearch();
    });
    Object.assign(ctx, {
    getProduct,
    loadServerProducts,
    loadServerReviews,
    openProductModal,
    closeProductModal,
    renderProductMedia,
    toggleFav,
    updateFavCount,
    showFavorites,
    applySmartFilter,
    clearFilters,
    filterByTag,
    filterCat,
    matchesSearch,
    render,
    focusProductSearch,
    closeProductSearch,
    submitProductSearch,
    showAllProducts,
    renderCategories,
    updateCategoryCounts,
    drawGrid,
    add,
    openProductWhatsApp,
    updateProductWhatsAppAvailability,
    saveCart,
    updateCount
    });
}
