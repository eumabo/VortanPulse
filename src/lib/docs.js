import { store } from './store.js';
import { loadLogo } from './logo.js';
import { downloadBlob } from './util.js';

// Dados da empresa + logo atuais. Chamado a cada PDF, então alterações em Configurações valem para o próximo documento.
export async function pdfBase() {
  const d = store.data;
  try { await loadLogo(d.profile.logoPath); } catch { /* sem logo, o PDF sai só com texto */ }
  return { company: d.company, profile: d.profile, logo: store.logo };
}

// jsPDF só é carregado quando o primeiro PDF é pedido (mantém o app inicial leve).
async function lib() { return import('./pdf.js'); }

export async function downloadQuotePdf(quote) {
  const { buildQuotePdf, savePdf } = await lib();
  const client = store.data.clients.find(c => c.id === quote.clientId) || null;
  savePdf(buildQuotePdf({ ...(await pdfBase()), quote, client }));
}
export async function downloadReceiptPdf(tx) {
  const { buildReceiptPdf, savePdf } = await lib();
  const client = store.data.clients.find(c => c.id === tx.clientId) || null;
  savePdf(buildReceiptPdf({ ...(await pdfBase()), tx, client }));
}
export async function downloadReportPdf(periodLabel, sections) {
  const { buildReportPdf, savePdf } = await lib();
  savePdf(buildReportPdf({ ...(await pdfBase()), periodLabel, sections }));
}
export const downloadText = (text, filename, type = 'text/csv;charset=utf-8') => downloadBlob(new Blob([text], { type }), filename);
