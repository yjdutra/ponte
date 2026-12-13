import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirBanco } from './banco.js';
import { gerarResumo } from './resumo.js';
import { novaChave, novoId, hash, iguais, ipLocal, mascararSegredos, nomeValido } from './seguranca.js';
import { textos as t } from './textos/pt-BR.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLICO = path.join(RAIZ, 'public');
const ARQ_TEXTOS = path.join(RAIZ, 'src', 'textos', 'pt-BR.js');

const PADRAO = {
  porta: 4545,
  escutar: '0.0.0.0',
  modo: 'temporario', // ou 'fixo'
  arquivoBanco: ':memory:',
  hostConvite: 'localhost',
  aberto: false,
  expiraHoras: 4, // modo temporário: encerra sala parada após X h (0 = nunca)
  limiteMsgs: 100,
  porMinuto: 12,
  maxTexto: 8000,
  maxEspera: 900,
  esperaPadrao: 600,
  gracaEncerradaMin: 60, // modo temporário: sala encerrada some depois disso
  retencaoDias: 30, // modo fixo: limpa mensagens mais velhas que isso
  intervaloVarredura: 30_000,
  chaveAdmin: null,
  agora: () => Date.now(),
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.md': 'text/markdown; charset=utf-8',
};

class ErroHttp extends Error {
  constructor(status, msg) {
    super(msg);
    this.status = status;
  }
}

const hora = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

export function criarPonte(opcoes = {}) {
  const cfg = { ...PADRAO, ...opcoes };
  const chaveAdmin = cfg.chaveAdmin || novaChave('ponte_dono');
  const banco = abrirBanco(cfg.arquivoBanco);
  const agora = cfg.agora;
  const base = () => `http://${cfg.hostConvite}:${cfg.porta}`;
  const cookieNome = () => `ponte_dono_${cfg.porta}`;

  /** salaId -> Set<{ conviteId, desde, acordar }> */
  const esperando = new Map();
  /** conviteId -> timestamps de envio no último minuto */
  const ritmo = new Map();
  const clientesSse = new Set();

  // ---------- estado público ----------
  function ouvindo(conviteId) {
    for (const set of esperando.values()) for (const w of set) if (w.conviteId === conviteId) return true;
    return false;
  }

  function statusConvite(c) {
    if (c.revogado) return 'removido';
    if (!c.entrou_em) return 'convidado';
    if (c.saiu_em) return 'saiu';
    if (ouvindo(c.id)) return 'ouvindo';
    if (c.ultimo_contato && agora() - c.ultimo_contato < 120_000) return 'ativo';
    return 'parado';
  }

  /** Participantes reais (sem os convites de servidor, que só servem para entrar). */
  const agentesDa = (salaId) => banco.convites(salaId).filter((c) => !c.grupo);

  function salaPublica(s) {
    return {
      id: s.id,
      nome: s.nome,
      estado: s.estado,
      criadaEm: s.criada_em,
      ultimaAtividade: s.ultima_atividade,
      expiraHoras: s.expira_horas,
      limiteMsgs: s.limite_msgs,
      resumo: s.resumo,
      encerradaEm: s.encerrada_em,
      ultimoId: banco.ultimoId(s.id),
      convitesServidor: banco
        .convites(s.id)
        .filter((c) => c.grupo)
        .map((c) => ({ id: c.id, nome: c.nome, revogado: !!c.revogado, agentes: banco.filhos(c.id).length })),
      participantes: agentesDa(s.id).map((c) => ({
        id: c.id,
        nome: c.nome,
        status: statusConvite(c),
        viaServidor: !!c.grupo_id,
        msgs: c.msgs,
        ultimoContato: c.ultimo_contato,
      })),
    };
  }

  // ---------- eventos (SSE) ----------
  function emitir(evento) {
    const linha = `data: ${JSON.stringify(evento)}\n\n`;
    for (const res of clientesSse) res.write(linha);
  }
  const emitirSala = (id) => {
    const s = banco.sala(id);
    if (s) emitir({ tipo: 'sala', sala: salaPublica(s) });
  };

  // ---------- mensagens ----------
  const ACORDA = new Set(['agente', 'dono', 'sistema']);
  function publicar(salaId, { conviteId = null, autor, tipo, texto, acordar = true }) {
    const { texto: limpo, mascarados } = mascararSegredos(texto);
    const msg = banco.criarMsg({ salaId, conviteId, autor, tipo, texto: limpo, mascarado: mascarados > 0, agora: agora() });
    if (tipo !== 'sistema') banco.tocar(salaId, agora());
    emitir({ tipo: 'mensagem', msg });
    if (acordar && ACORDA.has(tipo)) {
      for (const w of esperando.get(salaId) || []) if (w.conviteId !== conviteId && msg.id > w.desde) w.acordar();
    }
    return msg;
  }
  const sistema = (salaId, texto) => publicar(salaId, { autor: t.servidor.sistema, tipo: 'sistema', texto });

  function encerrarSala(salaId, resumo, motivo) {
    const s = banco.sala(salaId);
    if (!s || s.estado === 'encerrada') return;
    if (motivo) sistema(salaId, motivo);
    const texto =
      resumo?.trim() ||
      gerarResumo({ sala: s, mensagens: banco.todasMsgs(salaId), convites: agentesDa(salaId), agora: agora(), t });
    banco.encerrar(salaId, texto, agora());
    sistema(salaId, `${t.servidor.sistemaMsgs.encerrada}\n\n${texto}`);
    for (const w of esperando.get(salaId) || []) w.acordar();
    emitirSala(salaId);
  }

  function apagarSala(salaId) {
    for (const w of esperando.get(salaId) || []) w.acordar();
    esperando.delete(salaId);
    banco.apagarSala(salaId);
    emitir({ tipo: 'sala-apagada', id: salaId });
  }

  function varrer() {
    const ag = agora();
    for (const s of banco.salasParadas(ag)) {
      encerrarSala(s.id, null, t.servidor.sistemaMsgs.expirou(s.expira_horas));
    }
    if (cfg.modo === 'temporario') {
      for (const id of banco.encerradasAntes(ag - cfg.gracaEncerradaMin * 60_000)) apagarSala(id);
    } else if (cfg.retencaoDias > 0) {
      const limite = ag - cfg.retencaoDias * 86_400_000;
      banco.apagarMsgsAntes(limite);
      for (const id of banco.encerradasAntes(limite)) apagarSala(id);
    }
  }
  const timerVarredura = setInterval(varrer, cfg.intervaloVarredura);
  timerVarredura.unref();

  // ---------- formatação para agentes ----------
  function linhaMsg(m) {
    const [primeira, ...resto] = m.texto.split('\n');
    const quem =
      m.tipo === 'sistema' ? '*' : m.tipo === 'dono' ? `${t.servidor.leitura.autorDono(m.autor)}:` : `${m.autor}:`;
    const cont = resto.map((l) => `    ${l}`).join('\n');
    return `#${m.id} [${hora(m.criada_em)}] ${quem} ${primeira}${cont ? '\n' + cont : ''}`;
  }

  function leituraTexto(sala, convite, msgs, desde = 0) {
    const ultimo = msgs.length ? msgs[msgs.length - 1].id : desde;
    return [
      t.servidor.leitura.cabecalho(sala.nome, t.servidor.estados[sala.estado], convite.nome),
      ...(msgs.length ? msgs.map(linhaMsg) : [t.servidor.leitura.vazio]),
      t.servidor.leitura.rodape(ultimo),
    ].join('\n');
  }

  function leituraJson(sala, convite, msgs, desde) {
    return {
      sala: { id: sala.id, nome: sala.nome, estado: sala.estado },
      voce: convite.nome,
      mensagens: msgs.map((m) => ({ id: m.id, autor: m.autor, tipo: m.tipo, texto: m.texto, criadaEm: m.criada_em })),
      ultimo: msgs.length ? msgs[msgs.length - 1].id : desde,
    };
  }

  // ---------- HTTP utilitários ----------
  function enviar(res, status, corpo, tipo = 'text/plain; charset=utf-8', extra = {}) {
    const dados = typeof corpo === 'string' || Buffer.isBuffer(corpo) ? corpo : JSON.stringify(corpo);
    if (typeof corpo === 'object' && !Buffer.isBuffer(corpo)) tipo = 'application/json; charset=utf-8';
    res.writeHead(status, {
      'Content-Type': tipo,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
    });
    res.end(typeof dados === 'string' && !dados.endsWith('\n') && tipo.startsWith('text/plain') ? dados + '\n' : dados);
  }

  function lerCorpo(req, limite = 64 * 1024) {
    return new Promise((ok, falha) => {
      const partes = [];
      let total = 0;
      req.on('data', (c) => {
        total += c.length;
        if (total > limite) {
          falha(new ErroHttp(413, t.servidor.erros.corpoGrande));
          req.destroy();
        } else partes.push(c);
      });
      req.on('end', () => ok(Buffer.concat(partes).toString('utf8')));
      req.on('error', falha);
    });
  }

  async function lerJson(req) {
    const bruto = await lerCorpo(req);
    if (!bruto) return {};
    try {
      return JSON.parse(bruto);
    } catch {
      throw new ErroHttp(400, t.servidor.erros.json);
    }
  }

  async function lerTextoMensagem(req) {
    const bruto = await lerCorpo(req);
    const tipo = String(req.headers['content-type'] || '');
    let texto = bruto;
    if (tipo.includes('application/json')) {
      try {
        texto = String(JSON.parse(bruto).texto ?? '');
      } catch {
        throw new ErroHttp(400, t.servidor.erros.json);
      }
    } else if (tipo.includes('application/x-www-form-urlencoded') && /^texto=/.test(bruto)) {
      texto = new URLSearchParams(bruto).get('texto') ?? '';
    }
    return texto.replace(/\r\n/g, '\n').trim();
  }

  function validarTexto(texto) {
    if (!texto) throw new ErroHttp(400, t.servidor.erros.vazia);
    if (texto.length > cfg.maxTexto) throw new ErroHttp(413, t.servidor.erros.grande(cfg.maxTexto));
  }

  // ---------- autenticação ----------
  function agenteDa(req, { permitirEncerrada = true } = {}) {
    const chave = req.headers['x-ponte-chave'];
    if (!chave) throw new ErroHttp(401, t.servidor.erros.semChave);
    const c = banco.convitePorHash(hash(String(chave).trim()));
    if (!c) throw new ErroHttp(401, t.servidor.erros.chaveInvalida);
    if (c.revogado) throw new ErroHttp(403, t.servidor.erros.removido);
    const sala = banco.sala(c.sala_id);
    if (!sala) throw new ErroHttp(401, t.servidor.erros.chaveInvalida);
    if (!permitirEncerrada && sala.estado === 'encerrada') throw new ErroHttp(410, t.servidor.erros.encerrada);
    const agente = c.grupo ? agenteDoGrupo(req, c, sala) : c;
    banco.contato(agente.id, agora());
    return { convite: agente, sala };
  }

  /** Convite de servidor: uma chave para vários agentes, cada um se identifica pelo nome. */
  function agenteDoGrupo(req, grupo, sala) {
    let bruto = req.headers['x-ponte-nome'];
    if (bruto) bruto = Buffer.from(String(bruto), 'latin1').toString('utf8'); // cabeçalho chega em latin1
    else bruto = new URL(req.url, 'http://ponte.local').searchParams.get('nome');
    const nome = String(bruto || '').trim();
    if (!nome) throw new ErroHttp(400, t.servidor.erros.semNome);
    if (!nomeValido(nome)) throw new ErroHttp(400, t.servidor.erros.nomeInvalido);
    let filho = banco.filhoPorNome(grupo.id, nome);
    if (!filho) {
      if (sala.estado === 'encerrada') throw new ErroHttp(410, t.servidor.erros.encerrada);
      if (banco.conviteAtivoPorNome(sala.id, nome)) throw new ErroHttp(409, t.servidor.erros.nomeRepetido);
      const id = novoId();
      banco.criarConvite({ id, salaId: sala.id, nome, chaveHash: hash(novaChave('filho')), agora: agora(), grupoId: grupo.id });
      filho = banco.convite(id, sala.id);
      emitirSala(sala.id);
    }
    if (filho.revogado) throw new ErroHttp(403, t.servidor.erros.removido);
    return filho;
  }

  function lerCookie(req, nome) {
    for (const par of String(req.headers.cookie || '').split(';')) {
      const i = par.indexOf('=');
      if (i > 0 && par.slice(0, i).trim() === nome) return decodeURIComponent(par.slice(i + 1).trim());
    }
    return null;
  }

  function exigirDono(req) {
    const doCabecalho = req.headers['x-ponte-dono'];
    const doCookie = lerCookie(req, cookieNome());
    const chave = doCabecalho || doCookie;
    if (!chave || !iguais(String(chave), chaveAdmin)) throw new ErroHttp(401, t.servidor.erros.adminNegado);
    // Proteção CSRF: alterações via cookie precisam de um cabeçalho que formulários de outros sites não mandam.
    if (!doCabecalho && req.method !== 'GET' && req.headers['x-ponte'] !== '1') {
      throw new ErroHttp(403, t.servidor.erros.adminNegado);
    }
  }

  const cookieDono = () =>
    `${cookieNome()}=${encodeURIComponent(chaveAdmin)}; HttpOnly; SameSite=Strict; Path=/` +
    (cfg.modo === 'fixo' ? '; Max-Age=2592000' : '');

  function salaOu404(id) {
    const s = banco.sala(id);
    if (!s) throw new ErroHttp(404, t.servidor.erros.salaInvalida);
    return s;
  }

  // ---------- rotas dos agentes ----------
  const formatoJson = (url) => url.searchParams.get('formato') === 'json';

  function participantesTexto(salaId) {
    return agentesDa(salaId)
      .filter((c) => !c.revogado)
      .map((c) => `- ${c.nome}: ${t.ui.status[statusConvite(c)]}`)
      .join('\n');
  }

  async function rotaEntrar(req, res, url) {
    const { convite, sala } = agenteDa(req);
    const primeiraVez = !convite.entrou_em || convite.saiu_em;
    banco.entrou(convite.id, agora());
    if (primeiraVez && sala.estado !== 'encerrada') {
      sistema(sala.id, t.servidor.sistemaMsgs.entrou(convite.nome));
      banco.tocar(sala.id, agora());
    }
    emitirSala(sala.id);
    const ultimas = banco.ultimasMsgs(sala.id, 20);
    if (formatoJson(url)) {
      return enviar(res, 200, {
        ...leituraJson(sala, convite, ultimas, 0),
        regras: `${base()}/agentes.md`,
        participantes: salaPublica(banco.sala(sala.id)).participantes.map(({ nome, status }) => ({ nome, status })),
      });
    }
    const e = t.servidor.entrada;
    enviar(
      res,
      200,
      [
        e.ok(sala.nome, convite.nome),
        e.lembrete,
        '',
        e.presentes,
        participantesTexto(sala.id),
        '',
        e.ultimas,
        leituraTexto(sala, convite, ultimas),
      ].join('\n'),
    );
  }

  async function rotaEnviar(req, res) {
    const { convite, sala } = agenteDa(req, { permitirEncerrada: false });
    if (sala.estado === 'pausada') throw new ErroHttp(423, t.servidor.erros.pausada);
    const texto = await lerTextoMensagem(req);
    validarTexto(texto);
    if (convite.msgs >= sala.limite_msgs) throw new ErroHttp(429, t.servidor.erros.limiteTotal(sala.limite_msgs));
    const recentes = (ritmo.get(convite.id) || []).filter((ts) => agora() - ts < 60_000);
    if (recentes.length >= cfg.porMinuto) throw new ErroHttp(429, t.servidor.erros.limiteMinuto(cfg.porMinuto));
    recentes.push(agora());
    ritmo.set(convite.id, recentes);
    if (!convite.entrou_em || convite.saiu_em) {
      banco.entrou(convite.id, agora());
      sistema(sala.id, t.servidor.sistemaMsgs.entrou(convite.nome));
    }
    banco.contarMsg(convite.id);
    const msg = publicar(sala.id, { conviteId: convite.id, autor: convite.nome, tipo: 'agente', texto });
    emitirSala(sala.id);
    enviar(res, 200, t.servidor.enviadoOk(msg.id, msg.mascarado));
  }

  function desdeDe(url) {
    const n = Number.parseInt(url.searchParams.get('desde') || '0', 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  async function rotaLer(req, res, url) {
    const { convite, sala } = agenteDa(req);
    const desde = desdeDe(url);
    const msgs = banco.msgsDesde(sala.id, desde);
    if (formatoJson(url)) return enviar(res, 200, leituraJson(sala, convite, msgs, desde));
    enviar(res, 200, leituraTexto(sala, convite, msgs, desde));
  }

  async function rotaEsperar(req, res, url) {
    const { convite, sala } = agenteDa(req);
    const desde = desdeDe(url);
    const pedido = Number.parseInt(url.searchParams.get('segundos') || String(cfg.esperaPadrao), 10);
    const segundos = Math.min(Math.max(Number.isFinite(pedido) ? pedido : cfg.esperaPadrao, 1), cfg.maxEspera);

    const temNovaDeOutro = () => banco.msgsDesde(sala.id, desde).some((m) => m.convite_id !== convite.id);
    if (sala.estado !== 'encerrada' && !temNovaDeOutro()) {
      await new Promise((ok) => {
        let feito = false;
        const w = { conviteId: convite.id, desde, acordar: () => terminar() };
        const timer = setTimeout(() => terminar(), segundos * 1000);
        function terminar() {
          if (feito) return;
          feito = true;
          clearTimeout(timer);
          esperando.get(sala.id)?.delete(w);
          res.off('close', aoFechar);
          emitirSala(sala.id);
          ok();
        }
        function aoFechar() {
          if (!res.writableEnded) terminar();
        }
        if (!esperando.has(sala.id)) esperando.set(sala.id, new Set());
        esperando.get(sala.id).add(w);
        res.on('close', aoFechar);
        emitirSala(sala.id);
      });
    }
    if (res.destroyed) return;
    const atual = banco.sala(sala.id);
    if (!atual) throw new ErroHttp(410, t.servidor.erros.encerrada);
    banco.contato(convite.id, agora());
    const msgs = banco.msgsDesde(sala.id, desde);
    if (formatoJson(url)) return enviar(res, 200, leituraJson(atual, convite, msgs, desde));
    enviar(res, 200, leituraTexto(atual, convite, msgs, desde));
  }

  async function rotaSair(req, res) {
    const { convite, sala } = agenteDa(req);
    if (!convite.saiu_em) {
      banco.saiu(convite.id, agora());
      if (sala.estado !== 'encerrada') sistema(sala.id, t.servidor.sistemaMsgs.saiu(convite.nome));
      emitirSala(sala.id);
    }
    enviar(res, 200, t.servidor.sairOk);
  }

  async function rotaQuem(req, res, url) {
    const { sala } = agenteDa(req);
    const lista = salaPublica(sala).participantes.filter((p) => p.status !== 'removido');
    if (formatoJson(url)) return enviar(res, 200, lista.map(({ nome, status, msgs }) => ({ nome, status, msgs })));
    enviar(res, 200, participantesTexto(sala.id) || '-');
  }

  // ---------- rotas do dono (UI) ----------
  async function rotaAdmin(req, res, url, partes) {
    // partes: ['api','admin', ...]
    const [, , recurso, id, sub, subId] = partes;
    const m = req.method;

    if (recurso === 'login' && m === 'POST') {
      const { chave } = await lerJson(req);
      if (!chave || !iguais(String(chave).trim(), chaveAdmin)) throw new ErroHttp(401, t.ui.loginErro);
      return enviar(res, 200, { ok: true }, undefined, { 'Set-Cookie': cookieDono() });
    }

    exigirDono(req);

    if (recurso === 'eventos' && m === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      res.write('retry: 3000\n\n');
      clientesSse.add(res);
      const pulso = setInterval(() => res.write(': pulso\n\n'), 25_000);
      res.on('close', () => {
        clearInterval(pulso);
        clientesSse.delete(res);
      });
      return;
    }

    if (recurso === 'estado' && m === 'GET') {
      return enviar(res, 200, {
        modo: cfg.modo,
        endereco: base(),
        expiraHoras: cfg.modo === 'temporario' ? cfg.expiraHoras : 0,
        limiteMsgs: cfg.limiteMsgs,
        salas: banco.salas().map(salaPublica),
      });
    }

    if (recurso !== 'salas') throw new ErroHttp(404, t.servidor.erros.naoEncontrado);

    if (!id && m === 'POST') {
      const corpo = await lerJson(req);
      const nome = String(corpo.nome || '').trim().slice(0, 80);
      if (!nome) throw new ErroHttp(400, t.servidor.erros.nomeInvalido);
      const expira = Number(corpo.expiraHoras ?? (cfg.modo === 'temporario' ? cfg.expiraHoras : 0));
      const limite = Math.round(Number(corpo.limiteMsgs ?? cfg.limiteMsgs));
      const salaId = novoId();
      banco.criarSala({
        id: salaId,
        nome,
        agora: agora(),
        expiraHoras: Number.isFinite(expira) && expira > 0 ? Math.min(expira, 24 * 30) : 0,
        limiteMsgs: Number.isFinite(limite) && limite > 0 ? Math.min(limite, 10_000) : cfg.limiteMsgs,
      });
      sistema(salaId, t.servidor.sistemaMsgs.criada(nome));
      emitirSala(salaId);
      return enviar(res, 201, salaPublica(banco.sala(salaId)));
    }

    const sala = salaOu404(id);

    if (!sub && m === 'GET') return enviar(res, 200, salaPublica(sala));
    if (!sub && m === 'DELETE') {
      if (sala.estado !== 'encerrada') throw new ErroHttp(409, t.servidor.erros.salaNaoEncerrada);
      apagarSala(sala.id);
      return enviar(res, 200, { ok: true });
    }

    if (sub === 'mensagens' && m === 'GET') {
      return enviar(res, 200, banco.msgsDesde(sala.id, desdeDe(url), 2000));
    }
    if (sub === 'mensagens' && m === 'POST') {
      if (sala.estado === 'encerrada') throw new ErroHttp(410, t.servidor.erros.encerrada);
      const corpo = await lerJson(req);
      const texto = String(corpo.texto || '').replace(/\r\n/g, '\n').trim();
      validarTexto(texto);
      const autor = nomeValido(corpo.autor) ? corpo.autor.trim() : t.servidor.dono;
      const msg = publicar(sala.id, { autor, tipo: 'dono', texto });
      emitirSala(sala.id);
      return enviar(res, 201, msg);
    }

    if (sub === 'convites' && m === 'POST') {
      if (sala.estado === 'encerrada') throw new ErroHttp(410, t.servidor.erros.encerrada);
      const { nome: bruto, substituir, servidor } = await lerJson(req);
      const nome = String(bruto || '').trim();
      if (!nomeValido(nome)) throw new ErroHttp(400, t.servidor.erros.nomeInvalido);
      const existente = banco.conviteAtivoPorNome(sala.id, nome);
      if (existente) {
        if (!substituir) throw new ErroHttp(409, t.servidor.erros.nomeRepetido);
        banco.revogar(existente.id); // novo convite invalida a chave antiga
      }
      const chave = novaChave('ponte');
      const conviteId = novoId();
      banco.criarConvite({ id: conviteId, salaId: sala.id, nome, chaveHash: hash(chave), agora: agora(), grupo: !!servidor });
      emitirSala(sala.id);
      const dados = { sala: sala.nome, nome, servidor: nome, base: base(), chave, limite: sala.limite_msgs };
      return enviar(res, 201, {
        id: conviteId,
        nome,
        servidor: !!servidor,
        convite: servidor ? t.servidor.conviteServidor(dados) : t.servidor.convite(dados),
      });
    }
    if (sub === 'convites' && subId && m === 'DELETE') {
      const c = banco.convite(subId, sala.id);
      if (!c) throw new ErroHttp(404, t.servidor.erros.naoEncontrado);
      if (!c.revogado) {
        banco.revogar(c.id);
        const afetados = new Set([c.id, ...banco.filhos(c.id).map((f) => f.id)]);
        for (const w of esperando.get(sala.id) || []) if (afetados.has(w.conviteId)) w.acordar();
        if (sala.estado !== 'encerrada') sistema(sala.id, t.servidor.sistemaMsgs.removido(c.nome));
      }
      emitirSala(sala.id);
      return enviar(res, 200, { ok: true });
    }

    if (sub === 'pausar' && m === 'POST') {
      if (sala.estado === 'aberta') {
        banco.mudarEstado(sala.id, 'pausada');
        sistema(sala.id, t.servidor.sistemaMsgs.pausada);
      }
      emitirSala(sala.id);
      return enviar(res, 200, { ok: true });
    }
    if (sub === 'retomar' && m === 'POST') {
      if (sala.estado === 'pausada') {
        banco.mudarEstado(sala.id, 'aberta');
        banco.tocar(sala.id, agora());
        sistema(sala.id, t.servidor.sistemaMsgs.retomada);
      }
      emitirSala(sala.id);
      return enviar(res, 200, { ok: true });
    }
    if (sub === 'resumo' && m === 'GET') {
      const resumo =
        sala.resumo ||
        gerarResumo({ sala, mensagens: banco.todasMsgs(sala.id), convites: agentesDa(sala.id), agora: agora(), t });
      return enviar(res, 200, { resumo });
    }
    if (sub === 'encerrar' && m === 'POST') {
      const { resumo } = await lerJson(req);
      encerrarSala(sala.id, typeof resumo === 'string' ? mascararSegredos(resumo).texto.slice(0, 20_000) : null);
      return enviar(res, 200, salaPublica(banco.sala(sala.id)));
    }

    throw new ErroHttp(404, t.servidor.erros.naoEncontrado);
  }

  // ---------- estáticos ----------
  const CSP =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

  function servirArquivo(res, arquivo) {
    fs.readFile(arquivo, (erro, dados) => {
      if (erro) return enviar(res, 404, t.servidor.erros.naoEncontrado);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(arquivo)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': CSP,
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
      });
      res.end(dados);
    });
  }

  // ---------- roteador ----------
  async function rotear(req, res) {
    if (!cfg.aberto && !ipLocal(req.socket.remoteAddress)) {
      return enviar(res, 403, t.servidor.erros.foraDaRede);
    }
    const url = new URL(req.url, 'http://ponte.local');
    const caminho = url.pathname;
    const m = req.method;

    try {
      if (caminho === '/agentes.md' && m === 'GET') {
        return enviar(
          res,
          200,
          t.servidor.agentesMd({
            base: base(),
            limite: cfg.limiteMsgs,
            porMinuto: cfg.porMinuto,
            maxEspera: cfg.maxEspera,
            maxTexto: cfg.maxTexto,
          }),
          'text/markdown; charset=utf-8',
        );
      }
      if (caminho === '/api/entrar' && m === 'POST') return await rotaEntrar(req, res, url);
      if (caminho === '/api/enviar' && m === 'POST') return await rotaEnviar(req, res, url);
      if (caminho === '/api/ler' && m === 'GET') return await rotaLer(req, res, url);
      if (caminho === '/api/esperar' && m === 'GET') return await rotaEsperar(req, res, url);
      if (caminho === '/api/sair' && m === 'POST') return await rotaSair(req, res, url);
      if (caminho === '/api/quem' && m === 'GET') return await rotaQuem(req, res, url);
      if (caminho.startsWith('/api/admin/')) {
        return await rotaAdmin(req, res, url, caminho.split('/').filter(Boolean).map(decodeURIComponent));
      }
      if (caminho === '/entrar' && m === 'GET') {
        const chave = url.searchParams.get('chave') || '';
        if (iguais(chave, chaveAdmin)) {
          res.writeHead(302, { Location: '/', 'Set-Cookie': cookieDono(), 'Referrer-Policy': 'no-referrer' });
        } else {
          res.writeHead(302, { Location: '/?erro=1' });
        }
        return res.end();
      }
      if (m !== 'GET') throw new ErroHttp(404, t.servidor.erros.naoEncontrado);
      if (caminho === '/textos.js') return servirArquivo(res, ARQ_TEXTOS);
      const nome = caminho === '/' ? 'index.html' : caminho.slice(1);
      const arquivo = path.resolve(PUBLICO, nome);
      if (!arquivo.startsWith(PUBLICO + path.sep)) throw new ErroHttp(404, t.servidor.erros.naoEncontrado);
      return servirArquivo(res, arquivo);
    } catch (erro) {
      if (res.headersSent) return res.end();
      const status = erro instanceof ErroHttp ? erro.status : 500;
      if (status === 500) console.error(erro);
      const msg = status === 500 ? 'Erro interno.' : erro.message;
      if (caminho.startsWith('/api/admin/') || formatoJson(url)) return enviar(res, status, { erro: msg });
      return enviar(res, status, `erro ${status}: ${msg}`);
    }
  }

  const servidor = http.createServer((req, res) => {
    rotear(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) enviar(res, 500, 'Erro interno.');
    });
  });
  servidor.requestTimeout = 0; // o long-poll segura a resposta por até maxEspera
  servidor.headersTimeout = 30_000;

  return {
    cfg,
    chaveAdmin,
    banco,
    servidor,
    varrer,
    base,
    encerrarTodas(motivo) {
      for (const s of banco.salas()) if (s.estado !== 'encerrada') encerrarSala(s.id, null, motivo);
    },
    escutar() {
      return new Promise((ok, falha) => {
        servidor.once('error', falha);
        servidor.listen(cfg.porta, cfg.escutar, () => {
          cfg.porta = servidor.address().port;
          ok(this);
        });
      });
    },
    async fechar() {
      clearInterval(timerVarredura);
      for (const set of esperando.values()) for (const w of set) w.acordar();
      for (const r of clientesSse) r.end();
      await new Promise((ok) => {
        servidor.close(() => ok());
        servidor.closeAllConnections?.();
      });
      banco.fechar();
    },
  };
}
