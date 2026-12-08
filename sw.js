const CACHE = 'nosso-universo-v1';

// só guardamos o "esqueleto" do site: páginas, estilo, código, dados e fontes
const GUARDAR = /\.(?:html|css|js|json|woff2?)$/i;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys()
            .then((chaves) => Promise.all(chaves.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (e) => {
    const req = e.request;

    if (req.method !== 'GET' || req.headers.has('range')) return;   // vídeos continuam normais
    if (req.cache === 'no-store') return;                           // checagem de atualização da Salinha

    const url = new URL(req.url);

    if (url.origin !== location.origin) return;                     // fontes, three.js, peerjs: o navegador cuida
    if (/\/(?:Admin|backend)\//i.test(url.pathname)) return;        // admin e backend nunca entram

    const navegacao = req.mode === 'navigate';

    if (!navegacao && !GUARDAR.test(url.pathname)) return;          // imagens, áudio, vídeo: o navegador cuida

    const chave = new Request(url.origin + url.pathname);           // sem o ?v=

    const pedido = navegacao ? req : new Request(req, { cache: 'no-cache' });

    e.respondWith(
        fetch(pedido)
            .then((res) => {
                if (res.ok) {
                    const copia = res.clone();
                    caches.open(CACHE).then((c) => c.put(chave, copia));
                }
                return res;
            })
            .catch(() =>
                caches.match(chave).then((guardado) => guardado || (navegacao ? caches.match('./') : undefined))
            )
    );
});