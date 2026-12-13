// Resumo final da sala, gerado sem IA: participantes, decisões, pendências e últimas mensagens.

const semAcento = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function formatarHora(ms) {
  return new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function duracao(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function linhasMarcadas(mensagens, marcas) {
  const alvos = marcas.map(semAcento);
  const achadas = [];
  for (const m of mensagens) {
    if (m.tipo === 'sistema') continue;
    for (const linha of m.texto.split('\n')) {
      const limpa = linha.trim().replace(/^[-*>\s]+/, '');
      const cab = semAcento(limpa);
      const marca = alvos.find((a) => cab.startsWith(a + ':') || cab.startsWith('#' + a));
      if (marca) {
        const resto = limpa.slice(limpa.indexOf(':') + 1).trim() || limpa;
        achadas.push(`- ${resto} (${m.autor})`);
      }
    }
  }
  return achadas;
}

export function gerarResumo({ sala, mensagens, convites, agora, t }) {
  const r = t.servidor.resumo;
  const humanas = mensagens.filter((m) => m.tipo !== 'sistema');
  const contagem = new Map();
  for (const m of humanas) contagem.set(m.autor, (contagem.get(m.autor) || 0) + 1);
  for (const c of convites) if (!contagem.has(c.nome)) contagem.set(c.nome, 0);

  const partes = [];
  partes.push(r.titulo(sala.nome));
  partes.push(r.periodo(formatarHora(sala.criada_em), formatarHora(agora), duracao(agora - sala.criada_em)));
  partes.push('');
  partes.push(`${r.participantes}:`);
  for (const [nome, n] of contagem) partes.push(`- ${nome}: ${r.msgs(n)}`);

  const dec = linhasMarcadas(humanas, r.marcasDecisao);
  const pen = linhasMarcadas(humanas, r.marcasPendencia);
  partes.push('', `${r.decisoes}:`, ...(dec.length ? dec : [r.nenhuma]));
  partes.push('', `${r.pendencias}:`, ...(pen.length ? pen : [r.nenhuma]));

  const ultimas = humanas.slice(-5);
  if (ultimas.length) {
    partes.push('', `${r.ultimas}:`);
    for (const m of ultimas) {
      const txt = m.texto.replace(/\s+/g, ' ').trim();
      partes.push(`- ${m.autor}: ${txt.length > 220 ? txt.slice(0, 217) + '...' : txt}`);
    }
  }
  if (!dec.length && !pen.length) partes.push('', r.dica);
  return partes.join('\n');
}
