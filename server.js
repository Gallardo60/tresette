'use strict';
// Server del tresette online: gestisce i tavoli, i posti, il timer di scelta e i giocatori automatici.
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const M = require('./motore');
const PORT = process.env.PORT || 3000;
const PAGINE = { '/': ['index.html', 'text/html; charset=utf-8', 'no-cache'], '/carte.js': ['carte.js', 'text/javascript; charset=utf-8', 'public, max-age=86400'] };
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/healthz') { res.end('ok'); return; }
  const p = PAGINE[u];
  if (!p) { res.writeHead(404); res.end('Non trovato'); return; }
  res.writeHead(200, { 'Content-Type': p[1], 'Cache-Control': p[2] });
  res.end(fs.readFileSync(path.join(__dirname, 'public', p[0])));
});
const wss = new WebSocketServer({ server });

const TAVOLI = new Map();
const LETT = 'ABCDEFGHJKLMNPRSTUVWXYZ';
const NOMI_BOT = ['Mario', 'Luigi', 'Franco', 'Gino', 'Pino'];
const rnd = (a) => a[Math.floor(Math.random() * a.length)];
const pulisci = (s) => String(s || '').replace(/[<>&"'`]/g, '').trim().slice(0, 14);
const attore = (s) => (s.fase === 'chiamata' ? s.chiamante : s.fase === 'scambio' ? s.solista : s.turno);

function nuovoCodice() {
  let c;
  do { c = Array.from({ length: 4 }, () => LETT[Math.floor(Math.random() * LETT.length)]).join(''); } while (TAVOLI.has(c));
  return c;
}
const nomePosto = (t, i) => { const p = t.posti[i]; return !p ? null : p.tipo === 'b' ? p.nome : (t.giocatori.get(p.pid) || { nome: '?' }).nome; };
const chiave = (t, i) => { const p = t.posti[i]; return p.tipo === 'b' ? 'b:' + p.nome : p.pid; };
function agg(t, i, d) { const e = t.punti[chiave(t, i)] || (t.punti[chiave(t, i)] = { nome: '', s: 0 }); e.nome = nomePosto(t, i); e.s += d; }

// Stato visto da un giocatore: vede solo le proprie carte e le proprie scelte
function vista(t, io) {
  const v = JSON.parse(JSON.stringify(t.st));
  v.mani = v.mani.map((m, i) => (i === io ? m : m.map(() => null)));
  delete v.prese;
  if (v.fase !== 'fine') delete v.compagno;
  for (const k of Object.keys(v.dichiarazioni)) if (+k !== io) v.dichiarazioni[k] = true;
  return v;
}
function snapshot(t, pid) {
  const io = t.posti.findIndex((p) => p && p.tipo === 'u' && p.pid === pid);
  const inGioco = t.fase !== 'posti';
  return {
    t: 'stato', codice: t.codice, creatore: t.creatore === pid, io, fase: t.fase, gioco: t.gioco, timer: t.timer,
    posti: t.posti.map((p, i) => (p ? { nome: nomePosto(t, i), bot: p.tipo === 'b' } : null)),
    presenti: [...t.giocatori.values()].filter((g) => g.ws).map((g) => g.nome),
    st: inGioco ? vista(t, io) : null,
    resto: t.st && t.st.fase === 'scelta' ? Math.max(0, t.scad - Date.now()) : 0,
    puntiSeat: t.posti.map((p, i) => (p ? (t.punti[chiave(t, i)] || { s: 0 }).s : 0)),
    classifica: Object.values(t.punti).sort((a, b) => b.s - a.s).map((e) => ({ nome: e.nome, score: e.s })),
    tot: t.tot, fineMano: t.fineMano,
  };
}
function diffondi(t) {
  for (const g of t.giocatori.values()) if (g.ws && g.ws.readyState === 1) g.ws.send(JSON.stringify(snapshot(t, g.pid)));
}
const err = (ws, msg, fatale) => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'errore', msg, fatale: !!fatale }));

// --- Partita ---
function avvia(t, nuova = true) {
  if (nuova) { t.tot = [0, 0, 0, 0]; t.dealer = 0; }
  t.fase = 'partita'; t.fineMano = null; t.pausa = false;
  const s = (t.st = M.nuovaMano({ gioco: t.gioco, mazziere: t.dealer }));
  if (s.fase === 'scelta') avviaScelta(t);
  avanza(t);
}
function avviaScelta(t) {
  const s = t.st; t.scad = Date.now() + t.timer * 1000;
  t.posti.forEach((p, i) => {
    if (p.tipo !== 'b') return;
    setTimeout(() => {
      if (t.st !== s || s.fase !== 'scelta' || s.dichiarazioni[i] !== undefined) return;
      M.dichiara(s, i, rnd(['chiamata', 'chiamata', 'chiamata', 'sola', 'solissima']));
      dopoScelta(t);
    }, 600 + Math.random() * Math.max(300, Math.min(5000, t.timer * 1000 - 1500)));
  });
  clearTimeout(t.tmScelta);
  t.tmScelta = setTimeout(() => { if (t.st !== s || s.fase !== 'scelta') return; M.scadenzaScelta(s); dopoScelta(t); }, t.timer * 1000 + 300);
}
function dopoScelta(t) { if (t.st.fase !== 'scelta') clearTimeout(t.tmScelta); diffondi(t); avanza(t); }
function avanza(t) {
  const s = t.st;
  if (!s || t.fase !== 'partita' || t.pausa || s.fase === 'fine' || s.fase === 'scelta') return;
  const a = attore(s), p = t.posti[a];
  if (!p || p.tipo !== 'b') return;
  const k = ++t.tk;
  setTimeout(() => {
    if (t.tk !== k || t.st !== s || t.pausa || t.fase !== 'partita') return;
    const n = s.numPresa;
    try {
      if (s.fase === 'chiamata') M.chiama(s, a, rnd(M.carteChiamabili(s)));
      else if (s.fase === 'scambio') M.scambia(s, a, null);
      else M.gioca(s, a, rnd(M.carteGiocabili(s, a)));
    } catch (e) { return; }
    dopo(t, n);
  }, 900);
}
function dopo(t, n) {
  const s = t.st;
  if (s.numPresa !== n) { // presa completata: pausa perché tutti vedano le 4 carte
    t.pausa = true;
    setTimeout(() => { if (t.st !== s) return; t.pausa = false; if (s.fase === 'fine') finisciMano(t); diffondi(t); avanza(t); }, 2400);
  }
  diffondi(t); avanza(t);
}
function finisciMano(t) {
  const s = t.st, r = s.risultato;
  if (t.gioco === 'tresette') {
    const delta = M.punteggioTresette(s);
    delta.forEach((d, i) => agg(t, i, d));
    t.fineMano = { finePartita: true, delta };
  } else {
    const a = M.applicaTraversone(t.tot, r.punti, r.cappotto, 'aggiungi');
    t.tot = a.totali;
    if (a.finita) { a.vincitori.forEach((i) => agg(t, i, 1)); agg(t, a.perdente, -1); }
    t.fineMano = { finePartita: a.finita, punti: r.punti, cappotto: r.cappotto, tot: a.totali, perdente: a.perdente, vincitori: a.vincitori };
  }
  t.fase = 'fineMano';
}
function prossima(t) {
  const f = t.fineMano;
  if (t.gioco === 'traversone' && f && !f.finePartita) { t.dealer = (t.dealer + 1) % 4; avvia(t, false); return; }
  t.fase = 'posti'; t.st = null; t.fineMano = null; t.dealer = 0; // a ogni nuova partita si sceglie di nuovo il posto
  t.posti = t.posti.map((p) => (p && p.tipo === 'b' ? p : null));
}
function giocatore(t, io, m) {
  const s = t.st;
  if (t.fase !== 'partita' || !s || io < 0) return;
  const n = s.numPresa;
  try {
    if (m.t === 'dichiara') { M.dichiara(s, io, m.scelta); dopoScelta(t); return; }
    if (m.t === 'chiama') M.chiama(s, io, m.carta);
    else if (m.t === 'scambia') M.scambia(s, io, m.mia ? { con: s.mani.findIndex((x) => x.some((c) => M.uguali(c, m.voglio))), cartaAltrui: m.voglio, cartaMia: m.mia } : null);
    else if (m.t === 'gioca') { if (t.pausa) return; M.gioca(s, io, m.carta); }
  } catch (e) { return; }
  dopo(t, n);
}

// --- Tavoli e giocatori ---
function entra(t, ws, pid, nome) {
  let g = t.giocatori.get(pid);
  if (!g) {
    let n = nome, k = 2;
    while ([...t.giocatori.values()].some((x) => x.nome.toLowerCase() === n.toLowerCase())) n = nome + ' ' + k++;
    g = { pid, nome: n, ws: null }; t.giocatori.set(pid, g);
  }
  if (g.ws && g.ws !== ws && g.ws.readyState === 1) { g.ws.tavolo = null; g.ws.close(); }
  g.ws = ws; ws.tavolo = t; ws.pid = pid; t.ultimo = Date.now();
  diffondi(t);
}
function chiudi(t) {
  for (const g of t.giocatori.values()) if (g.ws && g.ws.readyState === 1) { g.ws.send(JSON.stringify({ t: 'chiuso' })); g.ws.tavolo = null; }
  clearTimeout(t.tmScelta); TAVOLI.delete(t.codice);
}
function onMsg(ws, m) {
  if (m.t === 'crea') {
    const nome = pulisci(m.nome);
    if (!nome || !m.pid) return err(ws, 'Scrivi il tuo nome');
    const t = { codice: nuovoCodice(), creatore: String(m.pid), gioco: m.gioco === 'traversone' ? 'traversone' : 'tresette', timer: Math.min(60, Math.max(5, +m.timer || 10)),
      giocatori: new Map(), posti: [null, null, null, null], fase: 'posti', st: null, dealer: 0, punti: {}, tot: [0, 0, 0, 0], fineMano: null, pausa: false, tk: 0, ultimo: Date.now() };
    TAVOLI.set(t.codice, t); return entra(t, ws, String(m.pid), nome);
  }
  if (m.t === 'entra') {
    const t = TAVOLI.get(String(m.codice || '').toUpperCase().trim());
    if (!t) return err(ws, 'Questo tavolo non esiste più. Chiedi un nuovo link a chi lo ha creato.', true);
    const nome = pulisci(m.nome);
    if (!nome && !t.giocatori.has(String(m.pid))) return err(ws, 'Scrivi il tuo nome');
    return entra(t, ws, String(m.pid), nome);
  }
  const t = ws.tavolo, pid = ws.pid;
  if (!t) return;
  const io = t.posti.findIndex((p) => p && p.tipo === 'u' && p.pid === pid), creatore = t.creatore === pid;
  switch (m.t) {
    case 'posto': { const i = +m.p; if (t.fase !== 'posti' || !(i >= 0 && i < 4) || t.posti[i]) return; if (io >= 0) t.posti[io] = null; t.posti[i] = { tipo: 'u', pid }; break; }
    case 'libera': if (t.fase === 'posti' && io >= 0) t.posti[io] = null; break;
    case 'bot': {
      const i = +m.p; if (!creatore || t.fase !== 'posti' || !(i >= 0 && i < 4) || t.posti[i]) return;
      const usati = new Set([...t.giocatori.values()].map((g) => g.nome).concat(t.posti.filter((p) => p && p.tipo === 'b').map((p) => p.nome)));
      t.posti[i] = { tipo: 'b', nome: NOMI_BOT.find((n) => !usati.has(n)) || 'Automatico' }; break;
    }
    case 'togliBot': { const i = +m.p; if (creatore && t.fase === 'posti' && t.posti[i] && t.posti[i].tipo === 'b') t.posti[i] = null; break; }
    case 'gioco': if (creatore && t.fase === 'posti' && ['tresette', 'traversone'].includes(m.gioco)) t.gioco = m.gioco; break;
    case 'inizia': if (t.fase === 'posti' && io >= 0 && t.posti.every(Boolean)) avvia(t); break;
    case 'prossima': if (t.fase === 'fineMano' && io >= 0) { prossima(t); } break;
    case 'dichiara': case 'chiama': case 'scambia': case 'gioca': return giocatore(t, io, m);
    case 'chiudi': if (creatore) return chiudi(t); break;
    case 'esci': {
      if (io >= 0) { t.posti[io] = t.fase === 'posti' ? null : { tipo: 'b', nome: nomePosto(t, io) + ' (auto)' }; }
      t.giocatori.delete(pid); ws.tavolo = null; ws.send(JSON.stringify({ t: 'chiuso' }));
      if (t.fase === 'partita') avanza(t);
      break;
    }
    default: return;
  }
  t.ultimo = Date.now(); diffondi(t);
}
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (d) => { try { onMsg(ws, JSON.parse(d)); } catch (e) { console.error('errore messaggio', e.message); } });
  ws.on('close', () => { const t = ws.tavolo; if (t) { const g = t.giocatori.get(ws.pid); if (g && g.ws === ws) { g.ws = null; t.ultimo = Date.now(); diffondi(t); } } });
});
setInterval(() => wss.clients.forEach((w) => { if (!w.isAlive) return w.terminate(); w.isAlive = false; w.ping(); }), 25000);
setInterval(() => { for (const t of TAVOLI.values()) if (Date.now() - t.ultimo > 6 * 3600 * 1000 && ![...t.giocatori.values()].some((g) => g.ws)) chiudi(t); }, 600000);
server.listen(PORT, '0.0.0.0', () => console.log('Tresette online in ascolto sulla porta ' + PORT));
