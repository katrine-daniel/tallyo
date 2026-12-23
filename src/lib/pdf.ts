import type { CompanySettings, Contact, Doc } from '../db/types';
import { fmtDate } from './dates';
import { fmtMoney } from './money';
import { lineAmount } from '../ledger/vat';

const TITLES: Record<Doc['kind'], string> = { INV: 'Invoice', BILL: 'Bill', QUOTE: 'Quote', SCN: 'Credit note', PCN: 'Supplier credit note', PO: 'Purchase order' };

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [19, 111, 96];
}

/** Build a PDF for a sales or purchase document. Returns the jsPDF instance. */
export async function docPdf(doc: Doc, s: CompanySettings, contact: Contact | undefined, amountDue?: number) {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  const accent = hexToRgb(s.branding.accent);
  const W = pdf.internal.pageSize.getWidth();
  pdf.setFillColor(...accent);
  pdf.rect(0, 0, W, 8, 'F');
  let y = 50;
  if (s.branding.logoDataUrl) {
    try {
      const fmt = s.branding.logoDataUrl.includes('image/png') ? 'PNG' : 'JPEG';
      if (!s.branding.logoDataUrl.includes('svg')) pdf.addImage(s.branding.logoDataUrl, fmt, 40, 30, 90, 40, undefined, 'FAST');
    } catch { /* ignore unsupported logos */ }
  }
  pdf.setFont('helvetica', 'bold').setFontSize(22).setTextColor(...accent);
  pdf.text(TITLES[doc.kind].toUpperCase(), W - 40, y, { align: 'right' });
  pdf.setFontSize(10).setTextColor(60).setFont('helvetica', 'normal');
  const meta: [string, string][] = [
    [`${TITLES[doc.kind]} number`, doc.number],
    ['Date', fmtDate(doc.date)],
    ...(doc.dueDate ? [['Due date', fmtDate(doc.dueDate)] as [string, string]] : []),
    ...(doc.expiryDate ? [['Valid until', fmtDate(doc.expiryDate)] as [string, string]] : []),
    ...(doc.reference ? [['Reference', doc.reference] as [string, string]] : []),
  ];
  meta.forEach(([k, v], i) => { pdf.text(`${k}: ${v}`, W - 40, y + 18 + i * 14, { align: 'right' }); });

  y = 95;
  pdf.setFont('helvetica', 'bold').setFontSize(11).setTextColor(20);
  pdf.text(s.legalName || s.name, 40, y);
  pdf.setFont('helvetica', 'normal').setFontSize(9).setTextColor(90);
  const from = [s.address.line1, s.address.line2, s.address.city, s.address.postcode, s.email, s.phone, s.branding.showVatNumber && s.vatNumber ? `VAT ${s.vatNumber}` : '', s.companyNumber ? `Company no. ${s.companyNumber}` : ''].filter(Boolean) as string[];
  from.forEach((l, i) => pdf.text(l, 40, y + 13 + i * 11));

  const toY = y + 30 + from.length * 11;
  pdf.setFont('helvetica', 'bold').setFontSize(9).setTextColor(120).text(doc.kind === 'BILL' || doc.kind === 'PO' || doc.kind === 'PCN' ? 'SUPPLIER' : 'BILL TO', 40, toY);
  pdf.setFont('helvetica', 'bold').setFontSize(11).setTextColor(20).text(contact?.name ?? '', 40, toY + 14);
  pdf.setFont('helvetica', 'normal').setFontSize(9).setTextColor(90);
  const to = [contact?.address?.line1, contact?.address?.city, contact?.address?.postcode, contact?.address?.country, contact?.vatNumber ? `VAT ${contact.vatNumber}` : ''].filter(Boolean) as string[];
  to.forEach((l, i) => pdf.text(l, 40, toY + 27 + i * 11));

  const ccy = doc.currency;
  autoTable(pdf, {
    startY: toY + 40 + to.length * 11,
    head: [['Description', 'Qty', 'Unit price', 'VAT', 'Amount']],
    body: doc.lines.map((l) => [l.description + (l.discountBp ? ` (less ${l.discountBp / 100}%)` : ''), String(l.qty), fmtMoney(l.unitPrice, ccy), l.taxCode, fmtMoney(lineAmount(l), ccy)]),
    styles: { fontSize: 9, cellPadding: 6 },
    headStyles: { fillColor: accent, textColor: 255 },
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'center' }, 4: { halign: 'right' } },
    margin: { left: 40, right: 40 },
  });
  // @ts-expect-error lastAutoTable is added by the plugin
  let ty = (pdf.lastAutoTable?.finalY ?? 400) + 20;
  const totals: [string, string][] = [
    [doc.amountsAre === 'INCLUSIVE' ? 'Subtotal (net)' : 'Subtotal', fmtMoney(doc.net, ccy)],
    ['VAT', fmtMoney(doc.vat, ccy)],
    ['Total', fmtMoney(doc.total, ccy)],
    ...(amountDue !== undefined && amountDue !== doc.total ? [['Amount due', fmtMoney(amountDue, ccy)] as [string, string]] : []),
  ];
  totals.forEach(([k, v], i) => {
    const bold = k === 'Total' || k === 'Amount due';
    pdf.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(bold ? 11 : 10).setTextColor(30);
    pdf.text(k, W - 200, ty + i * 16);
    pdf.text(v, W - 40, ty + i * 16, { align: 'right' });
  });
  ty += totals.length * 16 + 24;
  pdf.setFont('helvetica', 'normal').setFontSize(9).setTextColor(90);
  if (doc.kind === 'INV') pdf.text(pdf.splitTextToSize(s.branding.paymentInstructions, W - 80), 40, ty);
  if (doc.notes) pdf.text(pdf.splitTextToSize(doc.notes, W - 80), 40, ty + 30);
  const H = pdf.internal.pageSize.getHeight();
  pdf.setFontSize(8).setTextColor(140).text(s.branding.footer, W / 2, H - 30, { align: 'center' });
  pdf.text('Generated by Tallyo (demo). Fictional data.', W / 2, H - 18, { align: 'center' });
  return pdf;
}

/** Export any table as a simple PDF report. */
export async function tablePdf(title: string, subtitle: string, head: string[], body: (string | number)[][], fileName: string) {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const pdf = new jsPDF({ unit: 'pt', format: 'a4', orientation: head.length > 5 ? 'landscape' : 'portrait' });
  pdf.setFont('helvetica', 'bold').setFontSize(16).text(title, 40, 50);
  pdf.setFont('helvetica', 'normal').setFontSize(10).setTextColor(100).text(subtitle, 40, 68);
  autoTable(pdf, {
    startY: 85, head: [head], body: body.map((r) => r.map(String)), styles: { fontSize: 8, cellPadding: 4 },
    headStyles: { fillColor: [19, 111, 96] }, margin: { left: 40, right: 40 },
    didParseCell: (d) => { if (d.column.index > 0 && /^-?[£$€]?-?[\d,]+\.\d{2}$/.test(String(d.cell.raw))) d.cell.styles.halign = 'right'; },
  });
  pdf.save(fileName);
}
