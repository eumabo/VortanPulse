import { jsPDF } from 'jspdf';
import { money, fmtDate, brToISO, slug, digits, round2 } from './util.js';

// Cores da identidade atual do app (azul #2563EB, texto #0F172A, apoio #64748B).
const BLUE = [37, 99, 235], INK = [15, 23, 42], MUTED = [100, 116, 139], LINE = [226, 232, 240], SOFT = [241, 245, 249];
const M = 18, PW = 210, PH = 297, CW = PW - M * 2;

// As fontes padrão do PDF cobrem Latin-1; o resto (emojis, aspas curvas) é normalizado para não sair corrompido.
export const pdfText = s => String(s ?? '')
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\u00a0/g, ' ')
  .replace(/[^\n\u0020-\u007e\u00a1-\u00ff]/g, '');

const T = (doc, s, x, y, o) => doc.text(pdfText(s), x, y, o);
const wrap = (doc, s, w) => doc.splitTextToSize(pdfText(s), w);
const color = (doc, c, kind = 'text') => kind === 'text' ? doc.setTextColor(...c) : kind === 'draw' ? doc.setDrawColor(...c) : doc.setFillColor(...c);

function newDoc() {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  return { doc, y: M };
}
function ensure(p, need, redraw) {
  if (p.y + need > PH - 22) { p.doc.addPage(); p.y = M; redraw?.(); }
}
const imgFormat = dataUrl => /^data:image\/jpe?g/i.test(dataUrl) ? 'JPEG' : 'PNG';

// Cabeçalho: logo + dados da empresa à esquerda; título e número do documento à direita.
function header(p, { company, profile, logo }, title, rightLines = []) {
  const { doc } = p, top = p.y;
  let textX = M, leftBottom = top;
  if (logo?.dataUrl) {
    try {
      const props = doc.getImageProperties(logo.dataUrl);
      const maxW = 38, maxH = 20, r = Math.min(maxW / props.width, maxH / props.height);
      const w = props.width * r, h = props.height * r;
      doc.addImage(logo.dataUrl, imgFormat(logo.dataUrl), M, top, w, h);
      textX = M + w + 5; leftBottom = top + h;
    } catch { /* imagem inválida: o PDF sai sem logo */ }
  }
  let y = top + 4.5;
  doc.setFont('helvetica', 'bold').setFontSize(13); color(doc, INK);
  T(doc, company, textX, y); y += 5;
  doc.setFont('helvetica', 'normal').setFontSize(8.5); color(doc, MUTED);
  const lines = [profile.document && `CPF/CNPJ: ${profile.document}`, profile.address, profile.phone, profile.email, profile.website].filter(Boolean);
  lines.forEach(l => wrap(doc, l, 100 - (textX - M)).forEach(w => { T(doc, w, textX, y); y += 4; }));
  leftBottom = Math.max(leftBottom, y);

  doc.setFont('helvetica', 'bold').setFontSize(17); color(doc, BLUE);
  T(doc, title, PW - M, top + 5.5, { align: 'right' });
  doc.setFont('helvetica', 'normal').setFontSize(9); color(doc, MUTED);
  let ry = top + 11.5; rightLines.forEach(l => { T(doc, l, PW - M, ry, { align: 'right' }); ry += 4.4; });

  p.y = Math.max(leftBottom, ry) + 4;
  color(doc, LINE, 'draw'); doc.setLineWidth(0.4); doc.line(M, p.y, PW - M, p.y);
  p.y += 7;
}

function label(p, text) {
  ensure(p, 12);
  p.doc.setFont('helvetica', 'bold').setFontSize(8); color(p.doc, MUTED);
  T(p.doc, text.toUpperCase(), M, p.y); p.y += 4.8;
}
function paragraph(p, text, { size = 10, bold = false, gap = 5 } = {}) {
  p.doc.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size); color(p.doc, INK);
  wrap(p.doc, text, CW).forEach(line => { ensure(p, 5); T(p.doc, line, M, p.y); p.y += size * 0.5; });
  p.y += gap;
}

function footer(p, { company, profile }) {
  const { doc } = p, n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    color(doc, LINE, 'draw'); doc.setLineWidth(0.3); doc.line(M, PH - 16, PW - M, PH - 16);
    doc.setFont('helvetica', 'normal').setFontSize(8); color(doc, MUTED);
    T(doc, [company, profile.phone, profile.email].filter(Boolean).join('  |  '), M, PH - 11);
    T(doc, `Página ${i} de ${n}`, PW - M, PH - 11, { align: 'right' });
  }
}

/* ---------------------------- ORÇAMENTO ---------------------------- */
export function buildQuotePdf({ company, profile, logo, quote: q, client: c }) {
  const p = newDoc(), { doc } = p;
  header(p, { company, profile, logo }, 'ORÇAMENTO', [`Nº ${q.id}`, `Emitido em ${q.date || ''}`, `Válido até ${fmtDate(q.validity)}`]);

  const name = c?.name || 'Cliente', phone = q.contactPhone || c?.phone, email = q.contactEmail || c?.email;
  label(p, 'Cliente');
  doc.setFont('helvetica', 'bold').setFontSize(11); color(doc, INK); T(doc, name, M, p.y); p.y += 5;
  doc.setFont('helvetica', 'normal').setFontSize(9.5); color(doc, MUTED);
  [c?.document && `CPF/CNPJ: ${c.document}`, [phone, email].filter(Boolean).join('  |  '), c?.address].filter(Boolean)
    .forEach(l => wrap(doc, l, CW).forEach(w => { T(doc, w, M, p.y); p.y += 4.4; }));
  p.y += 4;

  label(p, 'Descrição');
  paragraph(p, q.description || '-', { size: 10.5, bold: true, gap: 4 });

  // tabela de itens
  const colQty = M + CW - 72, colUnit = M + CW - 38, colTot = M + CW - 2, nameW = colQty - M - 18;
  const head = () => {
    color(doc, SOFT, 'fill'); doc.rect(M, p.y - 4.2, CW, 7, 'F');
    doc.setFont('helvetica', 'bold').setFontSize(8.5); color(doc, MUTED);
    T(doc, 'ITEM', M + 2, p.y); T(doc, 'QTD.', colQty, p.y, { align: 'right' }); T(doc, 'UNITÁRIO', colUnit, p.y, { align: 'right' }); T(doc, 'TOTAL', colTot, p.y, { align: 'right' });
    p.y += 6;
  };
  ensure(p, 20); head();
  let subtotal = 0;
  (q.items || []).forEach(i => {
    const lineTotal = round2((Number(i.qty) || 0) * (Number(i.price) || 0)); subtotal += lineTotal;
    doc.setFont('helvetica', 'normal').setFontSize(9.5);
    const lines = wrap(doc, i.name, nameW), h = Math.max(1, lines.length) * 4.4 + 2.6;
    ensure(p, h, head);
    color(doc, INK);
    lines.forEach((l, k) => T(doc, l, M + 2, p.y + k * 4.4));
    T(doc, String(i.qty), colQty, p.y, { align: 'right' }); T(doc, money(i.price), colUnit, p.y, { align: 'right' }); T(doc, money(lineTotal), colTot, p.y, { align: 'right' });
    p.y += h - 1.2; color(doc, LINE, 'draw'); doc.setLineWidth(0.2); doc.line(M, p.y, PW - M, p.y); p.y += 3.6;
  });

  // totais
  const discount = Number(q.discount) || 0, total = Number.isFinite(Number(q.total)) ? Number(q.total) : Math.max(0, subtotal - discount);
  ensure(p, 28);
  doc.setFont('helvetica', 'normal').setFontSize(10); color(doc, MUTED);
  T(doc, 'Subtotal', colUnit, p.y, { align: 'right' }); color(doc, INK); T(doc, money(subtotal), colTot, p.y, { align: 'right' }); p.y += 5.4;
  if (discount > 0) { color(doc, MUTED); T(doc, 'Desconto', colUnit, p.y, { align: 'right' }); color(doc, INK); T(doc, `- ${money(discount)}`, colTot, p.y, { align: 'right' }); p.y += 5.4; }
  doc.setFont('helvetica', 'bold').setFontSize(13); color(doc, BLUE);
  T(doc, 'Total', colUnit, p.y + 1, { align: 'right' }); T(doc, money(total), colTot, p.y + 1, { align: 'right' }); p.y += 12;

  if (q.notes) { label(p, 'Observações'); paragraph(p, q.notes, { size: 9.5 }); }
  if (profile.quoteTerms) { label(p, 'Condições'); paragraph(p, profile.quoteTerms, { size: 9.5 }); }

  footer(p, { company, profile });
  return { doc, filename: `orcamento-${q.id}-${slug(name)}.pdf` };
}

/* ------------------------------ RECIBO ----------------------------- */
export function buildReceiptPdf({ company, profile, logo, tx, client: c }) {
  const p = newDoc(), { doc } = p;
  header(p, { company, profile, logo }, 'RECIBO', [`Nº R-${tx.id}`, `Pagamento em ${fmtDate(tx.paidDate)}`]);
  const payer = c?.name || 'cliente não informado';
  paragraph(p, `Recebemos de ${payer}${c?.document ? ` (CPF/CNPJ ${c.document})` : ''} a importância de ${money(tx.amount)}, referente a ${tx.description}.`, { size: 11.5, gap: 8 });

  const rows = [['Valor recebido', money(tx.amount)], ['Data do pagamento', fmtDate(tx.paidDate)], ['Vencimento', fmtDate(tx.dueDate)], tx.method && ['Forma de pagamento', tx.method], tx.quoteId && ['Orçamento', `#${tx.quoteId}`], tx.category && ['Categoria', tx.category]].filter(Boolean);
  rows.forEach(([k, v]) => {
    doc.setFont('helvetica', 'normal').setFontSize(10); color(doc, MUTED); T(doc, k, M, p.y);
    doc.setFont('helvetica', 'bold'); color(doc, INK); T(doc, v, PW - M, p.y, { align: 'right' });
    p.y += 3.2; color(doc, LINE, 'draw'); doc.setLineWidth(0.2); doc.line(M, p.y, PW - M, p.y); p.y += 4.6;
  });
  if (tx.notes) { p.y += 3; label(p, 'Observações'); paragraph(p, tx.notes, { size: 9.5 }); }

  ensure(p, 40); p.y += 22;
  color(doc, INK, 'draw'); doc.setLineWidth(0.3); doc.line(PW / 2 - 40, p.y, PW / 2 + 40, p.y); p.y += 5;
  doc.setFont('helvetica', 'bold').setFontSize(10); color(doc, INK); T(doc, company, PW / 2, p.y, { align: 'center' });
  if (profile.document) { p.y += 4.6; doc.setFont('helvetica', 'normal').setFontSize(9); color(doc, MUTED); T(doc, `CPF/CNPJ: ${profile.document}`, PW / 2, p.y, { align: 'center' }); }
  footer(p, { company, profile });
  return { doc, filename: `recibo-${tx.id}-${slug(payer)}.pdf` };
}

/* ----------------------------- RELATÓRIO ---------------------------- */
// sections: [{ title, rows: [[rótulo, valor], ...] }]
export function buildReportPdf({ company, profile, logo, periodLabel, sections }) {
  const p = newDoc(), { doc } = p;
  header(p, { company, profile, logo }, 'RELATÓRIO', [periodLabel, `Gerado em ${fmtDate(new Date().toISOString().slice(0, 10))}`]);
  sections.forEach(s => {
    ensure(p, 22);
    doc.setFont('helvetica', 'bold').setFontSize(11); color(doc, BLUE); T(doc, s.title, M, p.y); p.y += 5.5;
    (s.rows.length ? s.rows : [['Sem dados no período', '']]).forEach(([k, v]) => {
      ensure(p, 8);
      doc.setFont('helvetica', 'normal').setFontSize(9.5); color(doc, INK);
      wrap(doc, k, CW - 45).forEach((l, i) => T(doc, l, M, p.y + i * 4.2));
      doc.setFont('helvetica', 'bold'); T(doc, v, PW - M, p.y, { align: 'right' });
      p.y += 3.4; color(doc, LINE, 'draw'); doc.setLineWidth(0.15); doc.line(M, p.y, PW - M, p.y); p.y += 4;
    });
    p.y += 4;
  });
  footer(p, { company, profile });
  return { doc, filename: `relatorio-${slug(periodLabel)}.pdf` };
}

export const savePdf = ({ doc, filename }) => doc.save(filename);
export { digits, brToISO };
