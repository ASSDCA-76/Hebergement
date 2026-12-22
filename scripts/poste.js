// Clé de poste (accueil, poste de secours, second écran…) : retrouve le poste de commandement sur le
// réseau local, ouvre le navigateur sur la bonne page et signale sa présence. Fenêtre à laisser ouverte.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const t = require('./terrain');

const FICHIER = path.join(__dirname, '..', 'data', 'poste.json');
const lire = () => { try { return JSON.parse(fs.readFileSync(FICHIER, 'utf8')); } catch { return null; } };
const ecrire = (o) => { fs.mkdirSync(path.dirname(FICHIER), { recursive: true }); fs.writeFileSync(FICHIER, JSON.stringify(o, null, 2)); };

async function ouvrir(base, poste) {
  const { url } = await t.appel(base, '/api/postes/ticket', {}, poste.jeton);
  t.ouvrirNavigateur(base + url);
}

(async () => {
  console.log('\n  ASSDCA - HEBERGEMENT D\'URGENCE - POSTE DU CARE\n');
  let poste = lire();
  let base = await t.attendrePC(poste && poste.serveur);
  if (!poste) { poste = await t.enroler(base); }
  try { await t.appel(base, '/api/postes/presence', {}, poste.jeton); } catch (e) {
    if (e.statut === 403) { console.log(`  ${e.message}`); poste = await t.enroler(base); } else throw e;
  }
  poste.serveur = base; ecrire(poste);
  console.log(`\n  Poste : ${poste.nom} - relie au poste de commandement ${base}`);
  await ouvrir(base, poste);
  console.log('  Laissez cette fenetre ouverte (elle surveille la liaison). Pour arreter : Ctrl + C.\n');

  let echecs = 0;
  setInterval(async () => {
    try {
      await t.appel(base, '/api/postes/presence', {}, poste.jeton);
      if (echecs >= 3) console.log(`  ${new Date().toLocaleTimeString('fr-FR')} Liaison retablie.`);
      echecs = 0;
    } catch (e) {
      if (e.statut === 403) { console.log(`  ${e.message} Relancez DEMARRER pour enroler la cle.`); process.exit(1); }
      echecs++;
      if (echecs === 3) console.log(`  ${new Date().toLocaleTimeString('fr-FR')} LIAISON PERDUE avec le poste de commandement. Recherche...`);
      if (echecs >= 3) {
        const nouveau = await t.trouverPC(null, { silencieux: true });
        if (nouveau && nouveau !== base) {
          console.log(`  Nouveau poste de commandement trouve : ${nouveau} (reprise par le poste de secours ?)`);
          base = nouveau; poste.serveur = base; ecrire(poste); echecs = 0;
          try { await t.appel(base, '/api/postes/presence', {}, poste.jeton); await ouvrir(base, poste); }
          catch (err) { console.log(`  ${err.message}`); }
        }
      }
    }
  }, 10000);
})().catch((e) => { console.error(`  Erreur : ${e.message}`); process.exitCode = 1; });
