// Outils communs aux clés de poste et au poste de commandement de secours : recherche du poste de
// commandement sur le réseau local (sans internet), questions dans la fenêtre, ouverture du navigateur.
'use strict';
const dgram = require('node:dgram');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { PORT_DECOUVERTE, QUESTION, adressesLocales, diffusion } = require('../src/reseau-local');

const PORT = Number(process.env.PORT_PC || 8091);

async function joignable(base, ms = 1500) {
  try {
    const r = await fetch(`${base}/api/statut`, { signal: AbortSignal.timeout(ms) });
    const j = await r.json();
    return j.application === 'assdca-hebergement' ? base : null;
  } catch { return null; }
}

// 1. question en diffusion UDP (la réponse du poste de commandement revient directement)
function parDiffusion(ms = 3000) {
  return new Promise((ok) => {
    const s = dgram.createSocket('udp4');
    const fin = (v) => { clearTimeout(t); try { s.close(); } catch { /* fermé */ } ok(v); };
    const t = setTimeout(() => fin(null), ms);
    s.on('error', () => fin(null));
    s.on('message', (m, rinfo) => {
      try { const j = JSON.parse(m); if (j.app === 'assdca-hu' && j.role === 'principal') fin(`http://${rinfo.address}:${j.port}`); } catch { /* autre message */ }
    });
    s.bind(0, () => {
      try { s.setBroadcast(true); } catch { /* ignoré */ }
      const cibles = new Set(['255.255.255.255', '127.0.0.1', ...adressesLocales().map(diffusion)]);
      for (const c of cibles) s.send(QUESTION, PORT_DECOUVERTE, c, () => {});
    });
  });
}

// 2. balayage des adresses du réseau local (si la diffusion est bloquée)
async function parBalayage() {
  const bases = [];
  for (const i of adressesLocales()) {
    const p = i.address.split('.');
    for (let k = 1; k < 255; k++) bases.push(`http://${p[0]}.${p[1]}.${p[2]}.${k}:${PORT}`);
  }
  let trouve = null;
  for (let k = 0; k < bases.length && !trouve; k += 64) {
    const r = await Promise.all(bases.slice(k, k + 64).map((b) => joignable(b, 900)));
    trouve = r.find(Boolean) || null;
  }
  return trouve;
}

async function trouverPC(memorise, { silencieux = false } = {}) {
  if (memorise && await joignable(memorise)) return memorise;
  if (!silencieux) console.log('  Recherche du poste de commandement sur le reseau local...');
  const d = await parDiffusion();
  if (d && await joignable(d)) return d;
  return parBalayage();
}

function demander(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((ok) => rl.question(question, (r) => { rl.close(); ok(r.trim()); }));
}

function ouvrirNavigateur(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', `"${url}"`]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: true, shell: false }); c.on('error', () => {}); c.unref(); } catch { /* ignoré */ }
  console.log(`  Navigateur : ${url}`);
}

async function appel(base, chemin, corps, jetonPoste) {
  const r = await fetch(base + chemin, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...corps, jeton: jetonPoste }), signal: AbortSignal.timeout(5000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.erreur || `Erreur ${r.status}`); e.statut = r.status; throw e; }
  return j;
}

async function attendrePC(memorise) {
  for (;;) {
    const base = await trouverPC(memorise);
    if (base) return base;
    console.log('\n  Poste de commandement introuvable. Verifiez : Wi-Fi du CARE, poste de commandement demarre.');
    const r = await demander('  Entree pour reessayer, ou tapez son adresse (ex. 192.168.8.10) : ');
    if (r) { const b = /^https?:\/\//.test(r) ? r : `http://${r}${r.includes(':') ? '' : `:${PORT}`}`; if (await joignable(b)) return b; console.log('  Adresse injoignable.'); }
  }
}

async function enroler(base, typeAttendu) {
  for (;;) {
    console.log('\n  Cette cle n\'est pas encore enrolee.');
    console.log(`  Sur le poste de commandement : menu "Postes du CARE" > Enroler une nouvelle cle${typeAttendu ? ' (type "Poste de commandement de secours")' : ''}.`);
    const code = await demander('  Code d\'enrolement (6 chiffres) : ');
    try {
      const r = await appel(base, '/api/postes/enrolement', { code });
      if (typeAttendu && r.type !== typeAttendu) { console.log('  Ce code n\'est pas un code de poste de commandement de secours.'); continue; }
      console.log(`  Cle enrolee : ${r.nom}.`);
      return r;
    } catch (e) { console.log(`  ${e.message}`); }
  }
}

module.exports = { trouverPC, attendrePC, joignable, demander, ouvrirNavigateur, appel, enroler, PORT };
