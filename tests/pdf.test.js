import { describe, it, expect } from 'vitest';
import { buildQuotePdf, buildReceiptPdf, buildReportPdf, pdfText } from '../src/lib/pdf.js';

// PNG 64x32 azul, gerado com zlib/crc32 reais
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAYAAACinX6EAAAAXElEQVR4nO3QMREAIBDAsDeDMuQjAmRkoEP2Xmftc382OkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAO0BMdGRHmqdNnIAAAAASUVORK5CYII=';
const base = { company: 'Padaria Aurora', profile: { email: 'contato@aurora.com', phone: '(27) 99999-0000', document: '11.222.333/0001-81', address: 'Rua das Flores, 10 - Serra/ES', website: '', quoteTerms: 'Pagamento em até 3x. Entrega em 5 dias úteis.', quoteValidityDays: 7 }, logo: { dataUrl: '' } };
const quote = { id: 1049, clientId: 1, description: 'Bolos para evento — “festa”', date: '12/12/2026', validity: '2026-12-19', discount: 20, total: 580, notes: 'Entrega às 9h', items: [{ name: 'Bolo grande', qty: 2, price: 250 }, { name: 'Docinhos (cento)', qty: 1, price: 100 }] };
const client = { name: 'João da Silva', phone: '27998123401', email: 'joao@x.com', document: '529.982.247-25', address: 'Av. Central, 1' };
const bytes = r => new Uint8Array(r.doc.output('arraybuffer'));
const head = u8 => String.fromCharCode(...u8.slice(0, 5));

describe('PDFs', () => {
  it('orçamento gera PDF válido; logo aumenta o arquivo', () => {
    const a = buildQuotePdf({ ...base, quote, client }), b = buildQuotePdf({ ...base, logo: { dataUrl: PNG }, quote, client });
    expect(head(bytes(a))).toBe('%PDF-'); expect(a.filename).toBe('orcamento-1049-joao-da-silva.pdf'); expect(a.doc.getNumberOfPages()).toBe(1);
    expect(bytes(b).length).toBeGreaterThan(bytes(a).length);
  });
  it('orçamento longo quebra página sem erro', () => {
    const items = Array.from({ length: 60 }, (_, i) => ({ name: `Item de teste número ${i + 1} com descrição razoavelmente longa para forçar quebra de linha no PDF`, qty: 1, price: 10 }));
    const r = buildQuotePdf({ ...base, quote: { ...quote, items, total: 600, discount: 0 }, client }); expect(r.doc.getNumberOfPages()).toBeGreaterThan(1);
  });
  it('imagem inválida não derruba o PDF', () => { expect(() => buildQuotePdf({ ...base, logo: { dataUrl: 'data:image/png;base64,AAAA' }, quote, client })).not.toThrow(); });
  it('recibo e relatório', () => {
    const r = buildReceiptPdf({ ...base, tx: { id: 7, amount: 580, description: 'Orçamento #1049', paidDate: '2026-12-12', dueDate: '2026-12-10', method: 'Pix', quoteId: 1049 }, client });
    expect(head(bytes(r))).toBe('%PDF-');
    const rep = buildReportPdf({ ...base, periodLabel: 'dezembro de 2026', sections: [{ title: 'Financeiro', rows: [['Receitas', 'R$ 1.000,00']] }, { title: 'Vazio', rows: [] }] }); expect(head(bytes(rep))).toBe('%PDF-');
  });
  it('normaliza caracteres que as fontes padrão não suportam', () => { expect(pdfText('“a” — b… 😀\u00a0c')).toBe('"a" - b...  c'); expect(pdfText('ação é ç')).toBe('ação é ç'); });
});
