import { store } from './store.js';

// Bucket privado. Cada empresa só grava/lê dentro da pasta "<workspace_id>/" (ver supabase/migrations).
export const BUCKET = 'company-assets';
export const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const MAX_INPUT_BYTES = 5 * 1024 * 1024;

const toBlob = (canvas, type, q) => new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('Não foi possível processar a imagem.')), type, q));
export const blobToDataURL = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });

// Valida, reduz (máx. 512px) e reexporta a imagem. Reexportar descarta metadados e
// garante que só PNG/JPEG chegam ao Storage e aos PDFs.
export async function prepareLogo(file, maxSize = 512) {
  if (!file) throw new Error('Selecione uma imagem.');
  if (!ALLOWED_TYPES.includes(file.type)) throw new Error('Use uma imagem PNG, JPG ou WebP.');
  if (file.size > MAX_INPUT_BYTES) throw new Error('A imagem deve ter no máximo 5 MB.');
  const src = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Não foi possível ler a imagem.')); i.src = src; });
    const scale = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0, w, h);
    let blob = await toBlob(canvas, 'image/png'), ext = 'png';
    if (blob.size > 600 * 1024) { // foto pesada: JPEG sobre fundo branco
      ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
      blob = await toBlob(canvas, 'image/jpeg', 0.85); ext = 'jpg';
    }
    return { blob, ext, width: w, height: h };
  } finally { URL.revokeObjectURL(src); }
}

function friendly(error) {
  const m = String(error?.message || error || '');
  if (/bucket not found/i.test(m)) return 'O armazenamento de imagens ainda não foi configurado no Supabase. Aplique a migração do Storage (supabase/migrations).';
  if (/row-level security|not authorized|unauthorized|403/i.test(m)) return 'Sem permissão para enviar a imagem. Confira as políticas do Storage.';
  if (/mime|type/i.test(m)) return 'Formato de imagem não aceito pelo Storage.';
  return 'Não foi possível enviar a imagem. Tente novamente.';
}

export async function uploadLogo(file) {
  const { supabase, workspaceId } = store;
  if (!supabase || !workspaceId) throw new Error('Sessão indisponível. Entre novamente.');
  const { blob, ext } = await prepareLogo(file);
  const path = `${workspaceId}/logo-${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: blob.type, upsert: false, cacheControl: '3600' });
  if (error) throw new Error(friendly(error));
  return path;
}

export function clearLogo() {
  if (store.logo.url) URL.revokeObjectURL(store.logo.url);
  store.logo = { path: '', url: '', dataUrl: '' };
}

// Baixa a logo (bucket privado) e guarda URL local + data URL para os PDFs.
export async function loadLogo(path) {
  const { supabase, workspaceId } = store;
  if (!path || !supabase || !workspaceId || !String(path).startsWith(`${workspaceId}/`)) { clearLogo(); return false; }
  if (store.logo.path === path && store.logo.dataUrl) return true;
  const { data: blob, error } = await supabase.storage.from(BUCKET).download(path);
  if (error || !blob) { clearLogo(); return false; }
  const dataUrl = await blobToDataURL(blob);
  clearLogo();
  store.logo = { path, url: URL.createObjectURL(blob), dataUrl };
  return true;
}

export async function removeLogoFile(path) {
  if (!path || !String(path).startsWith(`${store.workspaceId}/`)) return;
  try { await store.supabase.storage.from(BUCKET).remove([path]); } catch { /* melhor esforço */ }
}
