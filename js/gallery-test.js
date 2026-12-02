import { renderProductMedia } from './product-gallery.js';
const images=['/assets/reference/cat-1.jpg','/assets/reference/cat-2.jpg','/assets/reference/cat-3.jpg'];
const media=document.getElementById('modalProdMedia');
renderProductMedia(media,{name:'TEST — taxta brelok',images,emoji:'📦'},true);
document.getElementById('qaStatus').textContent='3 şəkil hazırdır. Sağa-sola sürüşdür.';
