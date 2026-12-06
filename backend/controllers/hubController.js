const Hub = require("../models/hubModel");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// transforma "ordem" (caminhos já salvos + "novo:N") na lista final de fotos
function montarImagens(req) {
    const arquivos = Array.isArray(req.files) ? req.files : [];
    let ordem = [];
    try { ordem = JSON.parse(req.body.ordem || "[]"); } catch (e) { ordem = []; }
    if (!Array.isArray(ordem)) ordem = [];

    return ordem.map((item) => {
        if (typeof item !== "string") return null;
        if (item.startsWith("novo:")) {
            const arq = arquivos[Number(item.slice(5))];
            return arq ? `/uploads/hub/${arq.filename}` : null;
        }
        return item;
    }).filter(Boolean);
}

function lerIntervalo(req) {
    const n = Number(req.body.intervalo);
    return n > 0 ? Math.min(60, Math.max(2, n)) : 5.5;
}

// apaga do disco as fotos que saíram do card
function apagarArquivos(lista) {
    (lista || []).forEach((caminho) => {
        if (typeof caminho !== "string" || !caminho.startsWith("/uploads/hub/")) return;
        fs.unlink(path.join(__dirname, "../uploads/hub", path.basename(caminho)), () => {});
    });
}

exports.getCards = async (req, res) => {
    try {
        const admin = req.query.admin === "true";
        res.json(await Hub.getCards(admin));
    } catch (err) {
        console.error("Erro GET hub cards:", err);
        res.status(500).json({ error: "Erro ao buscar cards." });
    }
};

exports.createCard = async (req, res) => {
    try {
        if (!req.body.titulo || !req.body.link) {
            return res.status(400).json({ error: "Título e link são obrigatórios." });
        }

        const id = crypto.randomUUID();

        await Hub.createCard({
            id,
            titulo: req.body.titulo,
            descricao: req.body.descricao || "",
            link: req.body.link,
            imagens: montarImagens(req),
            intervalo: lerIntervalo(req),
            ordem: 999999,
            ativo: req.body.ativo !== "false"
        });

        res.json({ success: true, id });
    } catch (err) {
        console.error("Erro CREATE hub card:", err);
        res.status(500).json({ error: err.message || "Erro ao criar card." });
    }
};

exports.updateCard = async (req, res) => {
    try {
        const atual = await Hub.getCard(req.params.id);
        if (!atual) return res.status(404).json({ error: "Card não encontrado." });

        const novas = montarImagens(req);
        const imagens = novas.length ? novas : atual.imagens;   // nunca zera as fotos sem querer

        await Hub.updateCard(req.params.id, {
            titulo: req.body.titulo,
            descricao: req.body.descricao || "",
            link: req.body.link,
            imagens,
            intervalo: lerIntervalo(req),
            ativo: req.body.ativo !== "false"
        });

        apagarArquivos((atual.imagens || []).filter((c) => !imagens.includes(c)));

        res.json({ success: true });
    } catch (err) {
        console.error("Erro UPDATE hub card:", err);
        res.status(500).json({ error: err.message || "Erro ao atualizar card." });
    }
};

exports.deleteCard = async (req, res) => {
    try {
        const atual = await Hub.getCard(req.params.id);
        await Hub.deleteCard(req.params.id);
        if (atual) apagarArquivos(atual.imagens);
        res.json({ success: true });
    } catch (err) {
        console.error("Erro DELETE hub card:", err);
        res.status(500).json({ error: "Erro ao excluir card." });
    }
};

exports.exportarHub = async (req, res) => {
    try {
        const cards = await Hub.getCards(false);

        const pastaDestino = path.join(__dirname, "../../assets/images/hub");
        if (!fs.existsSync(pastaDestino)) fs.mkdirSync(pastaDestino, { recursive: true });

        function copiarECaminhoLocal(caminhoOriginal) {
            if (!caminhoOriginal) return "";
            if (!caminhoOriginal.startsWith("/uploads/hub/")) return caminhoOriginal;

            const nomeArquivo = path.basename(caminhoOriginal);
            const origem = path.join(__dirname, "../uploads/hub", nomeArquivo);
            const destino = path.join(pastaDestino, nomeArquivo);

            if (fs.existsSync(origem)) fs.copyFileSync(origem, destino);

            return `assets/images/hub/${nomeArquivo}`;
        }

        const dadosExportados = cards.map((card) => {
            const imagens = (card.imagens || []).map(copiarECaminhoLocal).filter(Boolean);
            return {
                id: card.id,
                titulo: card.titulo,
                descricao: card.descricao || "",
                link: card.link,
                imagem1: imagens[0] || "",
                imagens,
                intervalo: card.intervalo
            };
        });

        const caminhoDestino = path.join(__dirname, "../../assets/data/hub.json");
        fs.writeFileSync(caminhoDestino, JSON.stringify(dadosExportados, null, 2), "utf-8");

        res.json({ success: true, quantidade: dadosExportados.length });
    } catch (err) {
        console.error("Erro ao exportar Hub:", err);
        res.status(500).json({ error: "Erro ao exportar hub." });
    }
};

exports.reorderCards = async (req, res) => {
    try {
        await Hub.reorderCards(req.body.ids);
        res.json({ success: true });
    } catch (err) {
        console.error("Erro REORDER hub cards:", err);
        res.status(500).json({ error: "Erro ao reordenar cards." });
    }
};

