import { safeHttpUrl, safeResourceUrl, safeUserError } from './security.js';
import { escapeHTML, money, normalizeText, showToast } from './ui.js';
import { authService } from './services/auth-service.js';
import { storageService } from './services/storage-service.js';
import { state as s, ctx } from './state.js';
import { ADMIN_API } from './admin-shared.js';
import { resolveProductImage } from './services/product-service.js';
import { SUPABASE_URL } from './config.js';
let productSaveBusy=false;
let productListReady=false;
const deletingProducts=new Set();
const allowedProductTypes=new Set(['image/jpeg','image/png','image/webp','image/gif','image/avif']);
async function loadAdminProducts(){
        try{
            const data=await ctx.adminApi(ADMIN_API.products);
            if(!Array.isArray(data.products)) throw new Error("PRODUCT_LIST_INVALID");
            s.adminProducts=data.products;
            productListReady=true;
            ctx.renderAdminProducts();
        }catch(e){
            productListReady=false;
            s.adminProducts=[]; ctx.renderAdminProducts();
            showToast("Məhsullar serverdən oxunmadı. Yenidən yükləyin.");
        }
    }
    function renderAdminProducts(){
        const body=document.getElementById("adminProductsBody"); if(!body)return;
        if(!productListReady){body.innerHTML='<tr><td colspan="6" class="admin-empty">Məhsul siyahısı serverdən təsdiqlənməyib. Yenidən yükləyin.</td></tr>';return;}
        const q=normalizeText(document.getElementById("adminProductSearch")?.value||"");
        const list=s.adminProducts.filter(p=>!q || normalizeText([p.name,p.cat,p.desc,p.material].join(" ")).includes(q));
        if(!list.length){body.innerHTML='<tr><td colspan="6" class="admin-empty">Məhsul tapılmadı.</td></tr>';return;}
        body.innerHTML=list.map(p=>{
            const qty=p.stockQuantity==null?null:Number(p.stockQuantity);
            const stockLabel=qty==null?escapeHTML(p.stock||"-"):(qty<=0?"Stokda yoxdur":(qty<=5?`<span class="stock-low">Az qalıb: ${qty}</span>`:`${qty} ədəd`));
            const galleryCount=Array.isArray(p.images)&&p.images.length?p.images.length:(p.image?1:0);
            return `<tr><td><div class="admin-product-thumb">${safeResourceUrl(p.image)?`<img loading="lazy" decoding="async" src="${escapeHTML(safeResourceUrl(p.image))}" alt="" style="width:100%;height:100%;object-fit:cover" data-fallback-emoji="${escapeHTML(p.emoji||"📦")}">`:escapeHTML(p.emoji||"📦")}</div></td><td><b>${escapeHTML(p.name)}</b><div class="admin-muted">${escapeHTML(p.badge||"")}${galleryCount?` · ${galleryCount} şəkil`:""}</div></td><td>${escapeHTML(p.cat||"")}</td><td>${money(p.price)}</td><td>${stockLabel}</td><td><div class="admin-actions"><button data-action="editAdminProduct" data-action-args='[${Number(p.id)}]'>✏️ Dəyiş</button><button class="danger" data-action="deleteAdminProduct" data-action-args='[${Number(p.id)}]'>🗑 Sil</button></div></td></tr>`;
        }).join("");
        body.querySelectorAll("img[data-fallback-emoji]").forEach(img=>{
            img.addEventListener("error",()=>{const emoji=img.dataset.fallbackEmoji||"📦"; const parent=img.parentNode; img.remove(); if(parent) parent.textContent=emoji;},{once:true});
        });
    }
    function clearAdminGalleryPreviewUrls(){
        s.adminGalleryPreviewUrls.forEach(u=>{try{URL.revokeObjectURL(u)}catch(_){}});
        s.adminGalleryPreviewUrls=[];
    }
    function renderAdminGalleryPreview(items=[]){
        const box=document.getElementById("adminProductGalleryPreview"); if(!box)return;
        box.innerHTML="";
        items.slice(0,6).forEach((item,idx)=>{
            const wrap=document.createElement("div"); wrap.className="admin-gallery-item";
            const img=document.createElement("img"); img.src=item.url; img.loading="lazy"; img.decoding="async"; img.alt=`Qalereya şəkli ${idx+1}`; wrap.appendChild(img);
            if(idx===0){const b=document.createElement("span");b.className="admin-gallery-badge";b.textContent="Əsas";wrap.appendChild(b);}
            box.appendChild(wrap);
        });
    }
    function revokeAdminImagePreview(){
        if(s.adminImagePreviewUrl){ URL.revokeObjectURL(s.adminImagePreviewUrl); s.adminImagePreviewUrl=null; }
    }
    function setAdminImagePreview(url, label="Şəkil yoxdur"){
        const box=document.getElementById("adminProductImagePreview"); if(!box)return;
        ctx.revokeAdminImagePreview();
        if(url){
            const img=document.createElement("img"); img.src=url; img.loading="eager"; img.decoding="async"; img.alt="Məhsul şəkli";
            img.onerror=()=>{box.textContent=label;};
            box.innerHTML=""; box.appendChild(img);
        } else {
            box.textContent=label;
        }
    }
    function handleAdminProductImage(input){
        const files=[...(input.files||[])];
        const status=document.getElementById("adminProductImageStatus");
        if(!files.length){ ctx.renderAdminGalleryPreview(s.adminExistingGallery.map(url=>({url,type:"existing"}))); if(status)status.textContent="Şəkil seçilməyib."; return; }
        const bad=files.find(f=>!allowedProductTypes.has(f.type));
        if(bad){ input.value=""; return showToast("Yalnız şəkil faylları seçin."); }
        const tooBig=files.find(f=>f.size>5*1024*1024);
        if(tooBig){ input.value=""; return showToast(`Şəkil 5 MB-dan böyük ola bilməz: ${tooBig.name}`); }
        const replace=!!document.getElementById("adminProductGalleryReplace")?.checked;
        const maxNew=replace?6:Math.max(0,6-s.adminExistingGallery.length);
        if(files.length>maxNew){ input.value=""; return showToast(replace?"Bir məhsul üçün maksimum 6 şəkil seçə bilərsiniz.":`Mövcud ${s.adminExistingGallery.length} şəkilə ən çox ${maxNew} yeni şəkil əlavə edə bilərsiniz.`); }
        if(document.getElementById("adminProductImage")) document.getElementById("adminProductImage").value="";
        ctx.clearAdminGalleryPreviewUrls();
        s.adminGalleryPreviewUrls=files.map(f=>URL.createObjectURL(f));
        const existing=replace?[]:s.adminExistingGallery;
        const previewItems=[...existing.map(url=>({url,type:"existing"})),...files.slice(0,Math.max(0,6-existing.length)).map((f,i)=>({url:s.adminGalleryPreviewUrls[i],type:"new",file:f}))];
        ctx.renderAdminGalleryPreview(previewItems);
        if(status) status.textContent=`${files.length} yeni şəkil seçildi · Yadda saxlayanda Supabase Storage-a yüklənəcək.`;
    }
    function clearAdminProductImage(){
        const url=document.getElementById("adminProductImage"); if(url)url.value="";
        const file=document.getElementById("adminProductImageFile"); if(file)file.value="";
        s.adminExistingGallery=[];
        const replace=document.getElementById("adminProductGalleryReplace"); if(replace)replace.checked=false;
        ctx.clearAdminGalleryPreviewUrls();
        ctx.renderAdminGalleryPreview([]);
        const status=document.getElementById("adminProductImageStatus"); if(status)status.textContent="Qalereya təmizləndi. Yadda saxlayanda məhsul şəkilsiz qalacaq.";
    }
    function storagePathFromPublicUrl(url,bucket){
        if(!url || !bucket) return "";
        try{
            const u=new URL(url,window.location.href);
            const marker=`/storage/v1/object/public/${bucket}/`;
            return u.origin===new URL(SUPABASE_URL).origin && u.pathname.startsWith(marker)?decodeURIComponent(u.pathname.slice(marker.length)):"";
        }catch(_){return "";}
    }
    async function removeStorageObjects(bucket,urls=[]){
        const paths=urls.map(u=>ctx.storagePathFromPublicUrl(u,bucket)).filter(Boolean);
        if(paths.length) await storageService.remove(bucket, paths);
    }
    async function uploadAdminProductImage(file){
        if(!file) return { url:"", path:"" };
        if(!ctx.isAdminUser()) throw new Error("ADMIN_REQUIRED");
        if(!allowedProductTypes.has(file.type)) throw new Error("IMAGE_ONLY");
        if(file.size>5*1024*1024) throw new Error("IMAGE_TOO_LARGE");
        const extMap={"image/jpeg":"jpg","image/png":"png","image/webp":"webp","image/gif":"gif","image/avif":"avif"};
        const ext=extMap[file.type] || (file.name.split(".").pop()||"jpg").toLowerCase().replace(/[^a-z0-9]/g,"") || "jpg";
        const token=(globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
        const path=`products/${token}.${ext}`;
        const status=document.getElementById("adminProductImageStatus");
        if(status)status.textContent="⏳ Şəkil Supabase Storage-a yüklənir...";
        const {data:authData}=await authService.getUser();
        if(!authData?.user) throw new Error("AUTH_REQUIRED");
        if(!ctx.isAdminUser()) throw new Error("ADMIN_REQUIRED");
        const uploaded=await storageService.uploadProductImage(path,file);
        const data={publicUrl:uploaded.url};
        if(status)status.textContent="✅ Şəkil yükləndi.";
        return { url:data.publicUrl, path };
    }
    function resetAdminProductImageUI(){
        const url=document.getElementById("adminProductImage"); if(url)url.value="";
        const file=document.getElementById("adminProductImageFile"); if(file)file.value="";
        const replace=document.getElementById("adminProductGalleryReplace"); if(replace)replace.checked=false;
        s.adminExistingGallery=[];
        ctx.clearAdminGalleryPreviewUrls();
        ctx.renderAdminGalleryPreview([]);
        const status=document.getElementById("adminProductImageStatus"); if(status)status.textContent="Kompüterdən bir neçə şəkil seçə bilərsən. Maksimum 6 şəkil, hər biri 5 MB.";
    }
    function newAdminProduct(){
        if(productSaveBusy) return;
        s.editingAdminProductId=null; document.getElementById("adminProductForm").style.display="grid"; document.getElementById("adminProductFormTitle").textContent="Yeni məhsul";
        ["adminProductId","adminProductName","adminProductPrice","adminProductEmoji","adminProductBadge","adminProductMaterial","adminProductTime","adminProductStock","adminProductStockQty","adminProductDesc","adminProductTags"].forEach(id=>document.getElementById(id).value="");
        document.getElementById("adminProductCat").value="Lazer & Taxta"; document.getElementById("adminProductCustom").checked=true;
        ctx.resetAdminProductImageUI();
        document.getElementById("adminProductName").focus();
    }
    function editAdminProduct(id){
        if(productSaveBusy || !productListReady) return;
        const p=s.adminProducts.find(x=>Number(x.id)===Number(id)); if(!p)return;
        s.editingAdminProductId=Number(id); document.getElementById("adminProductForm").style.display="grid"; document.getElementById("adminProductFormTitle").textContent="Məhsulu dəyiş";
        document.getElementById("adminProductId").value=p.id||""; document.getElementById("adminProductName").value=p.name||""; document.getElementById("adminProductPrice").value=p.price??""; document.getElementById("adminProductCat").value=p.cat||"Lazer & Taxta"; document.getElementById("adminProductImage").value=p.image||""; document.getElementById("adminProductEmoji").value=p.emoji||""; document.getElementById("adminProductBadge").value=p.badge||""; document.getElementById("adminProductMaterial").value=p.material||""; document.getElementById("adminProductTime").value=p.productionTime||""; document.getElementById("adminProductStock").value=p.stock||""; document.getElementById("adminProductStockQty").value=p.stockQuantity==null?"":String(p.stockQuantity); document.getElementById("adminProductDesc").value=p.desc||""; document.getElementById("adminProductTags").value=Array.isArray(p.tags)?p.tags.join(","):p.tags||""; document.getElementById("adminProductCustom").checked=p.customizable!==false;
        const file=document.getElementById("adminProductImageFile"); if(file)file.value="";
        const replace=document.getElementById("adminProductGalleryReplace"); if(replace)replace.checked=false;
        s.adminExistingGallery=(Array.isArray(p.images)&&p.images.length?p.images:[p.image||""]).filter(Boolean).slice(0,6);
        ctx.clearAdminGalleryPreviewUrls();
        ctx.renderAdminGalleryPreview(s.adminExistingGallery.map(url=>({url,type:"existing"})));
        const status=document.getElementById("adminProductImageStatus"); if(status)status.textContent=s.adminExistingGallery.length?`${s.adminExistingGallery.length} mövcud şəkil göstərilir. Yeni şəkillər əlavə edə və ya əvəz edə bilərsiniz.`:"Şəkil əlavə edilməyib. Kompüterdən seçə bilərsiniz.";
        document.getElementById("adminProductName").focus();
    }
    function cancelAdminProduct(){ if(productSaveBusy) return; s.editingAdminProductId=null; ctx.resetAdminProductImageUI(); document.getElementById("adminProductForm").style.display="none"; }
    function collectAdminProduct(){
        const manualRaw=document.getElementById("adminProductImage").value.trim();
        const manualImage=manualRaw ? resolveProductImage(manualRaw) : "";
        if(manualRaw && !manualImage) throw new Error("INVALID_IMAGE_URL");
        const stockQtyRaw=document.getElementById("adminProductStockQty")?.value.trim()||""; const stockQuantity=stockQtyRaw===""?null:Number(stockQtyRaw); if(stockQuantity!=null && (!Number.isInteger(stockQuantity)||stockQuantity<0)) throw new Error("INVALID_STOCK_QUANTITY");
        const priceRaw=document.getElementById("adminProductPrice").value.trim();
        if(!priceRaw || !Number.isFinite(Number(priceRaw)) || Number(priceRaw)<0 || Number(priceRaw)>10000000) throw new Error("INVALID_PRICE");
        return {name:document.getElementById("adminProductName").value.trim(),price:Number(priceRaw),cat:document.getElementById("adminProductCat").value,image:manualImage,images:[],emoji:document.getElementById("adminProductEmoji").value.trim()||"📦",badge:document.getElementById("adminProductBadge").value.trim(),material:document.getElementById("adminProductMaterial").value.trim(),productionTime:document.getElementById("adminProductTime").value.trim(),stock:document.getElementById("adminProductStock").value.trim()||"Sifarişlə",stockQuantity,desc:document.getElementById("adminProductDesc").value.trim(),tags:document.getElementById("adminProductTags").value.split(",").map(x=>x.trim()).filter(Boolean),customizable:document.getElementById("adminProductCustom").checked};
    }
    async function saveAdminProduct(e){
        e.preventDefault();
        if(productSaveBusy) return;
        if(!ctx.isAdminUser()) return showToast("Admin icazəsi tələb olunur.");
        let payload;
        try{payload=ctx.collectAdminProduct();}catch(err){return showToast(({INVALID_PRICE:"Düzgün qiymət daxil edin.",INVALID_STOCK_QUANTITY:"Stok miqdarı tam, mənfi olmayan rəqəm olmalıdır.",INVALID_IMAGE_URL:"Şəkil ünvanı etibarsızdır."})[err?.message]||"Məhsul məlumatlarını yoxlayın.");}
        if(!payload.name||!Number.isFinite(payload.price))return showToast("Məhsul adı və düzgün qiymət daxil edin.");
        productSaveBusy=true;
        const editingId=s.editingAdminProductId;
        let writeAttempted=false;
        let writeConfirmed=false;
        const submitBtn=e.submitter||document.querySelector('#adminProductForm button[type="submit"]');
        if(submitBtn)submitBtn.disabled=true;
        const newlyUploaded=[];
        const oldGallery=[...s.adminExistingGallery];
        try{
            const files=[...(document.getElementById("adminProductImageFile")?.files||[])];
            const replaceGallery=!!document.getElementById("adminProductGalleryReplace")?.checked;
            const existing=replaceGallery?[]:[...oldGallery];
            if(payload.image&&!existing.includes(payload.image)&&!replaceGallery) existing.unshift(payload.image);
            if(existing.length+files.length>6) throw new Error("IMAGE_LIMIT");
            const uploadedUrls=[];
            for(const file of files){
                const uploaded=await ctx.uploadAdminProductImage(file);
                if(uploaded.url){ uploadedUrls.push(uploaded.url); newlyUploaded.push(uploaded.url); }
            }
            const gallery=[...existing,...uploadedUrls].filter(Boolean);
            payload.images=gallery;
            payload.image=gallery[0]||"";
            const path=editingId?`${ADMIN_API.products}/${editingId}`:ADMIN_API.products;
            const wasEditing=Boolean(editingId);
            writeAttempted=true;
            const data=await ctx.adminApi(path,{method:wasEditing?"PUT":"POST",body:JSON.stringify(payload)});
            if(!data?.product?.id) throw new Error("PRODUCT_SAVE_UNCERTAIN");
            writeConfirmed=true;
            // Never delete potentially shared or committed media in the UI. Separate audited cleanup later.
            await ctx.loadServerProducts(); await ctx.loadAdminProducts();
            productSaveBusy=false; ctx.cancelAdminProduct(); showToast(wasEditing?"Məhsul yeniləndi.":"Məhsul əlavə olundu.");
        }catch(e){
            if(!writeAttempted && newlyUploaded.length) ctx.removeStorageObjects("product-images",newlyUploaded).catch(()=>{});
            if(writeConfirmed){showToast("Məhsul yadda saxlanıldı, amma siyahı yenilənmədi. Siyahını yenidən yükləyin.");return;}
            if(writeAttempted){showToast("Yadda saxlama nəticəsi təsdiqlənmədi. Təkrarlamadan əvvəl məhsul siyahısını yoxlayın.");return;}
            console.error("Admin product save error:",e);
            const msg=e?.message||e||"naməlum xəta";
            const friendly={
                IMAGE_ONLY:"Yalnız şəkil faylı seçin.",
                IMAGE_TOO_LARGE:"Şəkil maksimum 5 MB ola bilər.",
                AUTH_REQUIRED:"Hesaba yenidən giriş etmək lazımdır.",
                ADMIN_REQUIRED:"Admin rolunuzu yoxlayın.",
                IMAGE_URL_FAILED:"Şəklin URL-i yaradıla bilmədi.",
                IMAGE_LIMIT:"Bir məhsul üçün maksimum 6 şəkil saxlamaq olar.",
                INVALID_STOCK_QUANTITY:"Stok miqdarı tam, mənfi olmayan rəqəm olmalıdır.",
                INVALID_IMAGE_URL:"Məhsul şəkli üçün yalnız etibarlı http/https və ya lokal fayl ünvanı istifadə edin.",
                "new row violates row-level security policy":"Storage policy icazə vermir. Storage V2 SQL-i tətbiq edin."
            };
            const visible=friendly[msg] || (msg.startsWith('IMAGE_') ? msg : safeUserError(e, 'Sorğu yerinə yetirilmədi.'));
            showToast(`Məhsul yadda saxlanmadı: ${visible}`);
        }finally{ productSaveBusy=false; if(submitBtn)submitBtn.disabled=false; }
    }
    async function deleteAdminProduct(id){
        if(productSaveBusy||!productListReady||deletingProducts.has(Number(id))||!ctx.isAdminUser())return;
        const p=s.adminProducts.find(x=>Number(x.id)===Number(id)); if(!p)return;
        if(!confirm(`“${p.name}” məhsulu silinsin?`))return;
        deletingProducts.add(Number(id));
        try{
            const result=await ctx.adminApi(`${ADMIN_API.products}/${Number(id)}`,{method:"DELETE"});
            if(result?.ok!==true) throw new Error("PRODUCT_DELETE_NOT_CONFIRMED");
            await ctx.loadServerProducts(); await ctx.loadAdminProducts(); showToast("Məhsul silindi.");
        }
        catch(e){ console.error("Admin product delete error:", e); showToast(`Məhsulun silinməsi təsdiqlənmədi: ${safeUserError(e, "Sorğu yerinə yetirilmədi.")}`); }
        finally{deletingProducts.delete(Number(id));}
    }
export function initProducts(){
  Object.assign(ctx, {
    loadAdminProducts, renderAdminProducts, clearAdminGalleryPreviewUrls, renderAdminGalleryPreview, revokeAdminImagePreview, setAdminImagePreview, handleAdminProductImage, clearAdminProductImage, storagePathFromPublicUrl, removeStorageObjects, uploadAdminProductImage, resetAdminProductImageUI, newAdminProduct, editAdminProduct, cancelAdminProduct, collectAdminProduct, saveAdminProduct, deleteAdminProduct
  });
}
