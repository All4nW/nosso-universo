/* ===== CÓDIGO FIXO DA SALINHA ===== troque por algo só de vocês (só letras minúsculas e números)
   Pra testar uma sala "limpa" (sem conflito com abas antigas), abra o link com ?sala=teste1 nos dois aparelhos. */
const SALA = 'nu-salinha-' + ((new URLSearchParams(location.search).get('sala') || 'k7q2x9').toLowerCase().replace(/[^a-z0-9]/g, '') || 'k7q2x9');

const $ = id => document.getElementById(id);
const store = {
  get(k, d){ try{ const v = localStorage.getItem('nu:' + k); return v ? JSON.parse(v) : d; }catch(e){ return d; } },
  set(k, v){ try{ localStorage.setItem('nu:' + k, JSON.stringify(v)); }catch(e){} }
};
const AVATARS = ['🐻','🐰','🐱','🦊','🐼','🐸','🐥','🌙','⭐','🍓'];

/* Quem está na sala:
   a = Allan (PC)       → o "Allan de verdade": transmite, fala com ela e serve de central
   b = Jhennyfer
   c = Allan (Celular)  → satélite do PC: assiste a transmissão e conversa, tudo passando pelo PC
                          (pra ela continua sendo um Allan só) */
let role = new URLSearchParams(location.search).get('eu');
if (role === 'a' || role === 'b' || role === 'c') store.set('role', role); else role = store.get('role', null);

let cfg, myId, otherId, satId;
let peer = null, conn = null, call = null, localStream = null;
let connLostAt = 0;
let everSeen = false, meLost = false, leaving = false, lastSeen = 0, dialAt = 0, tt, lastErr = '';
/* satélite (celular do Allan): no PC guarda a conexão com o celular; no celular guarda a presença dela */
let sat = null, satCall = null, satStream = null, satSeen = 0, satOrigin = false, relayT = 0, otherOn = false, otherEver = false;
const SAT_KBPS = 4000;   /* qualidade do vídeo que o PC manda pro celular (720p, 4 Mbps) */
const canShare = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
const SAT_OFF = new URLSearchParams(location.search).get('sat') === '0';   /* teste: ?sat=0 no PC desliga o vídeo pro celular */


/* ---------- sons de conexão (sintetizados, sem arquivo nenhum) ---------- */
let actx = null, sfxLast = {};
function audioOk(){
  try{
    if (!actx){ const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null; actx = new AC(); }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }catch(e){ return null; }
}
/* o navegador só libera som depois do primeiro toque/clique na página */
['pointerdown', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, audioOk, {passive:true}));

const SFX = {
  conecta:    [[660, 0, .13], [880, .11, .18]],
  reconecta:  [[587, 0, .09], [740, .08, .09], [988, .16, .16]],
  desconecta: [[740, 0, .13], [494, .11, .2]]
};
function sfx(nome){
  const agora = Date.now();
  if (agora - (sfxLast[nome] || 0) < 3000) return;      /* evita repetir se a conexão ficar oscilando */
  sfxLast[nome] = agora;
  const ctx = audioOk(); if (!ctx || ctx.state !== 'running') return;
  const t0 = ctx.currentTime + .02;
  (SFX[nome] || []).forEach(([freq, atraso, dur]) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0, t0 + atraso);
    g.gain.linearRampToValueAtTime(.07, t0 + atraso + .02);                  /* .07 = volume */
    g.gain.exponentialRampToValueAtTime(.0001, t0 + atraso + dur + .12);
    o.connect(g); g.connect(ctx.destination);
    o.start(t0 + atraso); o.stop(t0 + atraso + dur + .15);
  });
}

/* ---------- interface ---------- */
function toast(t){ const d = $('toast'); d.textContent = t; d.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => d.classList.remove('show'), 3200); }
function setSeat(w, s){ $('seat' + w).dataset.s = s; $('st' + w).textContent = {on:'aqui', off:'fora', re:'reconectando…'}[s]; }
function pop(w){ const e = $('seat' + w); e.classList.remove('pop'); void e.offsetWidth; e.classList.add('pop'); }
function setAv(el, img, emoji){
  if (img){ el.style.backgroundImage = 'url("' + img + '")'; el.textContent = ''; }
  else { el.style.backgroundImage = ''; el.textContent = emoji; }
}
function paintNames(){
  $('nmMe').textContent = cfg.myName + (role === 'c' ? ' 📱' : ''); setAv($('avMe'), cfg.myImg, cfg.myAv);
  $('nmMe').style.color = cfg.myColor || '';
  $('nmO').textContent = cfg.otherName; setAv($('avO'), cfg.otherImg, cfg.otherAv);
  $('nmO').style.color = cfg.otherColor || '';
}
function renderWait(){
  const live = $('screen').classList.contains('live');
  let h = '';
  if (localStream) h = '<h2>Você está transmitindo ✨</h2><p>Preview escondido. Quem está na sala vê a sua tela.</p>';
  else if (!live){
    h = '<span class="led"></span><h2>desligado</h2>';
    if (canShare && role !== 'c') h += '<button class="pill" id="bShare">Transmitir minha tela</button>';
  }
  $('wait').innerHTML = h;
  if ($('bStop')) $('bStop').onclick = stopShare;
  if ($('bShare')) $('bShare').onclick = share;
  updPrev();
}
let prevOn = true;
function updPrev(){
  const sc = $('screen'), pv = $('pv'), on = !!localStream;
  sc.classList.toggle('sharing', on);
  sc.classList.toggle('prev', on && prevOn);
  if (on){ if (pv.srcObject !== localStream) pv.srcObject = localStream; pv.play().catch(() => {}); }
  else pv.srcObject = null;
}

/* ---------- chat ---------- */
let msgs = [];
function addMsg(from, text, save = true, ts = Date.now(), img = null, stk = null){
  const me = from === 'me', w = document.createElement('div'); w.className = 'row' + (me ? ' me' : '');
  w.innerHTML = '<i></i><div class="' + (me ? 'm me' : 'm') + '"></div>';
  setAv(w.querySelector('i'), me ? cfg.myImg : cfg.otherImg, me ? cfg.myAv : cfg.otherAv);
  const m = w.querySelector('.m');
  if (!me){ const n = document.createElement('b'); n.className = 'nm'; n.textContent = cfg.otherName + ((img || stk) ? '' : ':'); if (cfg.otherColor) n.style.color = cfg.otherColor; m.appendChild(n); }
  if (stk){
    const im = document.createElement('img'); im.className = 'stk'; im.src = STK_DIR + stk; im.alt = 'figurinha';
    im.onerror = () => im.replaceWith(document.createTextNode('🎟 figurinha'));
    m.appendChild(im); m.classList.add('pic');
  }
  else if (img){ const im = document.createElement('img'); im.src = img; im.onclick = () => { $('lbi').src = img; $('lb').classList.add('on'); }; m.appendChild(im); m.classList.add('pic'); }
  else m.appendChild(document.createTextNode(text));
  $('msgs').appendChild(w); $('msgs').scrollTop = 1e9;
  if (save){ msgs.push({from, text: stk ? '' : (img ? '📷 foto' : text), stk: stk || undefined, ts}); store.set('chat' + role, msgs.slice(-60)); }
  if (!me && !$('pad').classList.contains('open')){ $('dot').classList.add('on'); peek(stk ? '🎟 mandou uma figurinha' : (img ? '📷 mandou uma foto' : text)); }
}
function addSys(t){
  const d = document.createElement('div'); d.className = 'sys'; d.textContent = t;
  $('msgs').appendChild(d); $('msgs').scrollTop = 1e9;
}
/* pode mandar mensagem? (no celular, também precisa de ela estar na sala: o PC é quem entrega) */
function canSend(){
  if (!conn || !conn.open){ toast('Sem conexão agora, tenta de novo já já'); return false; }
  if (role === 'c' && !otherOn){ toast('Ela não está na sala agora'); return false; }
  return true;
}
function sendMsg(){
  const x = $('txt').value.trim(); if (!x) return;
  if (!canSend()) return;
  conn.send({t:'chat', x}); addMsg('me', x); $('txt').value = ''; closeTrays();
}

/* ---------- qualidade ---------- */
function boost(sdp, kbps){
  const k = kbps || cfg.mbps * 1000;
  sdp = sdp.replace(/(m=video[^\r\n]*\r\nc=[^\r\n]*\r\n)(b=[^\r\n]*\r\n)?/, '$1b=AS:' + k + '\r\n');
  [...sdp.matchAll(/a=rtpmap:(\d+) (?:VP8|VP9|H264|AV1)\/90000/g)].forEach(m => {
    const id = m[1], add = 'x-google-min-bitrate=1500;x-google-start-bitrate=' + Math.round(k * .6) + ';x-google-max-bitrate=' + k;
    const ex = new RegExp('(a=fmtp:' + id + ' [^\\r\\n]*)');
    sdp = ex.test(sdp) ? sdp.replace(ex, '$1;' + add) : sdp.replace(new RegExp('(a=rtpmap:' + id + ' [^\\r\\n]*\\r\\n)'), '$1a=fmtp:' + id + ' ' + add + '\r\n');
  });
  return sdp;
}
/* diagnóstico: mostra no console (F12) o motivo real de uma eventual
   baixa qualidade — "bandwidth" (rede), "cpu" (processamento) ou "none" (tudo ok) */
async function diagQualidade(c){
  const pc = c && c.peerConnection; if (!pc) return;
  for (const s of pc.getSenders()){
    if (!s.track || s.track.kind !== 'video') continue;
    const stats = await s.getStats();
    stats.forEach(r => {
      if (r.type === 'outbound-rtp' && r.kind === 'video'){
        console.log('[qualidade]', {
          resolucaoEnviada: r.frameWidth + 'x' + r.frameHeight,
          fpsEnviado: r.framesPerSecond,
                    motivoLimitacao: r.qualityLimitationReason,
          encoder: r.encoderImplementation,
          bitrateKbps: Math.round((r.bytesSent * 8) / 1000)
        });
      }
    });
  }
}
async function tune(c){
  const pc = c && c.peerConnection; if (!pc) return;
  for (const s of pc.getSenders()){
    if (!s.track || s.track.kind !== 'video') continue;
    try{
      s.track.contentHint = cfg.quality;
      const p = s.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = cfg.mbps * 1e6;
      p.encodings[0].maxFramerate = cfg.fps;
      p.encodings[0].scaleResolutionDownBy = 1;
      p.degradationPreference = cfg.quality === 'detail' ? 'maintain-resolution' : 'balanced';
      await s.setParameters(p);
    }catch(e){}
  }
}
/* o vídeo que vai pro celular fica em no máximo 720p / 30 fps / 4 Mbps (alivia o PC e a internet) */
async function tuneSat(c){
  const pc = c && c.peerConnection; if (!pc) return;
  for (const s of pc.getSenders()){
    if (!s.track || s.track.kind !== 'video') continue;
    try{
      const alt = (s.track.getSettings && s.track.getSettings().height) || 1080;
      const p = s.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = SAT_KBPS * 1000;
      p.encodings[0].maxFramerate = 30;
      p.encodings[0].scaleResolutionDownBy = Math.max(1, alt / 720);
      await s.setParameters(p);
    }catch(e){}
  }
}

/* DIAGNÓSTICO (pode apagar depois): estado da conexão e tipo de caminho (host = rede local, srflx = internet) */
function dbgPC(nome, c){
  const pc = c && c.peerConnection; if (!pc || pc._dbg) return; pc._dbg = 1;
  const t0 = Date.now();
  const log = ev => console.log('[conexao]', nome, ev, '| conn:', pc.connectionState, '| ice:', pc.iceConnectionState, '| +' + Math.round((Date.now() - t0) / 1000) + 's');
  pc.addEventListener('connectionstatechange', () => log('connectionState'));
  pc.addEventListener('iceconnectionstatechange', () => log('iceConnectionState'));
  setTimeout(async () => {
    try{
      const st = await pc.getStats(); let par = null;
      st.forEach(r => { if (r.type === 'transport' && r.selectedCandidatePairId) par = st.get(r.selectedCandidatePairId); });
      if (par){
        const l = st.get(par.localCandidateId), r = st.get(par.remoteCandidateId);
        console.log('[caminho]', nome, '| local:', l && l.candidateType, '| remoto:', r && r.candidateType, '| rtt(ms):', Math.round((par.currentRoundTripTime || 0) * 1000));
      }
    }catch(e){}
  }, 4000);
}

/* ---------- transmissão ---------- */
async function share(){
  try{
    const s = await navigator.mediaDevices.getDisplayMedia({
      video:{frameRate:{ideal:cfg.fps, max:cfg.fps}, width:{ideal:1920}, height:{ideal:1080}},
      audio:{echoCancellation:false, noiseSuppression:false, autoGainControl:false}
    });
    const vt = s.getVideoTracks()[0]; vt.contentHint = cfg.quality; vt.onended = stopShare;
    localStream = s; renderWait(); startCall();
    closeSatCall();
    const stShare = localStream;     /* o celular também recebe, mas 3s depois, pra chamada dela firmar primeiro */
    setTimeout(() => { if (localStream === stShare) callSat(stShare); }, 3000);
  }catch(e){ toast('Transmissão cancelada'); }
}
function stopShare(){
  if (localStream){ localStream.getTracks().forEach(t => t.stop()); localStream = null; }
  if (call){ const c = call; call = null; try{ c.close(); }catch(e){} }
  closeSatCall();
  renderWait();
}
function startCall(){
  if (!localStream || !conn || !conn.open || !peer || !peer.open) return;
   console.log('[call] (re)iniciando chamada pra ela às', new Date().toLocaleTimeString());
  const c = peer.call(otherId, localStream, {sdpTransform: boost});
  setCall(c);
  [400, 2500, 7000].forEach(ms => setTimeout(() => { if (call === c) tune(c); }, ms));
    const iv = setInterval(() => { if (call !== c){ clearInterval(iv); return; } diagQualidade(c); }, 5000);
  const pc = c.peerConnection;
  if (pc) pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'failed' && call === c) setTimeout(startCall, 1500);
  });
}
function setCall(c){
  if (call && call !== c){ const o = call; call = null; try{ o.close(); }catch(e){} }
  call = c;
    dbgPC('chamada-principal', c);
  c.on('stream', showRemote);
  c.on('close', () => { if (call === c){ call = null; hideRemote(); } });
  c.on('error', () => {});
}
const vid = $('vid');
function showRemote(st){
  vid.srcObject = st; vid.muted = false;
  vid.play().catch(() => { vid.muted = true; vid.play().catch(() => {}); updSnd(); });
  $('screen').classList.add('live'); renderWait(); updSnd();
  /* no PC: o que ela transmite também vai pro celular do Allan (espera um pouquinho pra áudio e vídeo chegarem juntos) */
  if (role === 'a'){ clearTimeout(relayT); relayT = setTimeout(() => { if (vid.srcObject === st) callSat(st); }, 700); }
}
function hideRemote(){
  vid.srcObject = null; $('screen').classList.remove('live'); renderWait(); updSnd();
  if (role === 'a' && !localStream){ clearTimeout(relayT); closeSatCall(); }
}
function updVolBtn(){
  $('bVol').classList.toggle('off', vid.muted || vid.volume === 0);
  const r = $('volRange'); if (r) r.value = Math.round((vid.muted ? 0 : vid.volume) * 100);
}
function updSnd(){ $('snd').hidden = !($('screen').classList.contains('live') && vid.muted); updVolBtn(); }
vid.onvolumechange = updSnd;
$('snd').onclick = () => { vid.muted = false; if (vid.volume === 0) vid.volume = 1; vid.play().catch(() => {}); updSnd(); };

/* desktop (tem mouse): clicar no ícone alterna mudo
   celular (sem hover): clicar no ícone só abre/fecha o controle */
$('bVol').onclick = () => {
  if (matchMedia('(hover:hover)').matches){
    vid.muted = !vid.muted;
    if (!vid.muted && vid.volume === 0) vid.volume = 1;
    if (!vid.muted) vid.play().catch(() => {});
    updSnd();
  } else {
    $('volWrap').classList.toggle('expanded');
  }
};

$('volRange').addEventListener('input', () => {
  const v = Number($('volRange').value) / 100;
  vid.volume = v;
  vid.muted = v === 0;
  if (v > 0) vid.play().catch(() => {});
  updVolBtn();
});

/* no celular, toca fora do controle pra fechar ele */
document.addEventListener('click', e => {
  const w = $('volWrap');
  if (!w || !w.classList.contains('expanded')) return;
  if (!w.contains(e.target)) w.classList.remove('expanded');
});
$('screen').ondblclick = () => {
  const f = $('screen');
  if (document.fullscreenElement) document.exitFullscreen();
  else if (f.requestFullscreen) f.requestFullscreen();
  else if (vid.webkitEnterFullscreen) vid.webkitEnterFullscreen();
};

/* ---------- conexão ---------- */
function refreshMe(){
  const ok = !!(peer && peer.open && !peer.disconnected && navigator.onLine);
  setSeat('Me', ok ? 'on' : 're');
  if (!ok && lastErr === 'unavailable-id') $('stMe').textContent = 'lugar ocupado';
  if (!ok && !meLost){ meLost = true; if (refreshMe.was) sfx('desconecta'); toast('Reconectando...'); if (refreshMe.was) addSys('Você ficou sem conexão'); }
  if (ok && meLost){ meLost = false; if (refreshMe.was) sfx('reconecta'); toast('Conectado novamente'); if (refreshMe.was) addSys('Você reconectou'); }
  if (ok) refreshMe.was = true;
}
function setConn(c){
  if (conn && conn !== c){ const o = conn; conn = null; try{ o.close(); }catch(e){} }
  conn = c;
  const opened = () => {
    if (conn !== c) return;
    lastSeen = Date.now();
    const again = everSeen; everSeen = true;
    if (role === 'c'){
      /* celular: a conexão é com o PC; a presença dela chega do PC (mensagem "pres") */
      toast(again ? 'Conectado novamente ao PC' : 'Conectado ao PC 📱');
      addSys(again ? 'Reconectado ao PC' : 'Conectado ao PC 📱');
      return;
    }
      setSeat('O', 'on'); pop('O'); sendProfile(); sfx(again ? 'reconecta' : 'conecta');
    toast(again ? 'Conectado novamente' : cfg.otherName + ' entrou na Salinha 💗');
        addSys(again ? cfg.otherName + ' reconectou' : cfg.otherName + ' entrou na Salinha 💗');
      if (localStream){
      const pc = call && call.peerConnection;
      const saudavel = pc && pc.connectionState === 'connected' && (Date.now() - connLostAt < 8000);
      if (!saudavel) startCall();     /* só refaz a chamada se ela caiu de verdade */
    }
    if (role === 'a') satSend({t:'pres', on:1});
  };
  c.on('open', opened);
  c.on('data', d => {
    lastSeen = Date.now(); if (!d) return;
    if (role === 'a') mirrorToSat(d);                       /* PC repassa o que ela manda pro celular */
    const who = (role === 'c' && d.me) ? 'me' : 'o';        /* no celular: o que o PC mandou como Allan aparece como "eu" */
    if (d.t === 'chat' && d.x) addMsg(who, String(d.x).slice(0, 500));
    else if (d.t === 'img' && typeof d.x === 'string' && d.x.length < 900000 && /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(d.x)) addMsg(who, '', true, Date.now(), d.x);
        else if (d.t === 'stk' && typeof d.x === 'string' && /^[A-Za-z0-9_-]{1,40}\.(jpg|jpeg|png|webp|gif)$/i.test(d.x)) addMsg(who, '', true, Date.now(), null, d.x);
        else if (d.t === 'prof'){
      cfg.otherName = String(d.n || cfg.otherName).slice(0, 20);
      cfg.otherImg = (typeof d.i === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(d.i) && d.i.length < 250000) ? d.i : null;
            cfg.otherColor = okCor(d.c);
            store.set('cfg' + role, cfg); paintNames();
    }
    else if (role === 'c' && d.t === 'self'){          /* o celular adota o nome e o avatar do Allan do PC */
      cfg.myName = String(d.n || cfg.myName).slice(0, 20);
      cfg.myImg = (typeof d.i === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(d.i) && d.i.length < 80000) ? d.i : null;
            cfg.myColor = okCor(d.c);
              store.set('cfg' + role, cfg); paintNames();
    }
    else if (role === 'c' && d.t === 'pres') otherPres(!!d.on);
    else if (role === 'c' && d.t === 'err') toast(String(d.x || '').slice(0, 80));
  });
  c.on('close', () => dropConn(c));
  c.on('error', () => dropConn(c));
  if (c.open) opened();
}
function dropConn(c){
  try{ c.close(); }catch(e){}
  if (conn === c){
    console.warn('[drop] conn caiu | silêncio:', Math.round((Date.now() - lastSeen) / 1000) + 's | aba oculta:', document.hidden, '|', new Date().toLocaleTimeString());
    connLostAt = Date.now();
    conn = null;
    if (role === 'a') satSend({t:'pres', on:0});
    if (role === 'c'){
      otherOn = false; setSeat('O', everSeen ? 're' : 'off');
      if (everSeen){ toast('PC desconectado, reconectando...'); addSys('O PC saiu'); }
      return;
    }
    setSeat('O', everSeen ? 're' : 'off');
       if (everSeen){ sfx('desconecta'); toast('Reconectando...'); addSys(cfg.otherName + ' saiu'); }
  }
}

/* ---------- satélite: o celular do Allan (PC = central) ---------- */
function satSend(d){ if (sat && sat.open){ try{ sat.send(d); }catch(e){} } }

/* PC → celular: tudo que ela manda (mensagens, "digitando…", perfil) também vai pro celular */
function mirrorToSat(d){
  if (role !== 'a' || !d) return;
  if (d.t === 'chat' || d.t === 'img' || d.t === 'stk' || d.t === 'typ' || d.t === 'prof') satSend(d);
}

/* celular → PC → ela: o PC recebe o que o celular escreveu e entrega como se fosse o Allan */
const okId = v => (typeof v === 'string' && /^[A-Za-z0-9]{1,24}$/.test(v)) ? v : undefined;
function stkOk(v){ return (typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}\.(jpg|jpeg|png|webp|gif)$/i.test(v)) ? v : ''; }
function okR(r){
  if (!(r && typeof r === 'object' && okId(r.id))) return undefined;
  const o = {id: r.id, n: String(r.n || '').slice(0, 20), s: String(r.s || '').slice(0, 80)};
  const k = stkOk(r.k); if (k) o.k = k;
  return o;
}
function onSatData(d){
  if (!d) return;
  satSeen = Date.now();
  if (d.t === 'typ'){ if (conn && conn.open){ try{ conn.send({t:'typ', on: d.on ? 1 : 0}); }catch(e){} } return; }
  let msg = null, show = null;
  if (d.t === 'chat' && d.x){ const x = String(d.x).slice(0, 500); msg = {t:'chat', x}; show = () => addMsg('me', x); }
  else if (d.t === 'img' && typeof d.x === 'string' && d.x.length < 900000 && /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(d.x)){ msg = {t:'img', x:d.x}; show = () => addMsg('me', '', true, Date.now(), d.x); }
  else if (d.t === 'stk' && typeof d.x === 'string' && /^[A-Za-z0-9_-]{1,40}\.(jpg|jpeg|png|webp|gif)$/i.test(d.x)){ msg = {t:'stk', x:d.x}; show = () => addMsg('me', '', true, Date.now(), null, d.x); }
  if (!msg) return;
  if (!conn || !conn.open){ satSend({t:'err', x:'Ela não está na sala agora'}); return; }
  const id = okId(d.id); if (id) msg.id = id;
  const r = okR(d.r); if (r) msg.r = r;
  satOrigin = true;            /* evita devolver pro celular a mensagem que ele mesmo mandou */
  try{ conn.send(msg); show(); }finally{ satOrigin = false; }
}

function setSat(c){
  if (sat && sat !== c){ const o = sat; sat = null; try{ o.close(); }catch(e){} }
  sat = c;
  const opened = () => {
    if (sat !== c) return;
    satSeen = Date.now();
    $('seatMe').classList.add('sat');
    toast('Allan (Celular) entrou 📱'); addSys('Allan (Celular) entrou 📱');
satSend({t:'self', n:cfg.myName, i:cfg.myImg || null, c:cfg.myColor || ''});
satSend({t:'prof', n:cfg.otherName, i:cfg.otherImg || null, c:cfg.otherColor || ''});
    satSend({t:'pres', on:(conn && conn.open) ? 1 : 0});
    const st = localStream || (($('screen').classList.contains('live') && vid.srcObject) || null);
    if (st) callSat(st);       /* se já tem algo passando, o celular recebe na hora */
  };
  c.on('open', opened);
  c.on('data', onSatData);
  c.on('close', () => dropSat(c));
  c.on('error', () => dropSat(c));
  if (c.open) opened();
}
function dropSat(c){
  try{ c.close(); }catch(e){}
  if (sat === c){
    console.warn('[drop] celular caiu | silêncio:', Math.round((Date.now() - satSeen) / 1000) + 's | aba oculta:', document.hidden, '|', new Date().toLocaleTimeString());
    sat = null; closeSatCall();
    $('seatMe').classList.remove('sat');
    toast('Allan (Celular) saiu'); addSys('Allan (Celular) saiu 📱');
  }
}
function callSat(st){
  if (SAT_OFF) return;
  if (role !== 'a' || !st || !sat || !sat.open || !peer || !peer.open) return;
  if (satCall && satStream === st) return;
  closeSatCall();
  satStream = st;
  const c = peer.call(satId, st, {sdpTransform: s => boost(s, SAT_KBPS)});
  satCall = c;
  c.on('close', () => { if (satCall === c){ satCall = null; satStream = null; } });
  c.on('error', () => {});
    const spc = c.peerConnection;
  if (spc) spc.addEventListener('connectionstatechange', () => {
    if (spc.connectionState === 'failed' && satCall === c){
      closeSatCall();     /* só o vídeo do celular; a chamada dela não é tocada */
      setTimeout(() => { if (sat && sat.open && !satCall && (localStream === st || vid.srcObject === st)) callSat(st); }, 3000);
    }
  });
  [400, 2500, 7000].forEach(ms => setTimeout(() => { if (satCall === c) tuneSat(c); }, ms));
}
function closeSatCall(){
  if (satCall){ const o = satCall; satCall = null; satStream = null; try{ o.close(); }catch(e){} }
}

/* celular: presença dela vem do PC */
function otherPres(on){
  const was = otherOn; otherOn = !!on;
  setSeat('O', on ? 'on' : (otherEver ? 're' : 'off'));
  if (on){
    const again = otherEver; otherEver = true;
    if (!was){ pop('O'); sfx(again ? 'reconecta' : 'conecta'); toast(cfg.otherName + ' entrou na Salinha 💗'); addSys(cfg.otherName + ' entrou na Salinha 💗'); }
  }
  else if (was){ sfx('desconecta'); toast('Reconectando...'); addSys(cfg.otherName + ' saiu'); }
}

function start(){
  if (leaving) return;
  if (peer){ try{ peer.destroy(); }catch(e){} }
  peer = new Peer(myId, {config:{iceServers:[{urls:'stun:stun.l.google.com:19302'},{urls:'stun:stun1.l.google.com:19302'}]}});
  peer.on('open', () => { lastErr = ''; refreshMe(); });
    peer.on('disconnected', () => { console.warn('[peer] perdeu o servidor de sinalização às', new Date().toLocaleTimeString()); refreshMe(); });
  peer.on('close', () => console.warn('[peer] destruído/fechado às', new Date().toLocaleTimeString()));
  peer.on('connection', c => {
    if (role === 'a' && c.peer === satId){ setSat(c); return; }   /* o celular do Allan entrando */
    if (c.peer !== otherId){ c.close(); return; }
    setConn(c);
  });
  peer.on('call', c => { if (c.peer !== otherId) return; c.answer(undefined, {sdpTransform: boost}); setCall(c); });
  /* o supervisor abaixo refaz a conexão; aqui só avisa o motivo (uma vez por tipo de erro) */
  peer.on('error', e => {
    if (e.type !== lastErr){
      lastErr = e.type;
      if (e.type === 'unavailable-id') toast('Esse lugar já está ocupado: tem outra aba ou aparelho aberto como ' + cfg.myName);
      else if (e.type === 'peer-unavailable'){ if (role === 'c') toast('O PC ainda não está na sala. Abra a Salinha no computador.'); }
      else toast('Erro de conexão: ' + e.type);
    }
    refreshMe();
  });
  refreshMe();
}
/* supervisor: a cada 3s confere tudo e refaz o que caiu */
setInterval(() => {
  if (leaving || !role) return;
  if (!peer || peer.destroyed){ start(); return; }
  if (peer.disconnected && navigator.onLine){ try{ peer.reconnect(); }catch(e){} }
  refreshMe();
  if (role === 'a' && sat && sat.open){
    try{ sat.send({t:'p'}); }catch(e){}
    if (Date.now() - satSeen > 30000) dropSat(sat);
  }
  if (conn && conn.open){
    try{ conn.send({t:'p'}); }catch(e){}
    if (Date.now() - lastSeen > 30000) dropConn(conn);
  } else if ((role === 'a' || role === 'c') && peer.open && Date.now() - dialAt > 6000){
    dialAt = Date.now(); setConn(peer.connect(otherId, {reliable:true}));
  }
}, 3000);
window.addEventListener('offline', refreshMe);
window.addEventListener('online', () => { if (peer && peer.disconnected){ try{ peer.reconnect(); }catch(e){} } refreshMe(); });

/* ao voltar da galeria/câmera, não derruba a conexão por causa do tempo em que a página ficou pausada */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden){ lastSeen = Date.now(); satSeen = Date.now(); }
});
/* ao fechar a aba, libera o lugar na hora (senão o servidor segura o lugar por um tempo) */
addEventListener('pagehide', () => { try{ peer && peer.destroy(); }catch(e){} });

/* ---------- botões ---------- */
$('bChat').onclick = () => { $('pad').classList.toggle('open'); $('dot').classList.remove('on'); if ($('pad').classList.contains('open')) $('txt').focus(); };
$('send').onclick = sendMsg;
$('txt').onkeydown = e => { if (e.key === 'Enter') sendMsg(); };
$('bExit').onclick = () => { leaving = true; stopShare(); try{ peer && peer.destroy(); }catch(e){} location.href = 'index.html'; };
$('bSet').onclick = () => {
  $('cMy').value = cfg.myName; $('cMyAv').value = cfg.myAv; $('cO').value = cfg.otherName; $('cOAv').value = cfg.otherAv;
  $('cQ').value = cfg.quality; $('cB').value = cfg.mbps; $('cF').value = cfg.fps; $('dlg').showModal();
};
$('cOk').onclick = () => {
  cfg = {myName:$('cMy').value.trim() || (role === 'a' ? 'Allan' : 'Jhennyfer'), myAv:$('cMyAv').value, otherName:$('cO').value.trim() || 'Ela', otherAv:$('cOAv').value,
         quality:$('cQ').value, mbps:+$('cB').value, fps:+$('cF').value};
  store.set('cfg' + role, cfg); paintNames(); $('dlg').close();
  if (localStream){ const vt = localStream.getVideoTracks()[0]; if (vt){ vt.contentHint = cfg.quality; vt.applyConstraints({frameRate:{ideal:cfg.fps, max:cfg.fps}}).catch(() => {}); } tune(call); }
};
$('bPrev').onclick = () => { prevOn = !prevOn; renderWait(); };
$('bStop2').onclick = stopShare;
$('cWho').onclick = () => { store.set('role', null); location.href = location.pathname; };

/* ---------- tela ampliada, chat sobre o vídeo, teclado ---------- */
let pk, uiT;
function peek(t){
  const p = $('peek'); p.innerHTML = '<i></i><span><b></b><em></em></span>';
  setAv(p.querySelector('i'), cfg.otherImg, cfg.otherAv); p.querySelector('b').textContent = cfg.otherName; p.querySelector('em').textContent = t;
  p.classList.add('show'); clearTimeout(pk); pk = setTimeout(() => p.classList.remove('show'), 5000);
}
function showUi(){
  document.body.classList.add('ui'); clearTimeout(uiT);
  uiT = setTimeout(() => { if (document.activeElement !== $('txt') && !$('dlg').open) document.body.classList.remove('ui'); }, 3500);
}
function setChat(open){
  $('pad').classList.toggle('open', open); $('bChat').classList.toggle('on', open); document.body.classList.toggle('chatopen', open);
  if (open){ $('dot').classList.remove('on'); $('peek').classList.remove('show'); $('msgs').scrollTop = 1e9; showUi(); }
}
$('bChat').onclick = () => {

  /* Se as figurinhas estiverem abertas,
     primeiro fecha só as figurinhas */
  if ($('emo').classList.contains('show')){
    $('emo').classList.remove('show');
    $('bEmo').focus?.();
    return;
  }

  /* Se a galeria/foto estiver aberta,
     fecha somente ela */
  if ($('att').classList.contains('show')){
    $('att').classList.remove('show');
    return;
  }

  /* Caso contrário, abre/fecha o chat normalmente */
  const o = !$('pad').classList.contains('open');

  setChat(o);

  if (o && !matchMedia('(pointer:coarse)').matches){
    $('txt').focus();
  }
};
$('padX').onclick = () => setChat(false);
$('peek').onclick = () => setChat(true);
function toggleFs(){
  const d = document;
  if (d.fullscreenElement){ d.exitFullscreen(); try{ screen.orientation.unlock(); }catch(e){} }
  else if (d.documentElement.requestFullscreen) d.documentElement.requestFullscreen().then(() => { try{ screen.orientation.lock('landscape').catch(() => {}); }catch(e){} }).catch(() => {});
  else if (vid.webkitEnterFullscreen && vid.srcObject) vid.webkitEnterFullscreen();
  else toast('Deite o celular para ampliar');
}
$('bFs').onclick = toggleFs;
$('screen').ondblclick = null;
$('screen').addEventListener('click', e => {
  if (e.target.closest('button')) return;
  if (document.body.classList.contains('imm') && document.body.classList.contains('ui')){ document.body.classList.remove('ui'); clearTimeout(uiT); } else showUi();
});
document.querySelector('.base').addEventListener('pointerdown', showUi);
document.addEventListener('pointermove', () => { if (document.body.classList.contains('imm') && matchMedia('(hover:hover)').matches) showUi(); });
function chkImm(){ document.body.classList.toggle('imm', matchMedia('(orientation:landscape) and (max-height:520px)').matches || !!document.fullscreenElement); }
function vv(){
  const v = window.visualViewport; if (!v) return;
  const kb = Math.max(0, innerHeight - v.height - v.offsetTop), r = document.documentElement.style;
  r.setProperty('--vvh', v.height + 'px');
}
['resize','orientationchange'].forEach(e => addEventListener(e, chkImm));
document.addEventListener('fullscreenchange', chkImm);
if (window.visualViewport){ visualViewport.addEventListener('resize', vv); visualViewport.addEventListener('scroll', vv); }
chkImm(); vv();

/* ---------- emojis e fotos no chat ---------- */
/* ---------- emojis e fotos no chat ---------- */

function closeTrays(){
  $('emo').classList.remove('show');
  $('att').classList.remove('show');
}

/* botão X da aba de figurinhas */
function ensureStickerClose(){
  const emo = $('emo');

  if (emo.querySelector('.emoClose')) return;

  const x = document.createElement('button');

  x.type = 'button';
  x.className = 'emoClose';
  x.innerHTML = '✕';
  x.setAttribute('aria-label', 'Fechar figurinhas');

  x.onclick = e => {
    e.stopPropagation();
    emo.classList.remove('show');
  };

  emo.prepend(x);
}

function abrirBandeja(qual){
  const emo = $('emo'), att = $('att');
  const alvo = qual === 'emo' ? emo : att, outro = qual === 'emo' ? att : emo;
  if (alvo.classList.contains('show')){ alvo.classList.remove('show'); return; }
  const abre = () => {
    outro.classList.remove('show'); alvo.classList.add('show');
    if (qual === 'emo'){ ensureStickerClose(); stkAbrir(); }
    $('msgs').scrollTop = 1e9;
  };
  /* se o teclado está aberto, fecha ele primeiro e abre a bandeja depois que o layout assentar */
  if (document.activeElement === $('txt')){ $('txt').blur(); setTimeout(abre, 200); }
  else abre();
}
/* tocar no botão não tira o foco do campo antes da hora (evita o layout pular) */
['bEmo', 'bAtt'].forEach(id => $(id).addEventListener('mousedown', e => e.preventDefault()));
$('bEmo').onclick = e => { e.stopPropagation(); abrirBandeja('emo'); };
$('bAtt').onclick = e => { e.stopPropagation(); abrirBandeja('att'); };

$('aGal').onclick = () => $('fGal').click();
$('aCam').onclick = () => $('fCam').click();
$('aGal').onclick = () => $('fGal').click();
$('aCam').onclick = () => $('fCam').click();

async function imgToJpeg(f){
  let src, w, h;
  try{
    src = await createImageBitmap(f, {imageOrientation:'from-image'});
    w = src.width; h = src.height;
  }catch(e1){
    src = await new Promise((ok, no) => {
      const u = URL.createObjectURL(f), im = new Image();
      im.onload = () => { URL.revokeObjectURL(u); ok(im); };
      im.onerror = () => { URL.revokeObjectURL(u); no(new Error('formato não suportado')); };
      im.src = u;
    });
    w = src.naturalWidth; h = src.naturalHeight;
  }
  const sc = Math.min(1, 1280 / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.round(w * sc); c.height = Math.round(h * sc);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0, c.width, c.height);
  let q = .8, d = c.toDataURL('image/jpeg', q);
  while (d.length > 350000 && q > .4){ q -= .1; d = c.toDataURL('image/jpeg', q); }
  return d;
}
/* prévia com confirmação antes de enviar a foto */
function confirmImg(d){
  return new Promise(ok => {
    const ov = document.createElement('div'); ov.id = 'imgPrev';
    ov.innerHTML = '<img alt=""><div class="ipb"><button type="button" class="no">Cancelar</button><button type="button" class="go">Enviar ➤</button></div>';
    ov.querySelector('img').src = d;
    const fim = r => { ov.remove(); ok(r); };
    ov.querySelector('.no').onclick = () => fim(false);
    ov.querySelector('.go').onclick = () => fim(true);
    ov.addEventListener('click', e => { if (e.target === ov) fim(false); });
    document.body.appendChild(ov); ov.classList.add('on');
  });
}
async function pickImg(e){
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let d;
  try{ d = await imgToJpeg(f); }
  catch(err){ console.error('[img] ler', err); toast('Não consegui ler a imagem: ' + ((err && (err.message || err.name)) || 'erro')); return; }
  if (!(await confirmImg(d))) return;     /* cancelou: não envia nada */
  for (let i = 0; i < 8 && !(conn && conn.open); i++) await new Promise(r => setTimeout(r, 500));   /* espera a conexão voltar da galeria */
  if (!canSend()) return;
  try{ conn.send({t:'img', x:d}); addMsg('me', '', true, Date.now(), d); closeTrays(); }
  catch(err){ console.error('[img] enviar', err); toast('Não consegui enviar: ' + ((err && (err.message || err.name)) || 'erro')); }
}
$('fGal').onchange = $('fCam').onchange = pickImg;
$('lb').onclick = () => $('lb').classList.remove('on');

/* ---------- perfil e configurações ---------- */
let tmpImg = null, tmpColor = '';
const COR_NOME = ['', '#ff8fc7', '#c9a7f5', '#8ecbff', '#7ee8c0', '#ffd479', '#ffa573', '#ff7a7a', '#ffffff'];
const okCor = c => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)) ? c : '';
function sendProfile(){
  if (role !== 'c' && conn && conn.open){ try{ conn.send({t:'prof', n:cfg.myName, i:cfg.myImg || null, c:cfg.myColor || ''}); }catch(e){} }
  if (role === 'a') satSend({t:'self', n:cfg.myName, i:cfg.myImg || null, c:cfg.myColor || ''});
}
function paintPrev(){ setAv($('cPrev'), tmpImg, cfg.myAv); }
function paintSw(){
  const box = $('cColors'); box.innerHTML = '';
  COR_NOME.forEach(c => {
    const b = document.createElement('button'); b.type = 'button';
    b.className = 'sw' + (c === tmpColor ? ' on' : '') + (c ? '' : ' none');
    if (c) b.style.background = c;
    b.setAttribute('aria-label', c ? 'Cor ' + c : 'Cor padrão');
    b.onclick = () => { tmpColor = c; paintSw(); $('cMy').style.color = c; };
    box.appendChild(b);
  });
}
$('bSet').onclick = () => {
  $('cMy').value = cfg.myName; $('cCount').textContent = cfg.myName.length + '/20'; tmpImg = cfg.myImg || null; paintPrev();
  tmpColor = cfg.myColor || ''; paintSw(); $('cMy').style.color = tmpColor;
  $('cQ').value = cfg.quality; $('cB').value = cfg.mbps; $('cF').value = cfg.fps; $('dlg').showModal();
};
$('cMy').oninput = () => { $('cCount').textContent = $('cMy').value.length + '/20'; };
$('cPick').onclick = () => $('cFile').click();
$('cFile').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try{
    const b = await createImageBitmap(f), n = Math.min(b.width, b.height), c = document.createElement('canvas'); c.width = c.height = 640;
    c.getContext('2d').drawImage(b, (b.width - n) / 2, (b.height - n) / 2, n, n, 0, 0, 640, 640);
    let q = .88; tmpImg = c.toDataURL('image/jpeg', q);
    while (tmpImg.length > 200000 && q > .5){ q -= .08; tmpImg = c.toDataURL('image/jpeg', q); }
    paintPrev();
  }catch(err){ toast('Não consegui ler essa imagem'); }
  e.target.value = '';
};
$('cCancel').onclick = $('cX').onclick = () => $('dlg').close();
$('cOk').onclick = () => {
Object.assign(cfg, {myName:$('cMy').value.trim() || 'Você', myImg:tmpImg, myColor:tmpColor, quality:$('cQ').value, mbps:+$('cB').value, fps:+$('cF').value});
  store.set('cfg' + role, cfg); paintNames(); $('dlg').close(); sendProfile();
  if (localStream){ const vt = localStream.getVideoTracks()[0]; if (vt){ vt.contentHint = cfg.quality; vt.applyConstraints({frameRate:{ideal:cfg.fps, max:cfg.fps}}).catch(() => {}); } tune(call); }
};

/* economia de dados: sem o gif de fundo */
if (navigator.connection && navigator.connection.saveData){ const g = document.querySelector('.bg'); if (g) g.remove(); }


/* ---------- figurinhas ---------- */
const STK_DIR = 'assets/images/salinha/figurinhas/';
/* Cada tipo = prefixo + número + extensão (figurinha1.jpg, figurinhagif1.gif...).
   A página procura de 1 até "max"; o que ainda não existe some sozinho (não quebra nada).
   Passou de 30? É só aumentar o max. Outro formato (png, webp)? Copie uma linha e troque a ext. */
const STK_TIPOS = [
  { prefixo: 'figurinha',    ext: 'jpg', max: 30 },
  { prefixo: 'figurinhagif', ext: 'gif', max: 30 }
];
let STK_LIST = null, stkLP = null, stkLongo = false, stkEsperando = false;

const stkFavs = () => store.get('stkfav' + role, []);
const stkUso = () => store.get('stkuse' + role, {});

/* confere (só os cabeçalhos, sem baixar a imagem) quais arquivos existem na pasta */
async function stkProbe(){
  const nomes = [];
  STK_TIPOS.forEach(t => { for (let n = 1; n <= t.max; n++) nomes.push(t.prefixo + n + '.' + t.ext); });
  const ok = await Promise.all(nomes.map(nome =>
    fetch(STK_DIR + nome, {method:'HEAD', cache:'no-cache'}).then(r => r.ok).catch(() => false)));
  STK_LIST = nomes.filter((_, i) => ok[i]);
}

/* "Mais usadas" = as favoritas (primeiro) + as que você mais manda */
function stkListaTop(){
  const favs = stkFavs().filter(n => STK_LIST.includes(n)), uso = stkUso();
  const resto = Object.keys(uso).filter(n => STK_LIST.includes(n) && !favs.includes(n)).sort((a, b) => uso[b] - uso[a]).slice(0, 12);
  return [...favs, ...resto];
}

function stkGrid(g, lista, vazioTexto){
  g.innerHTML = '';
  if (!lista.length){
    const d = document.createElement('div'); d.className = 'vazio'; d.textContent = vazioTexto; g.appendChild(d);
    return;
  }
  const favs = stkFavs();
  lista.forEach(nome => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'sk' + (favs.includes(nome) ? ' fav' : '');
    const im = document.createElement('img'); im.src = STK_DIR + nome; im.alt = ''; im.loading = 'lazy'; im.decoding = 'async'; im.draggable = false;
    b.appendChild(im); stkBind(b, nome); g.appendChild(b);
  });
}

function stkRender(){
  if (STK_LIST === null){ stkGrid($('sgAll'), [], 'carregando…'); return; }
  stkGrid($('sgTop'), stkListaTop(), 'Nenhuma ainda. Segure numa figurinha pra favoritar.');
  stkGrid($('sgAll'), STK_LIST, 'Nenhuma figurinha encontrada na pasta.');
}

function stkToggleFav(nome, btn){
  const f = stkFavs(), tem = f.includes(nome);
  store.set('stkfav' + role, tem ? f.filter(n => n !== nome) : [nome, ...f]);
  btn.classList.toggle('fav', !tem);
  toast(tem ? 'Tirada das mais usadas' : '⭐ Adicionada às mais usadas');
}

/* toque = envia · segurar (meio segundo) = favoritar / desfavoritar */
function stkBind(btn, nome){
  const cancela = () => clearTimeout(stkLP);
  btn.addEventListener('pointerdown', () => {
    stkLongo = false; clearTimeout(stkLP);
    stkLP = setTimeout(() => { stkLongo = true; stkToggleFav(nome, btn); if (navigator.vibrate) navigator.vibrate(25); }, 520);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => btn.addEventListener(ev, cancela));
  btn.addEventListener('contextmenu', e => e.preventDefault());
  btn.addEventListener('click', () => {
       if (stkLongo){ stkLongo = false; stkRender(); return; }
    sendSticker(nome);
  });
}

function sendSticker(nome){
  if (!canSend()) return;
  conn.send({t:'stk', x:nome});
  addMsg('me', '', true, Date.now(), null, nome);
  const u = stkUso(); u[nome] = (u[nome] || 0) + 1; store.set('stkuse' + role, u);
  closeTrays();
}

/* alterna entre as abas Emojis / Figurinhas e entre Todas / Mais usadas */
function stkAbrir(){
  stkRender();
  if (STK_LIST === null && !stkEsperando){
    stkEsperando = true;
    stkProbe().then(() => { stkEsperando = false; stkRender(); });
  }
}


/* ---------- entrada ---------- */
function boot(){
  const allan = role !== 'b';    /* a e c são o Allan */
  myId = SALA + '-' + role;
  otherId = SALA + '-' + (role === 'b' ? 'a' : role === 'a' ? 'b' : 'a');   /* o celular (c) fala com o PC (a) */
  satId = SALA + '-c';
  cfg = Object.assign({myName: allan ? 'Allan' : 'Jhennyfer', otherName: allan ? 'Jhennyfer' : 'Allan', myAv: allan ? '🐻' : '🐰', otherAv: allan ? '🐰' : '🐻',
                       quality:'motion', mbps:10, fps:30}, store.get('cfg' + role, {}));
  document.body.dataset.role = role;
  paintNames(); setSeat('O', 'off'); renderWait();
    store.get('chat' + role, []).forEach(m => addMsg(m.from, m.text, false, m.ts || Date.now(), null, m.stk || null)); msgs = store.get('chat' + role, []);
  $('dot').classList.remove('on');
  start();
}


/* ===== ATUALIZAÇÃO AUTOMÁTICA (bloco independente: pode ser apagado sem afetar o resto) =====
   Depois de um git push que mude a Salinha, quem estiver com ela aberta recarrega sozinho,
   libera o lugar na sala e volta para a escolha "Sou o Allan / Sou a Jhennyfer".
   Confere a cada 3 minutos e quando a aba volta a ficar visível. Não roda no Live Server. */
(function(){
  if (/^(localhost|127\.|\[::1\])/.test(location.hostname)) return;
  const files = ['salinha.html', 'css/salinha.css', 'js/salinha.js'];
  let base = null, busy = false, last = 0;
  async function sig(){
    let t = '';
    for (const f of files){
      const r = await fetch(f + '?_=' + Date.now(), {cache:'no-store'});
      if (!r.ok) throw new Error(f);
      t += await r.text();
    }
    let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
    return h + ':' + t.length;
  }
  async function check(){
    if (busy) return; busy = true; last = Date.now();
    try{
      const s = await sig();
      if (base === null) base = s;
      else if (s !== base){
        leaving = true; try{ peer && peer.destroy(); }catch(e){}
        store.set('role', null); toast('Salinha atualizada. Recarregando…');
        const q = new URLSearchParams(location.search); q.delete('eu');
        setTimeout(() => location.replace(location.pathname + (q.toString() ? '?' + q : '')), 1500);
      }
    }catch(e){}
    busy = false;
  }
  check(); setInterval(check, 180000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - last > 120000) check(); });
})();
/* ---------- janela flutuante (quando sair do site) ---------- */
(function(){
  const v = $('vid'), b = $('bPip');
  async function pip(){
    try{
      if (!v.srcObject){ toast('Ainda não tem transmissão para flutuar'); return; }
      if (document.pictureInPictureElement){ await document.exitPictureInPicture(); return; }
      if (document.pictureInPictureEnabled && v.requestPictureInPicture) await v.requestPictureInPicture();
      else if (v.requestFullscreen){ await v.requestFullscreen(); toast('Aperte o botão Início e o vídeo fica flutuando'); }
      else if (v.webkitEnterFullscreen) v.webkitEnterFullscreen();
    }catch(e){ toast('Seu navegador não deixou abrir a janela flutuante'); }
  }
  if (b) b.onclick = pip;
  try{ v.autoPictureInPicture = true; navigator.mediaSession.setActionHandler('enterpictureinpicture', pip); }catch(e){}
})();
/* ===== EXTRAS DO CHAT: responder mensagem, "digitando…", fechar bandeja ao tocar fora, teclado na tela ampliada ===== */
(function(){
  const nid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let reply = null, lastSent = null, lastRecv = null, typHide = 0, typT = 0;

  /* --- barra "respondendo a…" acima do campo de mensagem --- */
  const bar = document.createElement('div'); bar.id = 'replyBar';
  bar.innerHTML = '<span class="rbq"><b></b><em></em></span><img class="rbt" alt="" hidden><button type="button" aria-label="Cancelar resposta">✕</button>';
  $('pad').insertBefore(bar, document.querySelector('#pad .say'));
  bar.querySelector('button').onclick = () => setReply(null);
  function setReply(r){
    reply = r; bar.classList.toggle('on', !!r);
    const th = bar.querySelector('.rbt');
    if (!r){ th.hidden = true; th.removeAttribute('src'); return; }
    const k = stkOk(r.k);
    bar.querySelector('b').textContent = 'Respondendo a ' + r.n;
    bar.querySelector('em').textContent = k ? 'Figurinha' : r.s;
    if (k){ th.src = STK_DIR + k; th.hidden = false; } else { th.hidden = true; th.removeAttribute('src'); }
    if (!matchMedia('(pointer:coarse)').matches) $('txt').focus();
  }

  /* --- envio: cada mensagem ganha um id e, se houver resposta pendente, leva a citação --- */
  const _setConn = setConn;
  setConn = function(c){
    const send = c.send.bind(c);
      c.send = (d, ...rest) => {
      if (d && (d.t === 'chat' || d.t === 'img' || d.t === 'stk')){
        if (!d.id) d.id = nid();                                  /* mensagem do celular já chega com id */
        if (!d.r && reply){ d.r = reply; setReply(null); }
        lastSent = {id: d.id, r: d.r || null};
        if (role === 'a' && !satOrigin) satSend(Object.assign({}, d, {me: 1}));   /* PC: o que o Allan escreve aqui também aparece no celular */
      }
      return send(d, ...rest);
    };
    c.on('data', d => {                       /* roda antes do tratamento original */
      if (!d) return;
      if (d.t === 'typ'){ showTyping(!!d.on); return; }
      if (d.t === 'chat' || d.t === 'img' || d.t === 'stk'){
        showTyping(false);
        if (role === 'c' && d.me) lastSent = {id: d.id, r: d.r || null};   /* mensagem do Allan (PC) espelhada no celular */
        else lastRecv = d;
      }
    });
    return _setConn(c);
  };

  /* --- mensagens: botão "↩ Responder", segurar = responder, citação clicável --- */
  const _addMsg = addMsg;
  addMsg = function(from, text, save, ts, img, stk){
    _addMsg.apply(null, arguments);
    const row = $('msgs').lastElementChild; if (!row || !row.classList.contains('row')) return;
    const m = row.querySelector('.m'); if (!m) return;
    const me = from === 'me', meta = me ? lastSent : lastRecv; if (me) lastSent = null; else lastRecv = null;
    const id = (meta && meta.id) || nid(); row.dataset.id = id;
    const info = {id, n: me ? cfg.myName : cfg.otherName, s: stk ? '🏷️ figurinha' : img ? '📷 foto' : String(text || '').slice(0, 80)};
        if (stk) info.k = stk;
    const q = meta && meta.r;
    if (q && q.s){
      const rq = document.createElement('div'); rq.className = 'rq';
      const k = stkOk(q.k);
      rq.innerHTML = '<div class="rqt"><b></b><span></span></div>';
      rq.querySelector('b').textContent = String(q.n || '').slice(0, 20);
      rq.querySelector('span').textContent = k ? 'Figurinha' : String(q.s).slice(0, 80);
      if (k){ const th = document.createElement('img'); th.className = 'rqi'; th.alt = ''; th.src = STK_DIR + k; rq.appendChild(th); }
      rq.onclick = e => { e.stopPropagation(); const t = $('msgs').querySelector('[data-id="' + String(q.id).replace(/[^A-Za-z0-9]/g, '') + '"]'); if (t){ t.scrollIntoView({block:'center', behavior:'smooth'}); t.classList.add('hl'); setTimeout(() => t.classList.remove('hl'), 1400); } };
      const nm = m.querySelector('.nm'); nm ? nm.after(rq) : m.prepend(rq);
    }
    const col = document.createElement('div'); col.className = 'col'; m.replaceWith(col); col.appendChild(m);

     const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'rb'; btn.textContent = '↩'; btn.title = 'Responder'; btn.setAttribute('aria-label', 'Responder'); btn.onclick = () => setReply(info);

    const horaTxt = new Date(ts || Date.now()).toLocaleTimeString('pt-BR', {hour:'2-digit', minute:'2-digit'});
    const timeEl = document.createElement('time'); timeEl.className = 'tm'; timeEl.textContent = horaTxt;

    const metaRow = document.createElement('div'); metaRow.className = 'meta';
    metaRow.append(btn, timeEl);
    col.appendChild(metaRow);

    /* a hora fica escondida até tocar na mensagem */
    m.addEventListener('click', () => { if (!held) row.classList.toggle('showtm'); });
    let lp, sx = 0, sy = 0, held = false;
    m.addEventListener('pointerdown', e => { held = false; sx = e.clientX; sy = e.clientY; clearTimeout(lp); lp = setTimeout(() => { held = true; setReply(info); if (navigator.vibrate) navigator.vibrate(20); }, 500); });
    m.addEventListener('pointermove', e => { if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 10) clearTimeout(lp); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => m.addEventListener(ev, () => clearTimeout(lp)));
    m.addEventListener('click', e => { if (held){ e.stopPropagation(); e.preventDefault(); held = false; } }, true);
    m.addEventListener('contextmenu', e => e.preventDefault());

        /* arrastar a mensagem pro lado pra responder (como no WhatsApp) */
    const ic = document.createElement('span'); ic.className = 'swp'; ic.textContent = '↩'; row.appendChild(ic);
    let ax = 0, ay = 0, adx = 0, arrasta = false, swiped = false;
    m.style.touchAction = 'pan-y';
    m.addEventListener('pointerdown', e => { ax = e.clientX; ay = e.clientY; adx = 0; arrasta = false; });
    m.addEventListener('pointermove', e => {
      if (e.pointerType === 'mouse' && !e.buttons) return;
      const dx = e.clientX - ax, dy = e.clientY - ay;
      if (!arrasta){
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        arrasta = true; row.style.transition = 'none';
        try{ m.setPointerCapture(e.pointerId); }catch(_){}
      }
      adx = Math.max(-72, Math.min(72, dx));
      row.style.transform = 'translateX(' + adx + 'px)';
      ic.className = 'swp ' + (adx > 0 ? 'l' : 'r');
      ic.style.opacity = Math.min(1, Math.abs(adx) / 56);
      ic.style.transform = 'scale(' + (Math.abs(adx) >= 56 ? 1.15 : .85) + ')';
    });
    const solta = () => {
      if (!arrasta) return;
      arrasta = false; swiped = true; setTimeout(() => { swiped = false; }, 80);
      row.style.transition = 'transform .2s ease'; row.style.transform = '';
      ic.style.opacity = 0;
      if (Math.abs(adx) >= 56){ setReply(info); if (navigator.vibrate) navigator.vibrate(20); }
      adx = 0;
    };
    ['pointerup', 'pointercancel'].forEach(ev => m.addEventListener(ev, solta));
    m.addEventListener('click', e => { if (swiped){ e.stopPropagation(); e.preventDefault(); swiped = false; } }, true);
  };

  /* --- "fulano está digitando…": faixa fina com a foto pulando, logo acima do campo --- */
  const typBar = document.createElement('div'); typBar.id = 'typBar';
  typBar.innerHTML = '<i></i><span class="dots"><s></s><s></s><s></s></span>';
  $('pad').insertBefore(typBar, $('emo'));
  function showTyping(on){
    clearTimeout(typHide);
    if (!on){ typBar.classList.remove('on'); return; }
    setAv(typBar.querySelector('i'), cfg.otherImg, cfg.otherAv);
    typBar.classList.add('on');
    typHide = setTimeout(() => showTyping(false), 4500);
  }
  const typOff = () => { typT = 0; if (conn && conn.open){ try{ conn.send({t:'typ', on:0}); }catch(e){} } };
  $('txt').addEventListener('input', () => {
    if (!$('txt').value){ typOff(); return; }
    const now = Date.now();
    if (conn && conn.open && now - typT > 2000){ typT = now; try{ conn.send({t:'typ', on:1}); }catch(e){} }
  });
  $('txt').addEventListener('blur', typOff);

  /* --- toque fora das bandejas (figurinhas / foto) fecha elas --- */
  document.addEventListener('click', e => {
    if (!$('emo').classList.contains('show') && !$('att').classList.contains('show')) return;
    const path = e.composedPath ? e.composedPath() : [];
    if (path.some(n => n && n.id && ['emo', 'att', 'bEmo', 'bAtt'].includes(n.id))) return;
    closeTrays();
  });

  /* --- tela ampliada + teclado: o vídeo não encolhe e o chat cabe acima do teclado --- */
  const setFh = () => { if (!document.body.classList.contains('typing')) document.documentElement.style.setProperty('--fh', innerHeight + 'px'); };
  $('txt').addEventListener('focus', () => document.body.classList.add('typing'));
  $('txt').addEventListener('blur', () => { document.body.classList.remove('typing'); setTimeout(setFh, 400); });
  ['resize', 'orientationchange'].forEach(ev => addEventListener(ev, () => setTimeout(setFh, 150)));
  document.addEventListener('fullscreenchange', () => setTimeout(setFh, 300));
  setFh();
})();
/* ---------- Enter leva direto pro campo de mensagem (PC, chat aberto, sem ampliar) ----------
   Clicou em qualquer lugar do site e apertou Enter? Se o chat estiver aberto, o cursor já vai
   pro "Escreve aqui…". Não mexe na tela ampliada, nem se você já estiver digitando, nem se
   estiver com um botão selecionado (pra não disparar o botão sem querer). */
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.isComposing) return;
  const pad = document.getElementById('pad'), txt = document.getElementById('txt');
  if (!pad || !txt || !pad.classList.contains('open')) return;           // chat fechado
  if (document.body.classList.contains('imm')) return;                   // tela ampliada: fica como está
  const dlg = document.getElementById('dlg'), lb = document.getElementById('lb');
  if ((dlg && dlg.open) || (lb && lb.classList.contains('on'))) return;  // configurações ou foto aberta
  const a = document.activeElement;
  if (a && a !== document.body && a !== document.documentElement) return; // já está num campo ou botão
  e.preventDefault();
  txt.focus();
});

/* ---------- chat: mantém a mensagem que você está olhando quando o chat muda de tamanho (teclado) ---------- */
(function(){
  const box = $('msgs'); box.style.overflowAnchor = 'none';
  let anchor = null, off = 0, atBottom = true, lock = false, lockT = 0;
  function save(){
    if (lock || !box.clientHeight) return;
    atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    const r = box.getBoundingClientRect(), mid = r.top + box.clientHeight / 2;
    anchor = null;
    for (const el of box.children){
      const er = el.getBoundingClientRect();
      if (er.bottom >= mid){ anchor = el; off = er.top + er.height / 2 - mid; break; }
    }
  }
  box.addEventListener('scroll', save, {passive:true});
  new ResizeObserver(() => {
    if (!box.clientHeight) return;
    lock = true; clearTimeout(lockT);
    if (atBottom) box.scrollTop = box.scrollHeight;
    else if (anchor && anchor.isConnected){
      const r = box.getBoundingClientRect(), mid = r.top + box.clientHeight / 2, er = anchor.getBoundingClientRect();
      box.scrollTop += (er.top + er.height / 2) - (mid + off);
    }
    lockT = setTimeout(() => { lock = false; save(); }, 150);
  }).observe(box);
  save();
})();
/* botão enviar: envia no toque (antes do teclado mexer no layout) e fecha o teclado */
$('send').addEventListener('pointerdown', e => {
  e.preventDefault();
  sendMsg();
  if (!$('txt').value && e.pointerType !== 'mouse') $('txt').blur();
});

/* ---------- tela "Quem está entrando?" ---------- */
/* mostra o avatar que cada um já escolheu neste aparelho (ou o bichinho padrão) */
function paintWho(){
  const padrao = {a:'🐻', b:'🐰', c:'🐻'};

  const cA = store.get('cfga', null);
  const cB = store.get('cfgb', null);
  const cC = store.get('cfgc', null);

  /* Foto do Allan (vale pro card do PC e pro do Celular): primeiro a
     que ele mesmo já escolheu neste aparelho; se não tiver aqui, a que
     a Jhennyfer recebeu dele e guardou do lado dela. */
  const allanImg = (cA && cA.myImg) || (cC && cC.myImg) || (cB && cB.otherImg) || null;
  const allanAv  = (cA && cA.myAv)  || (cC && cC.myAv)  || (cB && cB.otherAv)  || padrao.a;

  /* Foto da Jhennyfer: a que ela mesma escolheu no aparelho dela; se
     não tiver aqui, a que o Allan recebeu dela e guardou do lado dele. */
  const jhennyImg = (cB && cB.myImg) || (cA && cA.otherImg) || (cC && cC.otherImg) || null;
  const jhennyAv  = (cB && cB.myAv)  || (cA && cA.otherAv)  || (cC && cC.otherAv)  || padrao.b;

  setAv($('wavA'), allanImg, allanAv);
  setAv($('wavC'), allanImg, allanAv);
  setAv($('wavB'), jhennyImg, jhennyAv);
}
if (role) boot();
else{
  paintWho();
  $('who').classList.add('on');
  $('who').querySelectorAll('button').forEach(b => b.onclick = () => { role = b.dataset.r; store.set('role', role); $('who').classList.remove('on'); boot(); });
}

/* ===== CONFIRMAR ANTES DE SAIR (botão voltar do celular, botão Sair, fechar a aba) ===== */
(function () {

  const conf = document.createElement('div');
  conf.id = 'sairConf';
  conf.innerHTML =
    '<div class="sc-caixa" role="alertdialog" aria-modal="true" aria-labelledby="scT">' +
      '<h3 id="scT">Sair da Salinha?</h3>' +
      '<p id="scP"></p>' +
      '<div class="sc-bt">' +
        '<button type="button" class="sc-ficar">Ficar</button>' +
        '<button type="button" class="sc-sair">Sair</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(conf);

  const txt = conf.querySelector('#scP');
  const ficar = conf.querySelector('.sc-ficar');
  const sair = conf.querySelector('.sc-sair');
  let temCamada = false;

  function mostrar() {
    if (leaving || !role) return;
    txt.textContent = localStream
      ? 'Você está transmitindo a tela. Se sair, a transmissão termina e ' + cfg.otherName + ' perde a conexão com você.'
      : 'Você vai sair da sala e a conexão com ' + cfg.otherName + ' será encerrada.';
    conf.classList.add('on');
    ficar.focus();
  }

  function esconder() { conf.classList.remove('on'); }

  function sairDeVez() {
    leaving = true;
    try { stopShare(); } catch (e) {}
    try { peer && peer.destroy(); } catch (e) {}
    location.href = 'index.html';
  }

  // guarda uma "camada" no histórico: o botão voltar gasta ela em vez de sair da página
  // (precisa de um toque do usuário, então é reposta a cada toque quando faltar)
  function empurrar() {
    if (temCamada || leaving || !role) return;
    try { history.pushState({ salinha: 1 }, '', location.href); temCamada = true; } catch (e) {}
  }

  ficar.onclick = () => { esconder(); empurrar(); };
  sair.onclick = sairDeVez;
  conf.addEventListener('click', (e) => { if (e.target === conf) { esconder(); empurrar(); } });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && conf.classList.contains('on')) esconder(); });

  addEventListener('popstate', () => {
    temCamada = false;
    if (leaving) return;
    // o botão voltar fecha primeiro o que estiver aberto por cima
    const d = $('dlg'), lb = $('lb'), ip = $('imgPrev');
    if (d && d.open) { d.close(); return; }
    if (lb && lb.classList.contains('on')) { lb.classList.remove('on'); return; }
    if (ip && ip.classList.contains('on')) { const n = ip.querySelector('.no'); if (n) n.click(); return; }
    mostrar();
  });

  document.addEventListener('pointerdown', empurrar, { passive: true });
  document.addEventListener('click', empurrar, { passive: true });

  // botão de sair da barra: agora pede confirmação
  $('bExit').onclick = mostrar;

  // "Trocar quem sou" recarrega a página: não deve disparar o aviso do navegador
  $('cWho').onclick = () => { leaving = true; store.set('role', null); location.href = location.pathname; };

  // fechar ou atualizar a aba: só dá pra mostrar o aviso padrão do navegador
  addEventListener('beforeunload', (e) => {
    if (leaving || !role) return;
    e.preventDefault();
    e.returnValue = '';
  });

})();

/* ---------- ampliar foto de perfil (toque no avatar) ---------- */
document.addEventListener('click', e => {
  const av = e.target.closest('.seat .av, .row > i');
  if (!av) return;
  const m = /url\(["']?(.*?)["']?\)\s*$/.exec(getComputedStyle(av).backgroundImage || '');
  if (!m || !m[1]) return;
  $('lbi').src = m[1]; $('lbi').className = 'perfil'; $('lb').classList.add('on');
});
$('lb').addEventListener('click', () => setTimeout(() => { $('lbi').className = ''; }, 250));

/* ---------- imagem ampliada: botão X e botão voltar do celular fecha só a imagem ---------- */
(function(){
  const lb = $('lb');
  const x = document.createElement('button');
  x.type = 'button'; x.className = 'lbx'; x.setAttribute('aria-label', 'Fechar imagem'); x.textContent = '✕';
  lb.appendChild(x);
  let pushed = false;
  new MutationObserver(() => {
    const on = lb.classList.contains('on');
    if (on && !pushed){ try{ history.pushState({lb:1}, '', location.href); pushed = true; }catch(e){} }
    else if (!on && pushed) pushed = false;
  }).observe(lb, {attributes:true, attributeFilter:['class']});
  lb.onclick = () => {
    if (pushed && history.state && history.state.lb) history.back();   /* o "voltar" fecha a imagem pra gente */
    else lb.classList.remove('on');
  };
})();