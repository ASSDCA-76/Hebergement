// Poste de commandement de secours : copie la base du poste de commandement toutes les 15 secondes.
// En cas de panne du poste de commandement, taper REPRISE : ce PC devient le poste de commandement.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const t = require('./terrain');

const DATA = path.join(__dirname, '..', 'data');
const FICHIER = path.join(DATA, 'secours.json');
const REPLIQUE = path.join(DATA, 'replique.db');
const BASE = path.join(DATA, 'hebergement.db');
const lire = () => { try { return JSON.parse(fs.readFileSync(FICHIER, 'utf8')); } catch { return null; } };
const ecrire = (o) => { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(FICHIER, JSON.stringify(o, null, 2)); };
const h = () => new Date().toLocaleTimeString('fr-FR');

async function copier(base, jeton) {
  const r = await fetch(`${base}/api/replication`, { headers: { 'X-Jeton-Poste': jeton }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); const e = new Error(j.erreur || `Erreur ${r.status}`); e.statut = r.status; throw e; }
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.subarray(0, 15).toString() !== 'SQLite format 3') throw new Error('Copie invalide');
  fs.writeFileSync(`${REPLIQUE}.tmp`, buf);
  fs.renameSync(`${REPLIQUE}.tmp`, REPLIQUE);
  return buf.length;
}

function reprendre() {
  if (!fs.existsSync(REPLIQUE)) { console.log('  Aucune copie disponible : reprise impossible.'); return false; }
  for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(BASE + ext)) fs.renameSync(BASE + ext, `${BASE}.avant-reprise-${Date.now()}${ext}`);
  fs.copyFileSync(REPLIQUE, BASE);
  const s = lire(); fs.renameSync(FICHIER, path.join(DATA, 'secours-utilise.json'));
  console.log(`\n  REPRISE : ce PC devient le poste de commandement (copie de ${s && s.derniere_copie ? s.derniere_copie : 'derniere copie'}).`);
  console.log('  Les cles de poste vont le retrouver seules. Les personnes devront se reconnecter.\n');
  const enfant = spawn(process.execPath, [...process.execArgv, path.join(__dirname, '..', 'server.js'), '--internet'], { stdio: 'inherit' });
  enfant.on('exit', (c) => process.exit(c || 0));
  return true;
}

(async () => {
  console.log('\n  ASSDCA - HEBERGEMENT D\'URGENCE - POSTE DE COMMANDEMENT DE SECOURS\n');
  let s = lire();
  let base = await t.attendrePC(s && s.serveur);
  if (!s) { const r = await t.enroler(base, 'pc_secours'); s = { jeton: r.jeton, nom: r.nom }; }
  s.serveur = base; ecrire(s);
  console.log(`  Relie au poste de commandement ${base}. Copie de la base toutes les 15 secondes.`);
  console.log('  >>> En cas de PANNE du poste de commandement : tapez REPRISE puis Entree. <<<\n');

  let repris = false, echecs = 0;
  const cycle = async () => {
    if (repris) return;
    try {
      const n = await copier(base, s.jeton);
      s.derniere_copie = h(); ecrire(s);
      if (echecs) console.log(`  ${h()} Liaison retablie.`);
      echecs = 0;
      process.stdout.write(`\r  Derniere copie : ${s.derniere_copie} (${Math.round(n / 1024)} Ko)      `);
    } catch (e) {
      if (e.statut === 403) { console.log(`\n  ${e.message}`); process.exit(1); }
      echecs++;
      if (echecs === 2) console.log(`\n  ${h()} POSTE DE COMMANDEMENT INJOIGNABLE. Derniere copie : ${s.derniere_copie || 'aucune'}. Tapez REPRISE pour prendre la main.`);
      const nouveau = await t.trouverPC(null, { silencieux: true });
      if (nouveau && nouveau !== base) { base = nouveau; s.serveur = base; ecrire(s); }
    }
  };
  await cycle();
  const minuteur = setInterval(cycle, 15000);

  const rl = require('node:readline').createInterface({ input: process.stdin });
  rl.on('line', async (l) => {
    if (l.trim().toUpperCase() !== 'REPRISE' || repris) return;
    if (await t.joignable(base)) {
      const c = await t.demander('\n  Le poste de commandement repond encore ! Deux serveurs en meme temps = donnees divergentes. Confirmer quand meme (OUI) ? ');
      if (c.toUpperCase() !== 'OUI') { console.log('  Reprise annulee.'); return; }
    }
    clearInterval(minuteur); rl.close();
    try { await copier(base, s.jeton); s.derniere_copie = h(); } catch { /* on reprend sur la derniere copie */ }
    repris = true;
    if (!reprendre()) process.exit(1);
  });
})().catch((e) => { console.error(`  Erreur : ${e.message}`); process.exitCode = 1; });
