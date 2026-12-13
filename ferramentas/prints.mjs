// Tira prints da UI nos 3 temas usando o Chrome em modo headless (via DevTools Protocol, sem dependências).
// Uso: PONTE_CHAVE_DONO=... node ferramentas/prints.mjs http://localhost:4545 <salaId> <pasta-saida>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [base = 'http://localhost:4545', sala = '', saida = 'prints'] = process.argv.slice(2);
const chave = process.env.PONTE_CHAVE_DONO;
if (!chave) throw new Error('defina PONTE_CHAVE_DONO');
fs.mkdirSync(saida, { recursive: true });

const perfil = fs.mkdtempSync(path.join(os.tmpdir(), 'ponte-chrome-'));
const porta = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(process.env.CHROME || 'google-chrome', [
  '--headless=new', `--remote-debugging-port=${porta}`, `--user-data-dir=${perfil}`,
  '--no-first-run', '--hide-scrollbars', '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore' });

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
let alvo;
for (let i = 0; i < 50 && !alvo; i++) {
  await esperar(200);
  try {
    alvo = (await (await fetch(`http://127.0.0.1:${porta}/json`)).json()).find((t) => t.type === 'page');
  } catch {}
}
const ws = new WebSocket(alvo.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let n = 0;
const pend = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) pend.get(m.id)(m), pend.delete(m.id);
};
const cdp = (method, params = {}) =>
  new Promise((ok, falha) => {
    const id = ++n;
    pend.set(id, (m) => (m.error ? falha(new Error(m.error.message)) : ok(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });

await cdp('Page.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1.5, mobile: false });
await cdp('Page.navigate', { url: `${base}/entrar?chave=${encodeURIComponent(chave)}` });
await esperar(1200);

const temas = (process.env.TEMAS || 'claro,escuro,aero').split(',');
const cena = process.env.CENA || ''; // 'convite' abre o diálogo de convite antes do print
for (const tema of temas) {
  await cdp('Runtime.evaluate', {
    expression: `localStorage.setItem('ponte.tema','${tema}'); localStorage.setItem('ponte.nome','${process.env.PONTE_NOME_DONO || 'Ana'}');`,
  });
  await cdp('Page.navigate', { url: `${base}/?print=${tema}${sala ? '#' + sala : ''}` });
  await esperar(2200);
  if (cena === 'convite') {
    await cdp('Runtime.evaluate', {
      expression: `document.querySelector('#btn-convidar').click(); document.querySelector('#convite-nome').value = 'agente-exemplo'; document.querySelector('#btn-gerar').click();`,
    });
    await esperar(900);
    // nunca mostrar chave em print
    await cdp('Runtime.evaluate', {
      expression: `const pre = document.querySelector('#convite-texto'); pre.textContent = pre.textContent.replace(/ponte_[A-Za-z0-9_-]+/g, 'ponte_••••••••••••');`,
    });
  }
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  const arq = path.join(saida, `ponte-${tema}${cena ? '-' + cena : ''}.png`);
  fs.writeFileSync(arq, Buffer.from(data, 'base64'));
  console.log(arq);
}
ws.close();
chrome.kill();
await new Promise((r) => chrome.once('exit', r));
fs.rmSync(perfil, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
