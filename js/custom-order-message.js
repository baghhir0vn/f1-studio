import { normalizeProductWhatsAppNumber } from './product-whatsapp.js';

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;

function cleanValue(value, limit) {
  return String(value ?? '')
    .replace(CONTROL_CHARACTERS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

export function buildCustomOrderWhatsAppUrl({ name, phoneNumber, product, otherProduct, description, hasImage }, whatsappNumber) {
  const phone = normalizeProductWhatsAppNumber(whatsappNumber);
  const customerName = cleanValue(name, 120);
  const customerPhone = cleanValue(phoneNumber, 40);
  const selectedProduct = product === 'other'
    ? cleanValue(otherProduct, 100)
    : cleanValue(product, 100);
  const orderDescription = cleanValue(description, 500);
  if (!phone || !customerName || !selectedProduct || !orderDescription) return null;

  const lines = [
    'Salam, F1 Studio! Özəl sifariş vermək istəyirəm.',
    '',
    `Ad və soyad: ${customerName}`
  ];
  if (customerPhone) lines.push('', `Telefon nömrəsi: ${customerPhone}`);
  lines.push('', `Məhsul: ${selectedProduct}`, '', `Sifarişin təsviri: ${orderDescription}`);
  if (hasImage) {
    lines.push('', 'Nümunə şəklini WhatsApp söhbətində ayrıca əlavə edəcəyəm.');
  }
  return `https://wa.me/${phone}?text=${encodeURIComponent(lines.join('\n'))}`;
}
