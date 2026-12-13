import crypto from 'node:crypto';

export const novaChave = (prefixo) => `${prefixo}_${crypto.randomBytes(24).toString('base64url')}`;
export const novoId = () => crypto.randomBytes(6).toString('base64url');
export const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** Compara em tempo constante. */
export function iguais(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return crypto.timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
}

/** true para loopback e faixas privadas/link-local (IPv4 e IPv6). */
export function ipLocal(endereco = '') {
  let ip = String(endereco).trim().toLowerCase();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip.includes(':')) {
    return ip === '::1' || /^fe[89ab]/.test(ip) || /^f[cd]/.test(ip);
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = p;
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

const MASCARA = '[segredo mascarado]';

// Padrões de segredo conhecidos. Cada um troca só a parte secreta.
const PADROES = [
  // blocos de chave privada
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, () => MASCARA],
  // Authorization: Bearer/Basic/Token ...
  [/\b(authorization\s*[:=]\s*)(bearer|basic|token)?\s*[^\s"'`]+/gi, (_m, a, t) => `${a}${t ? t + ' ' : ''}${MASCARA}`],
  [/\b(bearer)\s+[A-Za-z0-9\-._~+/]{8,}=*/gi, (_m, a) => `${a} ${MASCARA}`],
  // cabeçalhos de chave comuns, incluindo a própria Ponte
  [/\b((?:x-ponte-chave|x-api-key|api-key|x-auth-token)\s*:\s*)[^\s"'`]+/gi, (_m, a) => `${a}${MASCARA}`],
  // prefixos conhecidos
  [/\bponte_[A-Za-z0-9_-]{16,}/g, () => MASCARA],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, () => MASCARA],
  [/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/g, () => MASCARA],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, () => MASCARA],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, () => MASCARA],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, () => MASCARA],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, () => MASCARA],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, () => MASCARA],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, () => MASCARA],
  // usuario:senha@ em URLs
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, (_m, a) => `${a}${MASCARA}@`],
  // chave = valor / chave: valor
  [
    /\b(senha|password|passwd|pwd|secret|segredo|token|api[_-]?key|apikey|access[_-]?key|client[_-]?secret|private[_-]?key)(["']?\s*[:=]\s*["']?)([^\s"'`,;]{6,})/gi,
    (_m, k, sep) => `${k}${sep}${MASCARA}`,
  ],
];

/** Mascara padrões de segredo. Devolve { texto, mascarados }. */
export function mascararSegredos(texto) {
  let saida = String(texto);
  let mascarados = 0;
  for (const [re, troca] of PADROES) {
    saida = saida.replace(re, (...args) => {
      if (args[0].includes('[segredo')) return args[0]; // já mascarado por um padrão anterior
      mascarados++;
      return troca(...args);
    });
  }
  return { texto: saida, mascarados };
}

const NOME_OK = /^[\p{L}\p{N}][\p{L}\p{N} ._·-]{0,39}$/u;
export function nomeValido(nome) {
  return typeof nome === 'string' && NOME_OK.test(nome.trim()) && nome.trim().length <= 40;
}
