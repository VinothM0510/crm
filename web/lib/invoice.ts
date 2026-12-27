/** Builds the printable invoice / payment receipt for one payment. Every value is HTML-escaped. */
import { fullName, money, shortDate } from './format';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below100 = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim());
const below1000 = (n: number) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', below100(n % 100)].filter(Boolean).join(' ');

/** 400000 -> "Four Lakh" (Indian system: crore, lakh, thousand). */
export function inWords(value: number): string {
  let n = Math.floor(value);
  if (n === 0) return 'Zero';
  const crore = Math.floor(n / 10_000_000); n %= 10_000_000;
  const lakh = Math.floor(n / 100_000); n %= 100_000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  return [crore ? `${inWords(crore)} Crore` : '', lakh ? `${below100(lakh)} Lakh` : '', thousand ? `${below100(thousand)} Thousand` : '', below1000(n)].filter(Boolean).join(' ');
}

export const rupeesInWords = (v: number) => {
  const paise = Math.round((v - Math.floor(v)) * 100);
  return `Rupees ${inWords(v)}${paise ? ` and ${inWords(paise)} Paise` : ''} Only`;
};

export const invoiceNumber = (payment: { id: number; paidOn: string }) => `INV-${String(payment.paidOn).slice(0, 4)}-${String(payment.id).padStart(5, '0')}`;

export function invoiceHtml(o: { company: any; booking: any; payment: any; installment: number; paidUpToHere: number; modeLabel: string }) {
  const { company, booking: b, payment: p } = o;
  const balance = Number(b.totalPrice) - o.paidUpToHere;
  const row = (k: string, v: unknown) => `<tr><td class="k">${esc(k)}</td><td>${esc(v)}</td></tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(invoiceNumber(p))}</title><style>
    *{box-sizing:border-box} body{margin:0;padding:28px;font-family:Arial,Helvetica,sans-serif;color:#1f2937;font-size:13px;background:#fff}
    .top{display:flex;justify-content:space-between;gap:20px;border-bottom:3px solid #111827;padding-bottom:12px}
    h1{margin:0;font-size:22px} h2{margin:0;font-size:16px;letter-spacing:2px;text-align:right}
    .muted{color:#6b7280;white-space:pre-line;line-height:1.5}
    table{width:100%;border-collapse:collapse;margin-top:14px} td,th{border:1px solid #d1d5db;padding:7px 10px;text-align:left}
    td.k{width:38%;background:#f3f4f6;font-weight:bold} .amt{text-align:right;white-space:nowrap} .big{font-size:17px;font-weight:bold}
    .sign{display:flex;justify-content:space-between;margin-top:56px} .sign div{border-top:1px solid #9ca3af;padding-top:6px;min-width:190px;text-align:center}
    @page{margin:12mm} @media print{body{padding:0}}
  </style></head><body>
    <div class="top">
      <div><h1>${esc(company.name)}</h1><div class="muted">${esc([company.address, company.phone && `Phone: ${company.phone}`, company.supportEmail, company.website].filter(Boolean).join('\n'))}</div></div>
      <div><h2>INVOICE / RECEIPT</h2><div class="muted" style="text-align:right">${esc([`No: ${invoiceNumber(p)}`, `Date: ${shortDate(p.paidOn)}`, company.gstNo && `GSTIN: ${company.gstNo}`, company.reraNo && `RERA: ${company.reraNo}`].filter(Boolean).join('\n'))}</div></div>
    </div>
    <table>
      ${row('Received from', fullName(b))}
      ${row('Mobile / Email', [b.phoneE164, b.email].filter(Boolean).join(' / ') || '-')}
      ${row('Project', b.productName ?? '-')}
      ${row('Plot / villa number', b.unitNo)}
      ${row('Booking date', shortDate(b.bookingDate))}
    </table>
    <table>
      <tr><th>Description</th><th class="amt">Amount</th></tr>
      <tr><td>Payment ${o.installment} towards unit ${esc(b.unitNo)}<br><span class="muted">Paid by ${esc(o.modeLabel)}${p.reference ? ` - Ref: ${esc(p.reference)}` : ''}</span></td><td class="amt big">${esc(money(p.amount))}</td></tr>
    </table>
    <p><strong>Amount in words:</strong> ${esc(rupeesInWords(Number(p.amount)))}</p>
    <table>
      <tr><td class="k">Total price</td><td class="amt">${esc(money(b.totalPrice))}</td></tr>
      <tr><td class="k">Paid till this invoice</td><td class="amt">${esc(money(o.paidUpToHere))}</td></tr>
      <tr><td class="k">Balance to pay</td><td class="amt big">${esc(money(balance))}</td></tr>
    </table>
    ${b.status === 'cancelled' ? '<p class="big" style="color:#b91c1c">THIS BOOKING WAS CANCELLED</p>' : ''}
    <p class="muted">Cheque payments are subject to realisation.${p.receivedBy ? ` Received by ${esc(p.receivedBy)}.` : ''}</p>
    <div class="sign"><div>Customer signature</div><div>For ${esc(company.name)}<br>Authorised signature</div></div>
  </body></html>`;
}
