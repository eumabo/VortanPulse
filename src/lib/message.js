import { store } from './store.js';
import { renderTemplate, TEMPLATE_KINDS } from './model.js';
import { waNumber, validPhone } from './util.js';
import { openModal, field, selectField, areaField } from './ui.js';

export const whatsappUrl = (phone, text) => `https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(text)}`;

// Variáveis padrão a partir do cliente + empresa; `vars` complementa (valor, vencimento, etc.).
export const baseVars = (client, extra = {}) => ({ nome: String(client?.name || '').split(' ')[0], empresa: store.data.company, ...extra });

// Janela para montar a mensagem: modelo à escolha, telefone e texto totalmente editáveis.
export function openMessage({ client = null, kind = 'geral', vars = {}, title = 'Enviar mensagem' }) {
  const d = store.data, v = baseVars(client, vars);
  const sorted = [...d.templates.filter(t => t.kind === kind), ...d.templates.filter(t => t.kind !== kind)];
  const first = sorted[0];
  const body = `<div class="fg">${selectField('Modelo', 'msg-tpl', sorted.map(t => [t.id, `${t.name} (${TEMPLATE_KINDS[t.kind]})`]), first?.id, { wide: true })}${field('Telefone / WhatsApp', 'msg-phone', { value: client?.phone || '', type: 'tel', required: true, placeholder: '(27) 99999-9999', wide: true })}${areaField('Mensagem', 'msg-text', first ? renderTemplate(first.text, v) : '', { rows: 6 })}</div><small class="mu">Edite o texto como quiser. O envio é manual: o WhatsApp abre com a mensagem preenchida.</small>`;
  const ui = openModal({
    title, body, submitLabel: 'Abrir WhatsApp',
    extraActions: '<button type="button" class="btn" data-copy>Copiar texto</button>',
    onSubmit: (modal, fail) => {
      const phone = modal.querySelector('#msg-phone').value, text = modal.querySelector('#msg-text').value.trim();
      if (!validPhone(phone)) return fail('Informe um telefone válido com DDD.');
      if (!text) return fail('Escreva a mensagem.');
      window.open(whatsappUrl(phone, text), '_blank', 'noopener');
    }
  });
  const m = ui.modal;
  m.querySelector('#msg-tpl').onchange = e => { const t = d.templates.find(x => x.id === Number(e.target.value)); if (t) m.querySelector('#msg-text').value = renderTemplate(t.text, v); };
  m.querySelector('[data-copy]').onclick = async () => {
    try { await navigator.clipboard.writeText(m.querySelector('#msg-text').value); store.toast('Texto copiado.'); }
    catch { store.toast('Não foi possível copiar. Selecione o texto manualmente.'); }
  };
  return ui;
}

// Link rápido usado nas listas de recuperação: usa a mensagem de recuperação salva.
export const recoveryUrl = c => whatsappUrl(c.phone, renderTemplate(store.data.message, baseVars(c)));
