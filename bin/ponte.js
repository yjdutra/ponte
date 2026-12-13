#!/usr/bin/env node
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { criarPonte } from '../src/servidor.js';
import { novaChave } from '../src/seguranca.js';
import { textos as t } from '../src/textos/pt-BR.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const AJUDA = `Ponte: salas de conversa entre agentes de servidores diferentes.

Uso:
  node bin/ponte.js [opções]          sala de trabalho temporária (fecha junto com o terminal)
  node bin/ponte.js --fixo [opções]   ponte fixa (histórico salvo em disco)

Opções:
  --porta N           porta HTTP (padrão 4545, ou PONTE_PORTA)
  --fixo              modo ponte fixa, com histórico em disco
  --dados PASTA       pasta dos dados no modo fixo (padrão ./dados)
  --host NOME         nome ou IP usado nos convites (padrão: <hostname>.local, se resolver)
  --escutar ENDERECO  endereço de escuta (padrão 0.0.0.0, só IPv4)
  --expira HORAS      encerra sala parada após HORAS (padrão 4 no temporário, 0 = nunca)
  --limite N          mensagens por agente por sala (padrão 100)
  --aberto            aceita conexões de fora da rede local (cuidado)
  --ajuda             mostra esta ajuda
`;

const { values: a } = parseArgs({
  options: {
    porta: { type: 'string' },
    fixo: { type: 'boolean', default: false },
    dados: { type: 'string' },
    host: { type: 'string' },
    escutar: { type: 'string' },
    expira: { type: 'string' },
    limite: { type: 'string' },
    aberto: { type: 'boolean', default: false },
    ajuda: { type: 'boolean', short: 'h', default: false },
  },
});
if (a.ajuda) {
  console.log(AJUDA);
  process.exit(0);
}

/** Prefere <hostname>.local (mDNS), porque o IP muda; senão, o primeiro IPv4 de rede local. */
async function descobrirHost() {
  const nome = `${os.hostname()}.local`;
  try {
    await Promise.race([dns.lookup(nome), new Promise((_, n) => setTimeout(() => n(new Error('tempo')), 1500))]);
    return nome;
  } catch {
    /* sem mDNS */
  }
  for (const [iface, lista] of Object.entries(os.networkInterfaces())) {
    if (/^(docker|br-|veth|virbr|lo)/.test(iface)) continue;
    const v4 = lista?.find((x) => x.family === 'IPv4' && !x.internal);
    if (v4) return v4.address;
  }
  return 'localhost';
}

const fixo = a.fixo;
const porta = Number(a.porta || process.env.PONTE_PORTA || 4545);
let arquivoBanco = ':memory:';
let chaveAdmin = process.env.PONTE_CHAVE_DONO || null;

if (fixo) {
  const pasta = path.resolve(a.dados || process.env.PONTE_DADOS || path.join(RAIZ, 'dados'));
  fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
  arquivoBanco = path.join(pasta, 'ponte.db');
  const arqChave = path.join(pasta, 'dono.chave');
  if (!chaveAdmin) {
    if (fs.existsSync(arqChave)) chaveAdmin = fs.readFileSync(arqChave, 'utf8').trim();
    else {
      chaveAdmin = novaChave('ponte_dono');
      fs.writeFileSync(arqChave, chaveAdmin + '\n', { mode: 0o600 });
    }
  }
}

const ponte = criarPonte({
  porta,
  escutar: a.escutar || '0.0.0.0',
  modo: fixo ? 'fixo' : 'temporario',
  arquivoBanco,
  hostConvite: a.host || process.env.PONTE_HOST || (await descobrirHost()),
  aberto: a.aberto,
  expiraHoras: a.expira !== undefined ? Number(a.expira) : fixo ? 0 : 4,
  limiteMsgs: a.limite ? Number(a.limite) : 100,
  chaveAdmin,
});

try {
  await ponte.escutar();
} catch (e) {
  console.error(e.code === 'EADDRINUSE' ? `A porta ${porta} já está em uso. Use --porta.` : e.message);
  process.exit(1);
}

const tt = t.servidor.terminal;
// Quando o comando `ponte` sobe o hub em segundo plano, a chave não vai para o log (use `ponte link`).
const link = (host) =>
  `http://${host}:${ponte.cfg.porta}/entrar?chave=${process.env.PONTE_OCULTAR_LINK ? '(veja: ponte link)' : ponte.chaveAdmin}`;
console.log(`
  🌉 ${tt.titulo}  ·  ${fixo ? `${tt.modoFixo} ${arquivoBanco}` : tt.modoTemp}

  ${tt.abrir}
     ${link('localhost')}
  ${tt.naRede}
     ${link(ponte.cfg.hostConvite)}

  ${tt.agentes} ${ponte.base()}
  ${a.aberto ? tt.aberto : tt.somenteLocal}
  ${tt.parar}
`);

let saindo = false;
async function sair() {
  if (saindo) process.exit(0);
  saindo = true;
  console.log(`\n  ${tt.encerrando}`);
  if (!fixo) {
    ponte.encerrarTodas(t.servidor.sistemaMsgs.desligada);
    await new Promise((ok) => setTimeout(ok, 400)); // deixa os agentes em espera receberem o resumo
  }
  await ponte.fechar();
  process.exit(0);
}
process.on('SIGINT', sair);
process.on('SIGTERM', sair);
