import { CONFIG } from './config.js';
import { normalizeProductWhatsAppNumber } from './product-whatsapp.js';
import { buildCustomOrderWhatsAppUrl } from './custom-order-message.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
function detectedImageType(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  return '';
}

export function initCustomOrderPage({ config = CONFIG, context = window } = {}) {
  const page = document.getElementById('customOrderPage');
  const form = document.getElementById('customOrderForm');
  if (!page || !form) return;

  const product = document.getElementById('customOrderProduct');
  const otherField = document.querySelector('.custom-order-other-field');
  const otherProduct = document.getElementById('customOrderOther');
  const description = document.getElementById('customOrderDescription');
  const counter = document.getElementById('customOrderCounter');
  const imageInput = document.getElementById('customOrderImage');
  const preview = document.getElementById('customOrderImagePreview');
  const previewImage = document.getElementById('customOrderPreviewImage');
  const fileName = document.getElementById('customOrderFileName');
  const imageStatus = document.getElementById('customOrderImageStatus');
  const status = document.getElementById('customOrderStatus');
  const settingsMessage = document.getElementById('customOrderSettingsMessage');
  const submit = document.getElementById('customOrderSubmit');
  const phoneInput = document.getElementById('customOrderPhone');
  const upload = document.querySelector('.custom-order-upload');
  let objectUrl = '';
  let fileValidationId = 0;
  let settingsResolved = false;

  function syncSubmitAvailability() {
    const available = Boolean(normalizeProductWhatsAppNumber(config.whatsappNumber));
    submit.disabled = !available;
    settingsMessage.textContent = available
      ? ''
      : settingsResolved
        ? 'Mağazanın WhatsApp nömrəsi hazırda əlçatan deyil. Bir az sonra yenidən yoxlayın.'
        : 'WhatsApp əlaqəsi yoxlanılır…';
    settingsMessage.hidden = available;
  }

  function syncRoute({ scroll = false } = {}) {
    const hash = decodeURIComponent(context.location.hash.replace(/^#/, '')).toLowerCase();
    const active = hash === 'custom-order';
    document.body.classList.toggle('f1-custom-order-route', active);
    page.hidden = !active;
    page.setAttribute('aria-hidden', String(!active));
    if (active && scroll) {
      context.requestAnimationFrame(() => page.scrollIntoView({
        block: 'start',
        behavior: context.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
      }));
    }
  }

  function setImageMessage(message, isError = false) {
    imageStatus.textContent = message;
    imageStatus.dataset.state = isError ? 'error' : 'info';
    imageInput.setAttribute('aria-invalid', isError ? 'true' : 'false');
  }

  function clearImage() {
    fileValidationId += 1;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = '';
    imageInput.value = '';
    previewImage.removeAttribute('src');
    fileName.textContent = '';
    preview.hidden = true;
    upload.hidden = false;
    setImageMessage('');
  }

  async function setImage(file) {
    if (!file) return clearImage();
    const currentValidationId = ++fileValidationId;
    if (file.size > MAX_IMAGE_BYTES) {
      clearImage();
      setImageMessage('Şəklin ölçüsü 10 MB-dan çox ola bilməz.', true);
      return;
    }
    const detected = detectedImageType(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
    if (currentValidationId !== fileValidationId) return;
    if (!ALLOWED_IMAGE_TYPES.has(detected) || (file.type && file.type !== detected)) {
      clearImage();
      setImageMessage('Yalnız JPG, PNG və WEBP şəkilləri qəbul olunur.', true);
      return;
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);
    previewImage.src = objectUrl;
    fileName.textContent = file.name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 180);
    preview.hidden = false;
    upload.hidden = true;
    setImageMessage('Şəkil yalnız bu brauzerdə önizlənir; WhatsApp-a ayrıca əlavə olunmalıdır.');
  }

  product.addEventListener('change', () => {
    const isOther = product.value === 'other';
    otherField.hidden = !isOther;
    otherProduct.required = isOther;
    if (!isOther) otherProduct.value = '';
    if (isOther) otherProduct.focus();
  });

  description.addEventListener('input', () => {
    counter.textContent = `${description.value.length} / 500`;
  });

  imageInput.addEventListener('change', () => setImage(imageInput.files?.[0] || null));
  document.getElementById('customOrderRemoveImage').addEventListener('click', clearImage);
  phoneInput?.addEventListener('input', () => phoneInput.setCustomValidity(''));

  ['dragenter', 'dragover'].forEach(type => upload.addEventListener(type, event => {
    event.preventDefault();
    upload.classList.add('is-dragging');
  }));
  ['dragleave', 'drop'].forEach(type => upload.addEventListener(type, event => {
    event.preventDefault();
    upload.classList.remove('is-dragging');
  }));
  upload.addEventListener('drop', event => {
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    imageInput.files = transfer.files;
    setImage(file);
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    status.textContent = '';
    const desktopPhoneRequired = context.matchMedia('(min-width: 1200px)').matches;
    if (phoneInput) phoneInput.setCustomValidity(desktopPhoneRequired && !phoneInput.value.trim() ? 'Telefon nömrəsini daxil edin.' : '');
    if (!form.reportValidity()) return;
    const url = buildCustomOrderWhatsAppUrl({
      name: document.getElementById('customOrderName').value,
      phoneNumber: desktopPhoneRequired ? phoneInput?.value : '',
      product: product.value,
      otherProduct: otherProduct.value,
      description: description.value,
      hasImage: Boolean(imageInput.files?.length)
    }, config.whatsappNumber);
    if (!url) {
      status.textContent = 'Mağazanın WhatsApp nömrəsi hazırda əlçatan deyil. Bir az sonra yenidən yoxlayın.';
      return;
    }
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    status.textContent = imageInput.files?.length
      ? 'WhatsApp açılır. Seçdiyiniz nümunə şəklini söhbətdə ayrıca əlavə edin.'
      : 'WhatsApp açılır. Mesajı göndərməzdən əvvəl yoxlayıb təsdiqləyin.';
  });

  context.addEventListener('hashchange', () => syncRoute({ scroll: true }));
  syncRoute();
  settingsResolved = !context.f1CustomOrderSettingsReady?.then;
  syncSubmitAvailability();
  const settingsReady = context.f1CustomOrderSettingsReady;
  if (settingsReady?.then) settingsReady.then(() => { settingsResolved = true; syncSubmitAvailability(); }, () => { settingsResolved = true; syncSubmitAvailability(); });
  context.f1CustomOrderRefreshAvailability = syncSubmitAvailability;
}
