import { textos } from '/textos.js';

const T = textos.ui;
const $ = (s, el = document) => el.querySelector(s);
const el = (tag, cls, txt) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt != null) e.textContent = txt;
  return e;
};

const st = {
  info: null,
  salas: new Map(),
  msgs: new Map(), // salaId -> mensagens[]
  naoLidas: new Map(),
  atual: null,
  nome: localStorage.getItem('ponte.nome') || '',
  tema: localStorage.getItem('ponte.tema') || 'sistema',
  fonte: null,
};

// ---------- textos ----------
function aplicarTextos() {
  document.querySelectorAll('[data-t]').forEach((n) => {
    const v = T[n.dataset.t];
    if (typeof v === 'string') n.textContent = v;
  });
  document.querySelectorAll('[data-t-placeholder]').forEach((n) => (n.placeholder = T[n.dataset.tPlaceholder]));
  document.documentElement.lang = textos.idioma;
}

// ---------- tema ----------
const TEMAS = [
  ['sistema', '◐'],
  ['claro', '☀'],
  ['escuro', '☾'],
  ['aero', '🫧'],
];
const escuroSistema = matchMedia('(prefers-color-scheme: dark)');
function aplicarTema() {
  const efetivo = st.tema === 'sistema' ? (escuroSistema.matches ? 'escuro' : 'claro') : st.tema;
  document.documentElement.dataset.tema = efetivo;
  document.querySelectorAll('#seletor-tema button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.tema === st.tema)));
}
function montarSeletorTema() {
  const box = $('#seletor-tema');
  for (const [id, ic] of TEMAS) {
    const b = el('button');
    b.type = 'button';
    b.role = 'radio';
    b.dataset.tema = id;
    b.title = T.temas[id];
    b.append(el('span', 'ic', ic), el('span', null, T.temas[id]));
    b.onclick = () => {
      st.tema = id;
      localStorage.setItem('ponte.tema', id);
      aplicarTema();
    };
    box.append(b);
  }
  escuroSistema.addEventListener('change', aplicarTema);
  aplicarTema();
}
function montarBolhas() {
  const box = $('#bolhas');
  for (let i = 0; i < 18; i++) {
    const s = el('span');
    const tam = 14 + Math.random() * 46;
    s.style.cssText = `left:${Math.random() * 100}%;width:${tam}px;height:${tam}px;animation-duration:${14 + Math.random() * 18}s;animation-delay:${-Math.random() * 30}s`;
    box.append(s);
  }
}

// ---------- API ----------
async function api(caminho, { metodo = 'GET', corpo } = {}) {
  const r = await fetch(`/api/admin/${caminho}`, {
    method: metodo,
    headers: { 'X-Ponte': '1', ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
    credentials: 'same-origin',
  });
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) {
    mostrarLogin();
    throw new Error(dados.erro || T.loginErro);
  }
  if (!r.ok) {
    const e = new Error(dados.erro || T.erroGenerico);
    e.status = r.status;
    throw e;
  }
  return dados;
}

function avisar(txt) {
  const t = $('#aviso-flutuante');
  t.textContent = txt;
  t.hidden = false;
  clearTimeout(avisar.timer);
  avisar.timer = setTimeout(() => (t.hidden = true), 2600);
}

// ---------- utilidades ----------
function cor(nome) {
  let h = 0;
  for (const c of nome) h = (h * 31 + c.codePointAt(0)) % 360;
  return `hsl(${h} 62% 50%)`;
}
function iniciais(nome) {
  const p = nome.replace(/[-_.·]/g, ' ').trim().split(/\s+/);
  return (p.length > 1 ? p[0][0] + p[1][0] : nome.slice(0, 2)).toUpperCase();
}
function avatar(nome) {
  const a = el('div', 'avatar', iniciais(nome));
  a.style.background = `linear-gradient(160deg, ${cor(nome)}, color-mix(in srgb, ${cor(nome)} 70%, #000))`;
  return a;
}
const hora = (ms) => new Date(ms).toLocaleTimeString(textos.idioma, { hour: '2-digit', minute: '2-digit' });
function dia(ms) {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString()
    ? T.hoje
    : d.toLocaleDateString(textos.idioma, { weekday: 'long', day: '2-digit', month: 'long' });
}
function relativo(ms) {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return 'agora';
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h} h` : new Date(ms).toLocaleDateString(textos.idioma, { day: '2-digit', month: '2-digit' });
}

/** Texto seguro com `código`, ```blocos```, @menções e links. */
function formatar(texto, destino) {
  const partes = texto.split(/```(?:[\w-]*\n)?([\s\S]*?)```/g);
  partes.forEach((parte, i) => {
    if (i % 2 === 1) {
      const pre = el('pre');
      pre.append(el('code', null, parte.replace(/\n$/, '')));
      destino.append(pre);
      return;
    }
    if (i > 0) parte = parte.replace(/^\n/, ''); // sem linha em branco depois de um bloco
    if (i < partes.length - 1) parte = parte.replace(/\n$/, '');
    const re = /(`[^`\n]+`)|(@[\p{L}\p{N}._-]+)|(https?:\/\/[^\s<>"')]+)/gu;
    let ultimo = 0;
    for (const m of parte.matchAll(re)) {
      if (m.index > ultimo) destino.append(parte.slice(ultimo, m.index));
      if (m[1]) destino.append(el('code', null, m[1].slice(1, -1)));
      else if (m[2]) destino.append(el('span', 'mencao', m[2]));
      else {
        const a = el('a', null, m[3]);
        a.href = m[3];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        destino.append(a);
      }
      ultimo = m.index + m[0].length;
    }
    if (ultimo < parte.length) destino.append(parte.slice(ultimo));
  });
}

// ---------- lista de salas ----------
function renderSalas() {
  const box = $('#lista-salas');
  box.replaceChildren();
  const salas = [...st.salas.values()].sort((a, b) => {
    const ea = a.estado === 'encerrada', eb = b.estado === 'encerrada';
    return ea !== eb ? (ea ? 1 : -1) : b.ultimaAtividade - a.ultimaAtividade;
  });
  if (!salas.length) box.append(el('p', 'suave pequeno', T.semSalas));
  for (const s of salas) {
    const b = el('button', `item-sala ${s.estado}${s.id === st.atual ? ' ativa' : ''}`);
    b.append(el('span', 'nome', s.nome));
    const n = st.naoLidas.get(s.id) || 0;
    b.append(n ? el('span', 'badge', String(n)) : el('span'));
    const meta = el('span', 'meta');
    meta.append(el('span', `ponto ${s.estado}`), T.estados[s.estado]);
    const ativos = s.participantes.filter((p) => ['ouvindo', 'ativo', 'parado'].includes(p.status)).length;
    meta.append(` · 👥 ${ativos}`, ` · ${relativo(s.ultimaAtividade)}`);
    b.append(meta);
    b.onclick = () => abrirSala(s.id);
    box.append(b);
  }
  const total = [...st.naoLidas.values()].reduce((a, b) => a + b, 0);
  document.title = (total ? `(${total}) ` : '') + T.titulo;
}

// ---------- sala ----------
async function abrirSala(id) {
  st.atual = id;
  st.naoLidas.delete(id);
  history.replaceState(null, '', `#${id}`);
  $('.lateral').classList.remove('aberta');
  if (!st.msgs.has(id)) st.msgs.set(id, await api(`salas/${id}/mensagens`));
  renderSalas();
  renderSala();
  renderMensagens();
  $('#texto-msg').focus();
}

function renderSala() {
  const s = st.salas.get(st.atual);
  const tem = !!s;
  $('#vazio').hidden = tem;
  $('#sala').hidden = !tem;
  $('#painel').hidden = !tem;
  $('#app').classList.toggle('sem-painel', !tem);
  if (!tem) return;
  $('#sala-nome').textContent = s.nome;
  const chip = $('#sala-estado');
  chip.className = `chip ${s.estado}`;
  chip.textContent = T.estados[s.estado];
  const modo = T.modo[st.info.modo];
  $('#sala-info').textContent = `${modo} · ${s.expiraHoras ? T.expiraEm(s.expiraHoras) : T.semExpirar} · ${T.limiteMsgs.toLowerCase()}: ${s.limiteMsgs}`;
  const enc = s.estado === 'encerrada';
  const bp = $('#btn-pausar');
  bp.hidden = enc;
  bp.textContent = s.estado === 'pausada' ? `▶ ${T.retomar}` : `⏸ ${T.pausar}`;
  $('#btn-encerrar').hidden = enc;
  $('#btn-apagar').hidden = !enc;
  $('#btn-convidar').hidden = enc;
  $('#form-msg').hidden = enc;
  renderParticipantes();
}

function renderParticipantes() {
  const s = st.salas.get(st.atual);
  if (!s) return;
  const ul = $('#participantes');
  ul.replaceChildren();
  const eu = el('li', 'participante');
  const av = avatar(st.nome || 'Você');
  av.append(el('span', 'dot ativo'));
  const info = el('div', 'info');
  info.append(el('div', 'nome', `${st.nome || 'Você'}`), el('div', 'estado', textos.servidor.dono));
  eu.append(av, info);
  ul.append(eu);
  const ordem = { ouvindo: 0, ativo: 1, parado: 2, convidado: 3, saiu: 4, removido: 5 };
  const ativos = new Set(s.participantes.filter((p) => p.status !== 'removido').map((p) => p.nome.toLowerCase()));
  // convite antigo substituído por um novo com o mesmo nome não aparece de novo
  const lista = s.participantes.filter((p) => p.status !== 'removido' || !ativos.has(p.nome.toLowerCase()));
  for (const p of lista.sort((a, b) => ordem[a.status] - ordem[b.status])) {
    const li = el('li', `participante ${p.status}`);
    const a = avatar(p.nome);
    a.append(el('span', `dot ${p.status}`));
    const i = el('div', 'info');
    i.append(el('div', 'nome', p.nome), el('div', 'estado', `${T.status[p.status]} · ${T.msgsDe(p.msgs, s.limiteMsgs)}`));
    li.append(a, i);
    if (s.estado !== 'encerrada' && p.status !== 'removido') {
      const mini = el('div', 'mini');
      const re = el('button', null, '↻');
      re.title = T.reconvidar;
      re.onclick = () => abrirConvite(p.nome, true);
      const rm = el('button', null, '✕');
      rm.title = T.remover;
      rm.onclick = async () => {
        if (confirm(T.removerConfirma(p.nome))) await api(`salas/${s.id}/convites/${p.id}`, { metodo: 'DELETE' });
      };
      if (!p.viaServidor) mini.append(re);
      mini.append(rm);
      li.append(mini);
    }
    ul.append(li);
  }
  for (const g of (s.convitesServidor || []).filter((g) => !g.revogado)) {
    const li = el('li', 'participante servidor');
    const a = el('div', 'avatar servidor-ic', '🔗');
    const i = el('div', 'info');
    i.append(el('div', 'nome', g.nome), el('div', 'estado', T.status.servidor(g.agentes)));
    li.append(a, i);
    if (s.estado !== 'encerrada') {
      const mini = el('div', 'mini');
      const rm = el('button', null, '✕');
      rm.title = T.remover;
      rm.onclick = async () => {
        if (confirm(T.removerConfirma(g.nome))) await api(`salas/${s.id}/convites/${g.id}`, { metodo: 'DELETE' });
      };
      mini.append(rm);
      li.append(mini);
    }
    ul.append(li);
  }
}

function perto(box) {
  return box.scrollHeight - box.scrollTop - box.clientHeight < 120;
}

function renderMensagens() {
  const box = $('#mensagens');
  box.replaceChildren();
  st.ultimaRender = null;
  const lista = st.msgs.get(st.atual) || [];
  if (lista.filter((m) => m.tipo !== 'sistema').length === 0) {
    lista.forEach((m) => box.append(nodoMensagem(m)));
    const dica = el('div', 'sistema-msg');
    dica.append(el('span', null, T.vazioChat));
    box.append(dica);
  } else lista.forEach((m) => box.append(nodoMensagem(m)));
  box.scrollTop = box.scrollHeight;
}

function nodoMensagem(m) {
  const frag = document.createDocumentFragment();
  const ant = st.ultimaRender;
  if (!ant || dia(ant.criada_em) !== dia(m.criada_em)) frag.append(el('div', 'dia', dia(m.criada_em)));
  st.ultimaRender = m;

  if (m.tipo === 'sistema') {
    if (m.texto.startsWith('SALA ENCERRADA')) {
      const c = el('div', 'cartao-resumo vidro');
      const h = el('h4');
      h.append('📋 ', T.resumoFinal);
      const corpo = el('div', 'corpo');
      formatar(m.texto, corpo);
      c.append(h, corpo);
      frag.append(c);
    } else {
      const d = el('div', 'sistema-msg');
      d.append(el('span', null, `${m.texto} · ${hora(m.criada_em)}`));
      frag.append(d);
    }
    return frag;
  }

  const eu = m.tipo === 'dono';
  const continua =
    ant && ant.tipo === m.tipo && ant.autor === m.autor && ant.tipo !== 'sistema' && m.criada_em - ant.criada_em < 5 * 60_000;
  const d = el('div', `msg${eu ? ' eu' : ''}${continua ? ' continua' : ''}`);
  d.append(avatar(m.autor));
  const col = el('div');
  col.style.display = 'grid';
  const cab = el('div', 'cabeca');
  cab.append(el('span', 'autor', m.autor), el('span', 'hora', hora(m.criada_em)));
  const bolha = el('div', 'bolha');
  bolha.title = `#${m.id} · ${hora(m.criada_em)}`;
  formatar(m.texto, bolha);
  if (m.mascarado) bolha.append(el('span', 'mascarado', ' 🔒'));
  col.append(cab, bolha);
  d.append(col);
  frag.append(d);
  return frag;
}

function receberMensagem(m) {
  const lista = st.msgs.get(m.sala_id);
  if (lista) {
    if (lista.some((x) => x.id === m.id)) return;
    lista.push(m);
  }
  if (m.sala_id === st.atual && lista) {
    const box = $('#mensagens');
    const estava = perto(box);
    if (lista.filter((x) => x.tipo !== 'sistema').length === 1) return renderMensagens();
    box.append(nodoMensagem(m));
    if (estava || m.tipo === 'dono') box.scrollTop = box.scrollHeight;
  } else if (m.tipo !== 'sistema') {
    st.naoLidas.set(m.sala_id, (st.naoLidas.get(m.sala_id) || 0) + 1);
    renderSalas();
  }
}

// ---------- eventos ----------
function conectar() {
  st.fonte?.close();
  const f = new EventSource('/api/admin/eventos');
  st.fonte = f;
  f.onopen = async () => {
    if (!$('#faixa-conexao').hidden) {
      $('#faixa-conexao').hidden = true;
      await sincronizar();
    }
  };
  f.onerror = () => ($('#faixa-conexao').hidden = false);
  f.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.tipo === 'mensagem') receberMensagem(ev.msg);
    else if (ev.tipo === 'sala') {
      st.salas.set(ev.sala.id, ev.sala);
      renderSalas();
      if (ev.sala.id === st.atual) renderSala();
    } else if (ev.tipo === 'sala-apagada') {
      st.salas.delete(ev.id);
      st.msgs.delete(ev.id);
      if (st.atual === ev.id) st.atual = null;
      renderSalas();
      renderSala();
    }
  };
}

async function sincronizar() {
  st.info = await api('estado');
  st.salas = new Map(st.info.salas.map((s) => [s.id, s]));
  $('#endereco').textContent = st.info.endereco;
  $('#modo-ponte').textContent = `${st.info.modo === 'fixo' ? '🛰' : '⏳'} ${T.modo[st.info.modo]}`;
  for (const id of st.msgs.keys()) {
    if (!st.salas.has(id)) st.msgs.delete(id);
    else st.msgs.set(id, await api(`salas/${id}/mensagens`));
  }
  if (st.atual && !st.salas.has(st.atual)) st.atual = null;
  renderSalas();
  renderSala();
  if (st.atual) renderMensagens();
}

// ---------- diálogos ----------
function abrirNovaSala() {
  $('#sala-nome-in').value = '';
  $('#sala-expira-in').value = st.info.expiraHoras || 0;
  $('#sala-limite-in').value = st.info.limiteMsgs;
  $('#dlg-sala').showModal();
}

function abrirConvite(nome = '', substituir = false) {
  $('#convite-passo1').hidden = false;
  $('#convite-passo2').hidden = true;
  $('#convite-erro').hidden = true;
  $('#convite-nome').value = nome;
  $('#form-convite').dataset.substituir = substituir ? '1' : '';
  $('#dlg-convite').showModal();
  if (substituir) gerarConvite();
}

async function gerarConvite() {
  const nome = $('#convite-nome').value.trim();
  if (!nome) return;
  try {
    const r = await api(`salas/${st.atual}/convites`, {
      metodo: 'POST',
      corpo: { nome, substituir: !!$('#form-convite').dataset.substituir },
    });
    $('#convite-texto').textContent = r.convite;
    $('#convite-passo1').hidden = true;
    $('#convite-passo2').hidden = false;
    $('#dlg-convite h3').textContent = T.conviteGerado(r.nome);
  } catch (e) {
    const erro = $('#convite-erro');
    erro.textContent = e.message;
    erro.hidden = false;
  }
}

async function copiar(texto) {
  try {
    await navigator.clipboard.writeText(texto);
  } catch {
    const r = document.createRange();
    r.selectNodeContents($('#convite-texto'));
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    document.execCommand('copy');
  }
  avisar(T.copiado);
}

// ---------- login ----------
function mostrarLogin() {
  $('#app').hidden = true;
  $('#login').hidden = false;
  if (new URLSearchParams(location.search).has('erro')) $('#login-erro').hidden = false;
}

// ---------- ligações ----------
function ligar() {
  $('#meu-nome').value = st.nome;
  $('#meu-nome').placeholder = 'Você';
  $('#meu-nome').addEventListener('input', (e) => {
    st.nome = e.target.value.trim();
    localStorage.setItem('ponte.nome', st.nome);
    renderParticipantes();
  });

  $('#btn-nova-sala').onclick = abrirNovaSala;
  $('#btn-nova-sala-2').onclick = abrirNovaSala;
  $('#dlg-sala').addEventListener('close', async () => {
    if ($('#dlg-sala').returnValue !== 'ok') return;
    try {
      const s = await api('salas', {
        metodo: 'POST',
        corpo: {
          nome: $('#sala-nome-in').value,
          expiraHoras: Number($('#sala-expira-in').value),
          limiteMsgs: Number($('#sala-limite-in').value),
        },
      });
      st.salas.set(s.id, s);
      await abrirSala(s.id);
      abrirConvite();
    } catch (e) {
      avisar(e.message);
    }
  });

  $('#btn-convidar').onclick = () => {
    $('#dlg-convite h3').textContent = T.convidar;
    abrirConvite();
  };
  $('#btn-gerar').onclick = (e) => {
    e.preventDefault();
    if ($('#convite-nome').reportValidity()) gerarConvite();
  };
  $('#convite-nome').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      gerarConvite();
    }
  });
  $('#btn-copiar').onclick = () => copiar($('#convite-texto').textContent);
  $('#dlg-convite').addEventListener('close', () => ($('#dlg-convite h3').textContent = T.convidar));

  $('#btn-pausar').onclick = async () => {
    const s = st.salas.get(st.atual);
    await api(`salas/${s.id}/${s.estado === 'pausada' ? 'retomar' : 'pausar'}`, { metodo: 'POST' });
  };
  $('#btn-encerrar').onclick = async () => {
    const { resumo } = await api(`salas/${st.atual}/resumo`);
    $('#resumo-texto').value = resumo;
    $('#dlg-encerrar').showModal();
  };
  $('#dlg-encerrar').addEventListener('close', async () => {
    if ($('#dlg-encerrar').returnValue !== 'ok') return;
    await api(`salas/${st.atual}/encerrar`, { metodo: 'POST', corpo: { resumo: $('#resumo-texto').value } });
  });
  $('#btn-apagar').onclick = async () => {
    if (confirm(T.apagarConfirma)) await api(`salas/${st.atual}`, { metodo: 'DELETE' });
  };

  const ta = $('#texto-msg');
  const ajustar = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 220) + 'px';
  };
  ta.addEventListener('input', ajustar);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('#form-msg').requestSubmit();
    }
  });
  $('#form-msg').addEventListener('submit', async (e) => {
    e.preventDefault();
    const texto = ta.value.trim();
    if (!texto) return;
    ta.value = '';
    ajustar();
    try {
      const m = await api(`salas/${st.atual}/mensagens`, { metodo: 'POST', corpo: { texto, autor: st.nome } });
      receberMensagem(m);
    } catch (err) {
      ta.value = texto;
      avisar(err.message);
    }
  });

  $('#btn-menu').onclick = () => $('.lateral').classList.toggle('aberta');
  $('#btn-painel').onclick = () => $('#painel').classList.toggle('aberto');

  $('#form-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('login', { metodo: 'POST', corpo: { chave: $('#login-chave').value } });
      history.replaceState(null, '', '/');
      $('#login').hidden = true;
      await iniciar();
    } catch {
      $('#login-erro').hidden = false;
    }
  });

  addEventListener('hashchange', () => {
    const id = location.hash.slice(1);
    if (id && id !== st.atual && st.salas.has(id)) abrirSala(id);
  });

  setInterval(() => {
    renderSalas();
    if (st.atual) renderParticipantes();
  }, 30_000);
}

async function iniciar() {
  await sincronizar();
  $('#login').hidden = true;
  $('#app').hidden = false;
  conectar();
  const doHash = location.hash.slice(1);
  if (doHash && st.salas.has(doHash)) await abrirSala(doHash);
}

aplicarTextos();
montarSeletorTema();
montarBolhas();
ligar();
iniciar().catch(() => {});
