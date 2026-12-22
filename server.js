// Point d'entrée : base de données, tâches périodiques (escalade, relances, retours, purge), serveur HTTP.
'use strict';
const path = require('node:path');
const { ouvrir } = require('./src/db');
const init = require('./src/donnees-initiales');
const { creerApp } = require('./src/app');
const dem = require('./src/services/demandes');
const imp = require('./src/services/impliques');
const centre = require('./src/services/centre');
const acces = require('./src/acces-internet');
const reseauLocal = require('./src/reseau-local');

const demo = process.env.MODE_DEMO === '1' || process.argv.includes('--demo');
const fichier = process.env.BASE_DONNEES || path.join(__dirname, 'data', demo ? 'demo.db' : 'hebergement.db');
const db = ouvrir(fichier);
init.initialiser(db);
if (demo) init.demonstration(db);
if (!db.get('SELECT COUNT(*) n FROM utilisateurs').n) {
  console.warn('  Premiere utilisation : creez le compte administrateur sur http://localhost:' + (process.env.PORT || 8091));
}

// Tâches de fond, toutes les 20 secondes.
function tachesDeFond() {
  try {
    for (const d of db.all("SELECT * FROM demandes WHERE statut = 'transmise'")) dem.escalader(db, d);   // MOB-02
    dem.relancerBenevoles(db);                                                                      // MOB-06
    imp.verifierRetours(db);                                                                        // MVT-02
    centre.rappelsPeriodiques(db);                                                                  // CEN-05
    centre.purgerDonnees(db);                                                                       // CLO-04
  } catch (e) { console.error('Tâche de fond :', e); }
}
setInterval(tachesDeFond, 20000).unref();

const app = creerApp({ db, demo });
const port = Number(process.env.PORT) || 8091;
process.env.PORT = String(port);
app.listen(port, () => {
  console.log(`\n  ASSDCA - Hebergement d'urgence${demo ? '  (DEMONSTRATION, donnees fictives)' : ''}\n  Sur ce PC : http://localhost:${port}\n  Laissez cette fenetre ouverte. Pour arreter : Ctrl + C.\n`);
  if (process.argv.includes('--internet') && !demo) acces.demarrer(db, { base: __dirname, port });
  if (!demo) acces.maintenirEveil();
  if (!demo) reseauLocal.demarrerAnnonce({ port, journal: (m) => console.log(`  ${m}`) });
  if (!demo) console.log(`  Reseau local (postes du CARE, telephones) : http://${acces.ipLocale()}:${port}\n`);
});
