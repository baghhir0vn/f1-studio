import { safeResourceUrl } from './security.js';
const escapeHTML=value=>String(value??'').replace(/[&<>'"]/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[ch]));
export function renderProductMedia(box, p, large=false) {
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
