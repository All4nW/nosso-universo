const db = require("../database/database");

// migração: adiciona as colunas novas se o banco for antigo
db.all(`PRAGMA table_info(hub_cards)`, (err, colunas) => {
    if (err || !colunas || !colunas.length) return;
    const tem = (nome) => colunas.some((c) => c.name === nome);
    if (!tem("imagens")) db.run(`ALTER TABLE hub_cards ADD COLUMN imagens TEXT DEFAULT ''`);
    if (!tem("intervalo")) db.run(`ALTER TABLE hub_cards ADD COLUMN intervalo REAL DEFAULT 5.5`);
});

// devolve o card com "imagens" (lista) e "intervalo" prontos
function normalizar(row) {
    if (!row) return row;
    let imagens = [];
    try { imagens = JSON.parse(row.imagens || "[]"); } catch (e) { imagens = []; }
    if (!Array.isArray(imagens) || !imagens.length) {
        imagens = [row.imagem1, row.imagem2, row.imagem3].filter(Boolean);   // cards antigos
    }
    return { ...row, imagens, intervalo: Number(row.intervalo) > 0 ? Number(row.intervalo) : 5.5 };
}

function getCards(admin = false) {
    return new Promise((resolve, reject) => {
        let sql = `SELECT * FROM hub_cards`;
        if (!admin) sql += ` WHERE ativo = 1`;
        sql += ` ORDER BY ordem ASC`;
             db.all(sql, (err, rows) => err ? reject(err) : resolve(rows.map(normalizar)));
    });
}

function getCard(id) {
    return new Promise((resolve, reject) => {
        db.get(`SELECT * FROM hub_cards WHERE id = ?`, [id],
                 (err, row) => err ? reject(err) : resolve(normalizar(row)));
    });
}

function createCard(data) {
    return new Promise((resolve, reject) => {
        db.run(
            `INSERT INTO hub_cards (id, titulo, descricao, link, imagem1, imagem2, imagem3, imagens, intervalo, ordem, ativo)
             VALUES (?, ?, ?, ?, ?, '', '', ?, ?, ?, ?)`,
            [data.id, data.titulo, data.descricao || "", data.link,
             (data.imagens && data.imagens[0]) || "", JSON.stringify(data.imagens || []),
             data.intervalo || 5.5, data.ordem || 999999, data.ativo ? 1 : 0],
            (err) => err ? reject(err) : resolve({ id: data.id })
        );
    });
}

function updateCard(id, data) {
    return new Promise((resolve, reject) => {
        db.run(
            `UPDATE hub_cards SET titulo = ?, descricao = ?, link = ?,
             imagem1 = ?, imagem2 = '', imagem3 = '', imagens = ?, intervalo = ?, ativo = ? WHERE id = ?`,
            [data.titulo, data.descricao, data.link,
             (data.imagens && data.imagens[0]) || "", JSON.stringify(data.imagens || []),
             data.intervalo || 5.5, data.ativo ? 1 : 0, id],
            (err) => err ? reject(err) : resolve()
        );
    });
}

function deleteCard(id) {
    return new Promise((resolve, reject) => {
        db.run(`DELETE FROM hub_cards WHERE id = ?`, [id],
            (err) => err ? reject(err) : resolve());
    });
}

function reorderCards(ids) {
    return new Promise((resolve, reject) => {
        db.serialize(() => {
            const stmt = db.prepare(`UPDATE hub_cards SET ordem = ? WHERE id = ?`);
            ids.forEach((id, i) => stmt.run(i + 1, id));
            stmt.finalize((err) => err ? reject(err) : resolve());
        });
    });
}

module.exports = { getCards, getCard, createCard, updateCard, deleteCard, reorderCards };