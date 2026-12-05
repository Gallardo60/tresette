'use strict';
// Motore delle regole: tresette (a chiamata / sola / solissima) e traversone.
// Giocatori numerati 0-3 nel senso di gioco (antiorario): chi è "a destra del mazziere" è (mazziere+1)%4.

const SEMI = ['denari', 'coppe', 'spade', 'bastoni'];
// Forza delle carte: 3 (la più alta), 2, asso, re(10), cavallo(9), fante(8), 7, 6, 5, 4
const FORZA = { 3: 10, 2: 9, 1: 8, 10: 7, 9: 6, 8: 5, 7: 4, 6: 3, 5: 2, 4: 1 };
// Regola da confermare: nel traversone, alla prima presa, quali carte non si possono scartare ('seme' = tutti i bastoni, 'asso' = solo l'asso di bastoni)
const REGOLE = { scartoBastoniPrimaPresa: 'seme', figureVittoria: 18, ultimaPresa: 3, limiteTraversone: 51 };

const uguali = (a, b) => a.s === b.s && a.n === b.n;
const dopo = (p) => (p + 1) % 4;
// "Figure" del tresette = terzi di punto: asso 3, tre/due/re/cavallo/fante 1, le altre 0
const figure = (c) => (c.n === 1 ? 3 : [2, 3, 8, 9, 10].includes(c.n) ? 1 : 0);
const figureTraversone = (c) => (c.s === 'bastoni' && c.n === 1 ? 33 : figure(c)); // asso di bastoni = 11 punti
const somma = (carte, f) => carte.reduce((s, c) => s + f(c), 0);

function creaMazzo() {
  const m = [];
  for (const s of SEMI) for (let n = 1; n <= 10; n++) m.push({ s, n });
  return m;
}
function mescola(mazzo, rng = Math.random) {
  const a = [...mazzo];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function nuovaMano({ gioco = 'tresette', mazziere = 0, rng = Math.random } = {}) {
  const m = mescola(creaMazzo(), rng);
  const primo = dopo(mazziere);
  return {
    gioco, mazziere, primoDiMano: primo, turno: primo,
    mani: [0, 1, 2, 3].map((i) => m.slice(i * 10, i * 10 + 10)),
    presa: [], prese: [[], [], [], []], numPresa: 0, ultimaPresa: null,
    fase: gioco === 'tresette' ? 'scelta' : 'gioco',
    dichiarazioni: {}, modalita: null, solista: null, chiamante: null, compagno: null, risultato: null,
  };
}

// --- Scelta della modalità (solo tresette) ---
// Tutti e 4 scelgono insieme entro il tempo del timer, una sola volta ciascuno. Solissima batte sola;
// a parità vale l'ordine del tavolo partendo da destra del mazziere. Se il tempo scade e qualcuno
// non ha scelto, la partita diventa a chiamata.
function dichiara(st, g, scelta) {
  if (st.fase !== 'scelta') throw new Error('Scelta non consentita ora');
  if (!['chiamata', 'sola', 'solissima'].includes(scelta)) throw new Error('Scelta non valida');
  if (st.dichiarazioni[g] !== undefined) throw new Error('Questo giocatore ha già scelto');
  st.dichiarazioni[g] = scelta;
  if (Object.keys(st.dichiarazioni).length === 4) risolviScelta(st, false);
  return st;
}
function scadenzaScelta(st) {
  if (st.fase !== 'scelta') return st;
  st.scaduto = true; risolviScelta(st, true);
  return st;
}
function risolviScelta(st, forzaChiamata) {
  const ordine = [0, 1, 2, 3].map((i) => (st.primoDiMano + i) % 4);
  const sol = forzaChiamata ? undefined : ordine.find((p) => st.dichiarazioni[p] === 'solissima');
  const sola = forzaChiamata ? undefined : ordine.find((p) => st.dichiarazioni[p] === 'sola');
  if (sol !== undefined) { st.modalita = 'solissima'; st.solista = sol; st.turno = sol; st.fase = 'gioco'; }
  else if (sola !== undefined) { st.modalita = 'sola'; st.solista = sola; st.fase = 'scambio'; st.turno = sola; }
  else { st.modalita = 'chiamata'; st.chiamante = st.primoDiMano; st.turno = st.primoDiMano; st.fase = 'chiamata'; }
}

// Sola: scambio facoltativo (passare null per rinunciare)
function scambia(st, g, scambio) {
  if (st.fase !== 'scambio' || g !== st.solista) throw new Error('Scambio non consentito');
  if (scambio) {
    const { con, cartaAltrui, cartaMia } = scambio;
    const i = con === g ? -1 : st.mani[con].findIndex((c) => uguali(c, cartaAltrui));
    const j = st.mani[g].findIndex((c) => uguali(c, cartaMia));
    if (i < 0 || j < 0) throw new Error('Scambio non valido');
    [st.mani[con][i], st.mani[g][j]] = [st.mani[g][j], st.mani[con][i]];
  }
  st.fase = 'gioco'; st.turno = st.primoDiMano; // nella sola inizia sempre chi è a destra del mazziere
  return st;
}

// A chiamata: si chiama un tre che non si ha in mano; se si hanno tutti e quattro i tre, un due;
// se si hanno anche tutti i due, una carta qualsiasi che non si ha.
function carteChiamabili(st) {
  const mano = st.mani[st.chiamante];
  const mancanti = (n) => SEMI.map((s) => ({ s, n })).filter((c) => !mano.some((x) => uguali(x, c)));
  for (const n of [3, 2]) { const l = mancanti(n); if (l.length) return l; }
  return creaMazzo().filter((c) => !mano.some((x) => uguali(x, c)));
}
function chiama(st, g, carta) {
  if (st.fase !== 'chiamata' || g !== st.chiamante) throw new Error('Chiamata non consentita');
  if (!carteChiamabili(st).some((c) => uguali(c, carta))) throw new Error('Carta non chiamabile');
  st.compagno = st.mani.findIndex((m) => m.some((c) => uguali(c, carta)));
  st.cartaChiamata = carta; st.fase = 'gioco'; st.turno = st.primoDiMano;
  return st;
}

// Squadra 0 = chi gioca la modalità (chiamante+compagno, o il solista); squadra 1 = gli altri
function squadra(st, g) {
  if (st.modalita === 'chiamata') return g === st.chiamante || g === st.compagno ? 0 : 1;
  return g === st.solista ? 0 : 1;
}

// --- Gioco ---
function carteGiocabili(st, g) {
  const mano = st.mani[g];
  const prima = st.gioco === 'traversone' && st.numPresa === 0;
  const vietataInScarto = (c) => (REGOLE.scartoBastoniPrimaPresa === 'asso' ? c.s === 'bastoni' && c.n === 1 : c.s === 'bastoni');
  const scegli = (lista) => (lista.length ? lista : mano);
  if (st.presa.length === 0) return prima ? scegli(mano.filter((c) => c.s !== 'bastoni')) : mano;
  const stesso = mano.filter((c) => c.s === st.presa[0].carta.s);
  if (stesso.length) return stesso;
  return prima ? scegli(mano.filter((c) => !vietataInScarto(c))) : mano;
}

function gioca(st, g, carta) {
  if (st.fase !== 'gioco' || g !== st.turno) throw new Error('Non è il turno di questo giocatore');
  const ok = carteGiocabili(st, g).find((c) => uguali(c, carta));
  if (!ok) throw new Error('Carta non giocabile');
  st.mani[g] = st.mani[g].filter((c) => !uguali(c, ok));
  st.presa.push({ giocatore: g, carta: ok });
  if (st.presa.length < 4) { st.turno = dopo(g); return st; }
  const seme = st.presa[0].carta.s;
  const vinc = st.presa.filter((p) => p.carta.s === seme).reduce((a, b) => (FORZA[b.carta.n] > FORZA[a.carta.n] ? b : a)).giocatore;
  st.prese[vinc].push(...st.presa.map((p) => p.carta));
  st.ultimaPresa = { vincitore: vinc, carte: st.presa };
  st.presa = []; st.numPresa++; st.turno = vinc;
  if (st.numPresa === 10) { st.fase = 'fine'; st.risultato = st.gioco === 'tresette' ? risultatoTresette(st) : puntiTraversone(st); }
  return st;
}

// --- Punteggi ---
function risultatoTresette(st) {
  const f = [0, 0];
  for (let p = 0; p < 4; p++) f[squadra(st, p)] += somma(st.prese[p], figure);
  f[squadra(st, st.ultimaPresa.vincitore)] += REGOLE.ultimaPresa;
  const carte = [0, 0]; // cappotto = una squadra ha preso tutte le 40 carte, cioè tutte le prese
  for (let p = 0; p < 4; p++) carte[squadra(st, p)] += st.prese[p].length;
  return { figure: f, vincitrice: f[0] >= REGOLE.figureVittoria ? 0 : 1, cappotto: carte[0] === 40 ? 0 : carte[1] === 40 ? 1 : -1 }; // 35 figure in totale: una sola squadra può arrivare a 18
}

// Punteggio dei giocatori a fine mano (tresette): variazione per ognuno dei 4 giocatori.
// Sola/solissima: chi la gioca vince +6 (gli altri tre -2) oppure perde -6 (gli altri tre +2).
// A chiamata: +1 a ogni componente della squadra vincente e -1 agli altri; con il cappotto +2 e -2.
function punteggioTresette(st) {
  const r = st.risultato, w = r.vincitrice;
  if (st.modalita === 'sola' || st.modalita === 'solissima') {
    const vince = w === 0;
    return [0, 1, 2, 3].map((p) => (p === st.solista ? (vince ? 6 : -6) : (vince ? -2 : 2)));
  }
  const v = r.cappotto >= 0 ? 2 : 1;
  return [0, 1, 2, 3].map((p) => (squadra(st, p) === w ? v : -v));
}

// Punti della mano (totale 21). Frazioni scartate; chi fa l'ultima presa prende il resto fino a 21.
function puntiTraversone(st) {
  const ult = st.ultimaPresa.vincitore;
  const punti = st.prese.map((c) => Math.floor(somma(c, figureTraversone) / 3));
  punti[ult] = 0;
  punti[ult] = 21 - punti.reduce((a, b) => a + b, 0);
  return { punti, cappotto: punti.indexOf(21) }; // cappotto = indice del giocatore, oppure -1
}

// Aggiorna i totali. Cappotto: chi lo fa sceglie 'sottrai' (se ha almeno 21 punti) oppure 'aggiungi' agli altri.
function applicaTraversone(totali, punti, cappotto = -1, scelta = 'aggiungi') {
  const n = [...totali];
  if (cappotto < 0) punti.forEach((x, i) => (n[i] += x));
  else if (scelta === 'sottrai' && n[cappotto] >= 21) n[cappotto] -= 21;
  else n.forEach((_, i) => { if (i !== cappotto) n[i] += 21; });
  const max = Math.max(...n), min = Math.min(...n);
  // Oltre i 51 la partita non si ferma: finisce solo quando i 4 punteggi sono tutti diversi (nessun pareggio)
  const finita = max >= REGOLE.limiteTraversone && new Set(n).size === 4;
  return { totali: n, finita, perdente: finita ? n.indexOf(max) : null, vincitori: finita ? n.map((x, i) => (x === min ? i : -1)).filter((i) => i >= 0) : [] };
}

module.exports = { SEMI, FORZA, REGOLE, uguali, creaMazzo, mescola, nuovaMano, dichiara, scadenzaScelta, scambia, chiama, carteChiamabili, squadra, carteGiocabili, gioca, risultatoTresette, punteggioTresette, puntiTraversone, applicaTraversone };
