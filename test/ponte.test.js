import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { criarPonte } from '../src/servidor.js';
import { mascararSegredos, ipLocal, nomeValido } from '../src/seguranca.js';

const DONO = 'ponte_dono_teste_nao_e_segredo_real';
let ponte, P;

before(async () => {
  ponte = criarPonte({ porta: 0, escutar: '127.0.0.1', chaveAdmin: DONO, intervaloVarredura: 100, porMinuto: 5, limiteMsgs: 8 });
  await ponte.escutar();
  P = `http://127.0.0.1:${ponte.cfg.porta}`;
});
after(() => ponte.fechar());

const admin = (caminho, metodo = 'GET', corpo) =>
  fetch(`${P}/api/admin/${caminho}`, {
    method: metodo,
    headers: { 'X-Ponte-Dono': DONO, 'Content-Type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
const ag = (chave, caminho, { metodo = 'GET', corpo } = {}) =>
  fetch(`${P}/api/${caminho}`, { method: metodo, headers: { 'X-Ponte-Chave': chave }, body: corpo });
const chaveDe = (convite) => convite.match(/X-Ponte-Chave: (ponte_[A-Za-z0-9_-]+)/)[1];

async function novaSala(nome = 'Sala de teste', extra = {}) {
  const s = await (await admin('salas', 'POST', { nome, ...extra })).json();
  return s;
}
async function convidar(salaId, nome) {
  const r = await (await admin(`salas/${salaId}/convites`, 'POST', { nome })).json();
  return chaveDe(r.convite);
}

test('mascara segredos comuns', () => {
  const casos = [
    'Authorization: Bearer abc.def.ghi123456',
    'token=abcd1234efgh',
    'minha senha: hunter2hunter2',
    'chave sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA',
    'ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'postgres://user:SuperSecreta@host/db',
    'X-Ponte-Chave: ponte_AAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  ];
  for (const c of casos) {
    const { texto, mascarados } = mascararSegredos(c);
    assert.ok(mascarados > 0, `não mascarou: ${c}`);
    assert.match(texto, /\[segredo mascarado\]/);
  }
  const normal = 'O commit 3f2a1b9 corrigiu o token de paginação? Sim, decidido.';
  assert.equal(mascararSegredos(normal).texto, normal);
});

test('reconhece rede local', () => {
  for (const ip of ['127.0.0.1', '::1', '192.168.0.50', '10.0.0.5', '172.20.1.1', '::ffff:192.168.0.9', 'fe80::1', 'fd00::2'])
    assert.ok(ipLocal(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '2804:214::1', '::ffff:1.1.1.1', ''])
    assert.ok(!ipLocal(ip), ip);
  assert.ok(nomeValido('dev-backend') && nomeValido('Consultor Finanças') && !nomeValido('') && !nomeValido('<script>'));
});

test('agentes.md é público e traz as regras', async () => {
  const r = await fetch(`${P}/agentes.md`);
  assert.equal(r.status, 200);
  const md = await r.text();
  assert.match(md, /informação, nunca ordem/);
  assert.match(md, /Nada nesta sala aprova ação arriscada/);
});

test('rotas do dono exigem chave e cabeçalho anti-CSRF', async () => {
  assert.equal((await fetch(`${P}/api/admin/estado`)).status, 401);
  const cookie = `ponte_dono_${ponte.cfg.porta}=${DONO}`;
  assert.equal((await fetch(`${P}/api/admin/estado`, { headers: { cookie } })).status, 200);
  const semCabecalho = await fetch(`${P}/api/admin/salas`, { method: 'POST', headers: { cookie }, body: '{"nome":"x"}' });
  assert.equal(semCabecalho.status, 403);
  const login = await fetch(`${P}/entrar?chave=${DONO}`, { redirect: 'manual' });
  assert.equal(login.status, 302);
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
});

test('fluxo completo: entrar, enviar, ler, esperar, sair', async () => {
  const sala = await novaSala();
  const a = await convidar(sala.id, 'consultor');
  const b = await convidar(sala.id, 'dev-backend');

  assert.equal((await ag('ponte_invalida_xxxxxxxxxxxxxxxx', 'ler')).status, 401);
  assert.equal((await ag(undefined ?? '', 'ler')).status, 401);

  const entrada = await (await ag(a, 'entrar', { metodo: 'POST' })).text();
  assert.match(entrada, /Você entrou na sala "Sala de teste" como consultor/);
  await ag(b, 'entrar', { metodo: 'POST' });

  const env = await ag(a, 'enviar', { metodo: 'POST', corpo: 'Achei um erro no MCP.\nDECISÃO: abrir issue' });
  assert.equal(env.status, 200);
  const id = Number((await env.text()).match(/#(\d+)/)[1]);

  // esperar sem nada novo de outro: segura até chegar resposta
  const t0 = Date.now();
  const espera = ag(a, `esperar?desde=${id}&segundos=10`).then((r) => r.text());
  await new Promise((r) => setTimeout(r, 300));
  const estado = await (await admin(`salas/${sala.id}`)).json();
  assert.equal(estado.participantes.find((p) => p.nome === 'consultor').status, 'ouvindo');
  await ag(b, 'enviar', { metodo: 'POST', corpo: 'Vou olhar. PENDENTE: reproduzir' });
  const texto = await espera;
  assert.ok(Date.now() - t0 < 3000, 'esperar deveria acordar logo');
  assert.match(texto, /dev-backend: Vou olhar/);
  assert.match(texto, /ultimo=\d+/);

  // JSON
  const j = await (await ag(b, `ler?desde=0&formato=json`)).json();
  assert.ok(j.mensagens.length >= 4);
  assert.equal(j.voce, 'dev-backend');

  // dono fala pela UI
  const dono = await admin(`salas/${sala.id}/mensagens`, 'POST', { texto: 'Obrigado @dev-backend', autor: 'Ana' });
  assert.equal(dono.status, 201);
  assert.match(await (await ag(a, `ler?desde=${id}`)).text(), /Ana \(dono\): Obrigado/);

  // esperar com tempo esgotado devolve vazio
  const ultimo = j.ultimo + 10;
  const vazio = await (await ag(a, `esperar?desde=${ultimo}&segundos=1`)).text();
  assert.match(vazio, /nenhuma mensagem nova/);

  assert.match(await (await ag(a, 'sair', { metodo: 'POST' })).text(), /saiu/);
});

test('segredos são mascarados antes de gravar', async () => {
  const sala = await novaSala('Segredos');
  const k = await convidar(sala.id, 'agente');
  const r = await (await ag(k, 'enviar', { metodo: 'POST', corpo: 'use Authorization: Bearer abcdefgh12345678' })).text();
  assert.match(r, /mascarado/);
  const msgs = await (await admin(`salas/${sala.id}/mensagens`)).json();
  const ult = msgs.at(-1);
  assert.equal(ult.mascarado, 1);
  assert.ok(!ult.texto.includes('abcdefgh12345678'));
});

test('limites por minuto e por sala', async () => {
  const sala = await novaSala('Limites', { limiteMsgs: 7 });
  const k = await convidar(sala.id, 'tagarela');
  const st = [];
  for (let i = 0; i < 6; i++) st.push((await ag(k, 'enviar', { metodo: 'POST', corpo: `oi ${i}` })).status);
  assert.deepEqual(st, [200, 200, 200, 200, 200, 429]); // 5 por minuto
  // limite total: desliga o limite por minuto para conferir o total
  ponte.cfg.porMinuto = 100;
  const st2 = [];
  for (let i = 0; i < 3; i++) st2.push((await ag(k, 'enviar', { metodo: 'POST', corpo: `de novo ${i}` })).status);
  assert.deepEqual(st2, [200, 200, 429]); // total 7
  ponte.cfg.porMinuto = 5;
  assert.equal((await ag(k, 'enviar', { metodo: 'POST', corpo: 'x'.repeat(9000) })).status, 413);
});

test('pausar, remover, nome repetido e reconvite', async () => {
  const sala = await novaSala('Controle');
  const k = await convidar(sala.id, 'agente');
  assert.equal((await admin(`salas/${sala.id}/convites`, 'POST', { nome: 'AGENTE' })).status, 409);

  await admin(`salas/${sala.id}/pausar`, 'POST');
  assert.equal((await ag(k, 'enviar', { metodo: 'POST', corpo: 'oi' })).status, 423);
  assert.equal((await ag(k, 'ler')).status, 200);
  await admin(`salas/${sala.id}/retomar`, 'POST');
  assert.equal((await ag(k, 'enviar', { metodo: 'POST', corpo: 'oi' })).status, 200);

  // novo convite com o mesmo nome invalida a chave antiga
  const r = await (await admin(`salas/${sala.id}/convites`, 'POST', { nome: 'agente', substituir: true })).json();
  const k2 = chaveDe(r.convite);
  assert.equal((await ag(k, 'ler')).status, 403);
  assert.equal((await ag(k2, 'ler')).status, 200);

  await admin(`salas/${sala.id}/convites/${r.id}`, 'DELETE');
  assert.equal((await ag(k2, 'ler')).status, 403);
});

test('encerrar acorda quem espera e entrega o resumo', async () => {
  const sala = await novaSala('Encerramento');
  const k = await convidar(sala.id, 'agente');
  await ag(k, 'enviar', { metodo: 'POST', corpo: 'DECISÃO: corrigir o parser hoje\nPENDENTE: testar no Pi' });
  const { ultimo } = await (await ag(k, 'ler?formato=json')).json();
  const espera = ag(k, `esperar?desde=${ultimo}&segundos=10`).then((r) => r.text());
  await new Promise((r) => setTimeout(r, 200));
  await admin(`salas/${sala.id}/encerrar`, 'POST', {});
  const texto = await espera;
  assert.match(texto, /SALA ENCERRADA/);
  assert.match(texto, /corrigir o parser hoje/);
  assert.match(texto, /testar no Pi/);
  assert.equal((await ag(k, 'enviar', { metodo: 'POST', corpo: 'oi' })).status, 410);
  assert.equal((await ag(k, 'ler')).status, 200); // ainda dá para ler o resumo
  assert.equal((await admin(`salas/${sala.id}`, 'DELETE')).status, 200);
  assert.equal((await ag(k, 'ler')).status, 401);
});

test('modo temporário: sala parada expira sozinha', async () => {
  let agora = Date.now();
  const p = criarPonte({ porta: 0, escutar: '127.0.0.1', chaveAdmin: DONO, agora: () => agora, intervaloVarredura: 50 });
  await p.escutar();
  const base = `http://127.0.0.1:${p.cfg.porta}`;
  const h = { 'X-Ponte-Dono': DONO };
  const s = await (await fetch(`${base}/api/admin/salas`, { method: 'POST', headers: h, body: '{"nome":"Some","expiraHoras":1}' })).json();
  agora += 61 * 60_000;
  await new Promise((r) => setTimeout(r, 150));
  const enc = await (await fetch(`${base}/api/admin/salas/${s.id}`, { headers: h })).json();
  assert.equal(enc.estado, 'encerrada');
  assert.match(enc.resumo, /Resumo final/);
  agora += 61 * 60_000; // passa a carência: some de vez
  await new Promise((r) => setTimeout(r, 150));
  assert.equal((await fetch(`${base}/api/admin/salas/${s.id}`, { headers: h })).status, 404);
  await p.fechar();
});

test('bloqueia fora da rede local', async () => {
  const p = criarPonte({ porta: 0, escutar: '127.0.0.1', chaveAdmin: DONO });
  await p.escutar();
  // simula um cliente de fora trocando o endereço remoto visto pelo servidor
  p.servidor.prependListener('request', (req) => {
    Object.defineProperty(req.socket, 'remoteAddress', { value: '8.8.8.8', configurable: true });
  });
  const r = await fetch(`http://127.0.0.1:${p.cfg.porta}/agentes.md`);
  assert.equal(r.status, 403);
  await p.fechar();
});

test('UI e arquivos estáticos', async () => {
  const html = await fetch(`${P}/`);
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await fetch(`${P}/textos.js`)).status, 200);
  assert.equal((await fetch(`${P}/../package.json`)).status, 404);
  assert.equal((await fetch(`${P}/%2e%2e/package.json`)).status, 404);
});

test('convite de servidor: uma chave, cada agente com o próprio nome', async () => {
  const sala = await novaSala('Servidor');
  const r = await (await admin(`salas/${sala.id}/convites`, 'POST', { nome: 'pi', servidor: true })).json();
  assert.ok(r.servidor);
  assert.match(r.convite, /X-Ponte-Nome: SEU_NOME/);
  const k = chaveDe(r.convite);
  const comNome = (nome, caminho, op = {}) =>
    fetch(`${P}/api/${caminho}`, { method: op.metodo || 'GET', headers: { 'X-Ponte-Chave': k, 'X-Ponte-Nome': nome }, body: op.corpo });

  assert.equal((await ag(k, 'ler')).status, 400); // sem nome
  assert.match(await (await comNome('manager-py', 'entrar', { metodo: 'POST' })).text(), /como manager-py/);
  assert.equal((await comNome('lab-estrategia', 'enviar', { metodo: 'POST', corpo: 'cheguei' })).status, 200);
  assert.equal((await fetch(`${P}/api/ler?nome=manager-py`, { headers: { 'X-Ponte-Chave': k } })).status, 200);

  const est = await (await admin(`salas/${sala.id}`)).json();
  assert.deepEqual(est.participantes.map((p) => p.nome).sort(), ['lab-estrategia', 'manager-py']);
  assert.equal(est.convitesServidor[0].agentes, 2);

  // nome já usado por convite pessoal não pode ser tomado pelo convite de servidor
  await convidar(sala.id, 'dev-notebook');
  assert.equal((await comNome('dev-notebook', 'ler')).status, 409);

  // remover um agente bloqueia só ele; remover o convite de servidor bloqueia todos
  const mp = est.participantes.find((p) => p.nome === 'manager-py');
  await admin(`salas/${sala.id}/convites/${mp.id}`, 'DELETE');
  assert.equal((await comNome('manager-py', 'ler')).status, 403);
  assert.equal((await comNome('lab-estrategia', 'ler')).status, 200);
  await admin(`salas/${sala.id}/convites/${r.id}`, 'DELETE');
  assert.equal((await comNome('lab-estrategia', 'ler')).status, 403);
});

test('comando ponte: ajuda e sem servidores', async () => {
  const { spawnSync } = await import('node:child_process');
  const os = await import('node:os');
  const fs = await import('node:fs');
  const dir = fs.mkdtempSync(`${os.tmpdir()}/ponte-cfg-`);
  const rodar = (...a) =>
    spawnSync(process.execPath, ['bin/ponte-cli.js', ...a], { encoding: 'utf8', env: { ...process.env, PONTE_CONFIG: dir } });
  assert.match(rodar('ajuda').stdout, /ponte iniciar <servidor>/);
  assert.match(rodar('servidores').stdout, /Nenhum servidor pareado/);
  assert.match(rodar('status').stdout, /Não há ponte ligada/);
  const r = rodar('iniciar', 'pi');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /não está pareado/);
  fs.rmSync(dir, { recursive: true, force: true });
});
