import { normalizeArabicDigits } from './customerPortal';
import type { PaymentMethod } from '../types/netwatch';

const PAYMENT_METHOD_AR: Record<PaymentMethod, string> = {
  cash: 'نقدي (كاش)',
  vodafone_cash: 'فودافون كاش',
  instapay: 'إنستاباي (InstaPay)',
  fawry: 'فوري (Fawry)',
  bank: 'تحويل بنكي',
};

/**
 * Formats an Egyptian or international phone number into clean digits for `https://wa.me/<digits>`.
 * Examples:
 * - "01012345678" -> "201012345678"
 * - "+20 112-345-6789" -> "201123456789"
 * - "٠١٢٣٤٥٦٧٨٩٠" -> "201234567890"
 */
export function formatWhatsAppPhone(rawPhone: string): string {
  const digits = normalizeArabicDigits(rawPhone).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('01') && digits.length === 11) {
    return `2${digits}`;
  }
  if (digits.startsWith('1') && digits.length === 10) {
    return `20${digits}`;
  }
  return digits;
}

export function buildWhatsAppUrl(phone: string, message: string): string {
  const cleanPhone = formatWhatsAppPhone(phone);
  const encoded = encodeURIComponent(message.trim());
  return cleanPhone
    ? `https://wa.me/${cleanPhone}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;
}

export function buildExpiryReminderMessage(opts: {
  wispName: string;
  customerName: string;
  packageName?: string;
  daysLeft?: number;
  endTime?: string;
  amountEgp?: number;
  vodafoneCash?: string;
  instapay?: string;
}): string {
  const lines = [
    `أهلاً أ/ ${opts.customerName} 🌟`,
    `تذكير ودي من شبكة *${opts.wispName}*:`,
    opts.daysLeft != null && opts.daysLeft <= 0
      ? `اشتراك الإنترنت الخاص بك (${opts.packageName || 'الباقة الشهرية'}) قد انتهى${opts.endTime ? ` بتاريخ ${opts.endTime}` : ''}.`
      : `يتبقى ${opts.daysLeft ?? 3} أيام على انتهاء باقة الإنترنت (${opts.packageName || 'الباقة الشهرية'})${opts.endTime ? ` — تنتهي في ${opts.endTime}` : ''}.`,
  ];
  if (opts.amountEgp && opts.amountEgp > 0) {
    lines.push(`قيمة التجديد: *${opts.amountEgp} ج.م*`);
  }
  if (opts.vodafoneCash) lines.push(`فودافون كاش: ${opts.vodafoneCash}`);
  if (opts.instapay) lines.push(`إنستاباي: ${opts.instapay}`);
  lines.push('يرجى التجديد لتفادي انقطاع الخدمة، وشكراً لتعاونك! 📶');
  return lines.join('\n');
}

export function buildPaymentReceiptMessage(opts: {
  wispName: string;
  customerName: string;
  packageName?: string;
  amountEgp: number;
  paidAmountEgp: number;
  paymentMethod: PaymentMethod;
  referenceNumber?: string;
  dateIso?: string;
}): string {
  const remaining = Math.max(0, opts.amountEgp - opts.paidAmountEgp);
  const dateStr = (opts.dateIso || new Date().toISOString()).slice(0, 10);
  const lines = [
    `✅ *إيصال سداد وتجديد — ${opts.wispName}*`,
    `المشترك: ${opts.customerName}`,
    `الباقة: ${opts.packageName || 'الباقة الشهرية'}`,
    `المبلغ المدفوع: *${opts.paidAmountEgp} ج.م* (${PAYMENT_METHOD_AR[opts.paymentMethod]})`,
  ];
  if (remaining > 0) lines.push(`المتبقي: *${remaining} ج.م*`);
  if (opts.referenceNumber) lines.push(`رقم المرجع: ${opts.referenceNumber}`);
  lines.push(`التاريخ: ${dateStr}`);
  lines.push('تم تفعيل اشتراكك بنجاح — نتمنى لك إنترنت سريع ومستقر! 🚀');
  return lines.join('\n');
}

export function buildVoucherDeliveryMessage(opts: {
  wispName: string;
  username: string;
  password: string;
  profile?: string;
  price?: string | number;
}): string {
  return [
    `🎟️ *كارت إنترنت — ${opts.wispName}*`,
    opts.profile ? `الباقة: ${opts.profile}` : null,
    opts.price ? `السعر: ${opts.price} ج.م` : null,
    `اسم المستخدم: \`${opts.username}\``,
    `كلمة المرور: \`${opts.password}\``,
    'استمتع بالتصفح! 📶',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildTicketUpdateMessage(opts: {
  wispName: string;
  customerName: string;
  statusLabel: string;
  reply: string;
}): string {
  return [
    `🛠️ *تحديث بلاغ الدعم الفني — ${opts.wispName}*`,
    `أهلاً أ/ ${opts.customerName}،`,
    `حالة البلاغ الآن: *${opts.statusLabel}*`,
    opts.reply ? `الرد الفني: ${opts.reply}` : '',
    'نحن دائماً في خدمتك!',
  ]
    .filter(Boolean)
    .join('\n');
}
