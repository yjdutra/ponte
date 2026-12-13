import { DatabaseSync } from 'node:sqlite';

/**
 * Armazenamento da Ponte em SQLite (node:sqlite, sem dependências).
 * Modo temporário: ':memory:'. Modo fixo: arquivo em disco.
 * Chaves de convite são guardadas só como hash.
 */
export function abrirBanco(arquivo = ':memory:') {
  const db = new DatabaseSync(arquivo);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS salas (
      id TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'aberta',
      criada_em INTEGER NOT NULL,
      ultima_atividade INTEGER NOT NULL,
      expira_horas REAL NOT NULL DEFAULT 0,
      limite_msgs INTEGER NOT NULL,
      resumo TEXT,
      encerrada_em INTEGER
    );
    CREATE TABLE IF NOT EXISTS convites (
      id TEXT PRIMARY KEY,
      sala_id TEXT NOT NULL REFERENCES salas(id) ON DELETE CASCADE,
      nome TEXT NOT NULL,
      chave_hash TEXT NOT NULL UNIQUE,
      criado_em INTEGER NOT NULL,
      entrou_em INTEGER,
      saiu_em INTEGER,
      ultimo_contato INTEGER,
      revogado INTEGER NOT NULL DEFAULT 0,
      msgs INTEGER NOT NULL DEFAULT 0,
      grupo INTEGER NOT NULL DEFAULT 0,
      grupo_id TEXT
    );
    CREATE TABLE IF NOT EXISTS mensagens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sala_id TEXT NOT NULL REFERENCES salas(id) ON DELETE CASCADE,
      convite_id TEXT,
      autor TEXT NOT NULL,
      tipo TEXT NOT NULL,
      texto TEXT NOT NULL,
      mascarado INTEGER NOT NULL DEFAULT 0,
      criada_em INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_msg_sala ON mensagens(sala_id, id);
    CREATE INDEX IF NOT EXISTS idx_conv_sala ON convites(sala_id);
  `);
  if (arquivo !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  // bancos criados antes do convite de servidor
  for (const col of ['grupo INTEGER NOT NULL DEFAULT 0', 'grupo_id TEXT']) {
    try {
      db.exec(`ALTER TABLE convites ADD COLUMN ${col}`);
    } catch {
      /* já existe */
    }
  }

  const q = (sql) => db.prepare(sql);
  const st = {
    criarSala: q(`INSERT INTO salas (id, nome, estado, criada_em, ultima_atividade, expira_horas, limite_msgs)
                  VALUES (?, ?, 'aberta', ?, ?, ?, ?)`),
    sala: q('SELECT * FROM salas WHERE id = ?'),
    salas: q('SELECT * FROM salas ORDER BY ultima_atividade DESC'),
    estado: q('UPDATE salas SET estado = ? WHERE id = ?'),
    atividade: q('UPDATE salas SET ultima_atividade = ? WHERE id = ?'),
    encerrar: q(`UPDATE salas SET estado = 'encerrada', resumo = ?, encerrada_em = ? WHERE id = ?`),
    apagarSala: q('DELETE FROM salas WHERE id = ?'),
    criarConvite: q(`INSERT INTO convites (id, sala_id, nome, chave_hash, criado_em, grupo, grupo_id) VALUES (?, ?, ?, ?, ?, ?, ?)`),
    filhoPorNome: q('SELECT * FROM convites WHERE grupo_id = ? AND lower(nome) = lower(?) ORDER BY criado_em DESC'),
    filhos: q('SELECT * FROM convites WHERE grupo_id = ?'),
    convitePorHash: q('SELECT * FROM convites WHERE chave_hash = ?'),
    convite: q('SELECT * FROM convites WHERE id = ? AND sala_id = ?'),
    convites: q('SELECT * FROM convites WHERE sala_id = ? ORDER BY criado_em'),
    conviteAtivoPorNome: q('SELECT * FROM convites WHERE sala_id = ? AND lower(nome) = lower(?) AND revogado = 0'),
    revogar: q('UPDATE convites SET revogado = 1 WHERE id = ?'),
    entrou: q('UPDATE convites SET entrou_em = coalesce(entrou_em, ?), saiu_em = NULL, ultimo_contato = ? WHERE id = ?'),
    saiu: q('UPDATE convites SET saiu_em = ?, ultimo_contato = ? WHERE id = ?'),
    contato: q('UPDATE convites SET ultimo_contato = ? WHERE id = ?'),
    contarMsg: q('UPDATE convites SET msgs = msgs + 1 WHERE id = ?'),
    criarMsg: q(`INSERT INTO mensagens (sala_id, convite_id, autor, tipo, texto, mascarado, criada_em)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`),
    msg: q('SELECT * FROM mensagens WHERE id = ?'),
    msgsDesde: q('SELECT * FROM mensagens WHERE sala_id = ? AND id > ? ORDER BY id LIMIT ?'),
    ultimasMsgs: q('SELECT * FROM (SELECT * FROM mensagens WHERE sala_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id'),
    todasMsgs: q('SELECT * FROM mensagens WHERE sala_id = ? ORDER BY id'),
    ultimoId: q('SELECT coalesce(max(id), 0) AS id FROM mensagens WHERE sala_id = ?'),
    parados: q(`SELECT * FROM salas WHERE estado != 'encerrada' AND expira_horas > 0
                AND ultima_atividade < ? - expira_horas * 3600000`),
    encerradasAntes: q(`SELECT id FROM salas WHERE estado = 'encerrada' AND encerrada_em < ?`),
    apagarMsgsAntes: q('DELETE FROM mensagens WHERE criada_em < ?'),
  };

  return {
    db,
    criarSala: (s) => st.criarSala.run(s.id, s.nome, s.agora, s.agora, s.expiraHoras, s.limiteMsgs),
    sala: (id) => st.sala.get(id),
    salas: () => st.salas.all(),
    mudarEstado: (id, estado) => st.estado.run(estado, id),
    tocar: (id, agora) => st.atividade.run(agora, id),
    encerrar: (id, resumo, agora) => st.encerrar.run(resumo, agora, id),
    apagarSala: (id) => st.apagarSala.run(id),
    criarConvite: (c) =>
      st.criarConvite.run(c.id, c.salaId, c.nome, c.chaveHash, c.agora, c.grupo ? 1 : 0, c.grupoId ?? null),
    filhoPorNome: (grupoId, nome) => st.filhoPorNome.get(grupoId, nome),
    filhos: (grupoId) => st.filhos.all(grupoId),
    convitePorHash: (h) => st.convitePorHash.get(h),
    convite: (id, salaId) => st.convite.get(id, salaId),
    convites: (salaId) => st.convites.all(salaId),
    conviteAtivoPorNome: (salaId, nome) => st.conviteAtivoPorNome.get(salaId, nome),
    revogar: (id) => st.revogar.run(id),
    entrou: (id, agora) => st.entrou.run(agora, agora, id),
    saiu: (id, agora) => st.saiu.run(agora, agora, id),
    contato: (id, agora) => st.contato.run(agora, id),
    contarMsg: (id) => st.contarMsg.run(id),
    criarMsg: (m) => {
      const r = st.criarMsg.run(m.salaId, m.conviteId ?? null, m.autor, m.tipo, m.texto, m.mascarado ? 1 : 0, m.agora);
      return st.msg.get(Number(r.lastInsertRowid));
    },
    msgsDesde: (salaId, desde, limite = 500) => st.msgsDesde.all(salaId, desde, limite),
    ultimasMsgs: (salaId, n) => st.ultimasMsgs.all(salaId, n),
    todasMsgs: (salaId) => st.todasMsgs.all(salaId),
    ultimoId: (salaId) => st.ultimoId.get(salaId).id,
    salasParadas: (agora) => st.parados.all(agora),
    encerradasAntes: (t) => st.encerradasAntes.all(t).map((r) => r.id),
    apagarMsgsAntes: (t) => st.apagarMsgsAntes.run(t),
    fechar: () => db.close(),
  };
}
