// Pilotage du centre : points de situation, fiches réflexes, clôture, bilan, effacement des données.
'use strict';
const { iso, minutesDepuis, json, ajouterMinutes, maintenant } = require('../outils');
const { mainCourante, notifier, auditer, signaler, BESOINS } = require('./socle');
const { erreur, charger, effectifs, notifierMairie } = require('./demandes');
const imp = require('./impliques');
const lotSvc = require('./lot');

// CEN-05 : point de situation généré à partir des données, sans aucune donnée nominative.
function genererPointSituation(db, u, demandeId, { transmettre = true, commentaire = '' } = {}) {
  const d = charger(db, demandeId);
  const c = imp.compteurs(db, d.id);
  const besoins = {};
  for (const i of db.all("SELECT besoins FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND statut IN ('enregistre','present')", d.id)) {
    for (const b of json(i.besoins)) besoins[BESOINS[b]] = (besoins[BESOINS[b]] || 0) + 1;
  }
  const libres = imp.couchagesLibres(db, d.id).length;
  const total = db.get('SELECT COUNT(*) n FROM couchages WHERE demande_id = ?', d.id).n;
  const contenu = {
    reference: d.reference,
    heure: iso(),
    effectifs: { presents: c.presents, sortis: c.sortis, orientes: c.orientes, partis: c.partis, nonRetrouves: c.nonRetrouves, total: c.total },
    foyers: c.foyers, mineurs: c.mineurs, personnesBesoins: c.besoins, animaux: c.animaux,
    besoins,
    couchages: { occupes: total - libres, libres, total },
    benevoles: effectifs(db, d.id),
    demandesOuvertes: db.get("SELECT COUNT(*) n FROM requetes WHERE demande_id = ? AND statut != 'fait'", d.id).n,
    sansSolution: imp.sansSolution(db, d.id),
    consommation: lotSvc.bilanConsommation(db, d.id),
    commentaire: commentaire || null,
  };
  const r = db.run('INSERT INTO points_situation (demande_id, genere_le, auteur_id, contenu, transmis_le) VALUES (?,?,?,?,?)',
    d.id, iso(), u.id, JSON.stringify(contenu), transmettre ? iso() : null);
  mainCourante(db, d.id, `Point de situation n° ${db.get('SELECT COUNT(*) n FROM points_situation WHERE demande_id = ?', d.id).n} : ${c.presents} présent(s), ${c.foyers} foyer(s), ${libres} couchage(s) libre(s).${transmettre ? ' Transmis à la mairie.' : ''}`, { auteurId: u.id, categorie: 'point' });
  if (transmettre) notifierMairie(db, d, `ASSDCA — nouveau point de situation (${d.reference}) : ${c.presents} personne(s) hébergée(s). Détail dans votre espace.`);
  signaler(d.id, 'point');
  return Number(r.lastInsertRowid);
}

function fichesAvecEtat(db, demandeId) {
  const coches = db.all(`SELECT e.*, u.nom FROM fiches_execution e LEFT JOIN utilisateurs u ON u.id = e.coche_par WHERE demande_id = ?`, demandeId);
  return db.all('SELECT * FROM fiches_reflexes ORDER BY id').map((f) => {
    const items = json(f.items).map((libelle, k) => {
      const c = coches.find((x) => x.fiche_id === f.id && x.item === k);
      return { libelle, k, coche: !!c, par: c && c.nom, le: c && c.coche_le };
    });
    return { ...f, items, faits: items.filter((x) => x.coche).length };
  });
}
function cocher(db, u, demandeId, ficheId, item, valeur) {
  const f = db.get('SELECT * FROM fiches_reflexes WHERE id = ?', Number(ficheId));
  if (!f) erreur('Fiche réflexe introuvable.');
  const libelle = json(f.items)[Number(item)];
  if (valeur) {
    db.run('INSERT OR IGNORE INTO fiches_execution (demande_id, fiche_id, item, coche_par, coche_le) VALUES (?,?,?,?,?)', demandeId, f.id, Number(item), u.id, iso());
    mainCourante(db, demandeId, `Fiche « ${f.titre} » : ${libelle} — fait.`, { auteurId: u.id, categorie: 'fiche' });
  } else {
    db.run('DELETE FROM fiches_execution WHERE demande_id = ? AND fiche_id = ? AND item = ?', demandeId, f.id, Number(item));
    mainCourante(db, demandeId, `Fiche « ${f.titre} » : ${libelle} — décoché.`, { auteurId: u.id, categorie: 'fiche' });
  }
}

// CLO : clôture après régularisation de tous les impliqués (DEP-07) et restitution du site.
function cloturer(db, u, demandeId, { etatDesLieux = '' } = {}) {
  const d = charger(db, demandeId);
  if (d.statut !== 'levee') erreur('La clôture suppose une décision de levée par l’autorité requérante.');
  const restants = imp.aRegulariser(db, d.id);
  if (restants.length) erreur(`${restants.length} impliqué(s) encore présent(s), sorti(s) temporairement ou non retrouvé(s) : régularisez-les avant la clôture.`);
  const fermeture = db.get("SELECT id, items FROM fiches_reflexes WHERE code = 'fermeture'");
  if (fermeture) {
    const n = json(fermeture.items).length;
    const faits = db.get('SELECT COUNT(*) n FROM fiches_execution WHERE demande_id = ? AND fiche_id = ?', d.id, fermeture.id).n;
    if (faits < n) erreur(`La fiche réflexe de fermeture n’est pas terminée (${faits}/${n}).`);
  }
  db.transaction(() => {
    db.run("UPDATE demandes SET statut = 'cloturee', cloturee_le = ? WHERE id = ?", iso(), d.id);
    // Effacement immédiat des besoins particuliers et du registre des proches (section 7.5, tableau des données).
    db.run("UPDATE impliques SET besoins = '[]' WHERE demande_id = ?", d.id);
    db.run('DELETE FROM registre_proches WHERE demande_id = ?', d.id);
  });
  mainCourante(db, d.id, `Dispositif clôturé par ${u.nom}. ${etatDesLieux ? `État des lieux : ${etatDesLieux}` : ''}`.trim(), { auteurId: u.id, categorie: 'cloture' });
  notifierMairie(db, d, `ASSDCA — le dispositif ${d.reference} est clôturé. Le bilan sera disponible dans votre espace.`);
  auditer(db, { utilisateurId: u.id, action: 'cloture', cible: d.reference });
}

// CLO-03 : bilan — chronologie, effectifs, heures de bénévolat, matériel consommé.
function bilan(db, demandeId) {
  const d = charger(db, demandeId);
  const fin = d.cloturee_le || d.levee_le || iso();
  const presents = db.all("SELECT m.*, u.nom FROM mobilisations m JOIN utilisateurs u ON u.id = m.utilisateur_id WHERE demande_id = ? AND reponse = 'disponible'", d.id);
  const heures = presents.reduce((s, m) => s + Math.max(0, (new Date(fin) - new Date(m.repondu_le)) / 3600000), 0);
  const c = imp.compteurs(db, d.id);
  const sorties = db.all("SELECT COALESCE(solution_sortie,'—') solution, COUNT(*) n FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND statut = 'parti' GROUP BY 1", d.id);
  return {
    demande: d, compteurs: c, benevoles: presents.length, heuresBenevolat: Math.round(heures * 10) / 10,
    consommation: lotSvc.bilanConsommation(db, d.id), sorties,
    pointsSituation: db.get('SELECT COUNT(*) n FROM points_situation WHERE demande_id = ?', d.id).n,
    pointages: db.all('SELECT * FROM pointages WHERE demande_id = ? AND clos_le IS NOT NULL', d.id),
    mainCourante: db.all('SELECT * FROM main_courante WHERE demande_id = ? ORDER BY horodatage', d.id),
  };
}

// CLO-04 : effacement / anonymisation à l'échéance (durée paramétrable, à valider par le DPO).
function purgerDonnees(db) {
  const jours = db.paramNum('conservation_jours');
  const aPurger = db.all("SELECT * FROM demandes WHERE statut = 'cloturee' AND donnees_purgees_le IS NULL");
  let n = 0;
  for (const d of aPurger) {
    if (minutesDepuis(d.cloturee_le) < jours * 1440) continue;
    db.transaction(() => {
      // Le suivi après départ (accord) est conservé 30 jours au plus — couvert par la même échéance.
      db.run(`UPDATE impliques SET nom = NULL, prenom = NULL, adresse = NULL, telephone = NULL, personne_a_prevenir = NULL,
              notes = NULL, destination = NULL, orientation_destination = NULL, uid_client = NULL WHERE demande_id = ?`, d.id);
      db.run("UPDATE mouvements SET details = '[anonymisé]' WHERE implique_id IN (SELECT id FROM impliques WHERE demande_id = ?)", d.id);
      db.run("UPDATE requetes SET objet = '[anonymisé]' WHERE demande_id = ?", d.id);
      db.run('UPDATE demandes SET donnees_purgees_le = ? WHERE id = ?', iso(), d.id);
    });
    auditer(db, { action: 'purge_donnees', cible: d.reference });
    n++;
  }
  return n;
}

// Rappels périodiques : point de situation et pointage général à heures fixes.
function rappelsPeriodiques(db) {
  const actives = db.all("SELECT * FROM demandes WHERE statut = 'operationnelle' AND chef_dispositif_id IS NOT NULL");
  for (const d of actives) {
    const dernier = db.get('SELECT genere_le FROM points_situation WHERE demande_id = ? ORDER BY id DESC LIMIT 1', d.id);
    const ref = dernier ? dernier.genere_le : d.operationnelle_le;
    const cle = `rappel_ps_${d.id}`;
    const deja = db.get('SELECT valeur FROM parametres WHERE cle = ?', cle);
    if (minutesDepuis(ref) >= db.paramNum('intervalle_point_situation_h') * 60 && (!deja || deja.valeur !== ref)) {
      db.run('INSERT OR REPLACE INTO parametres (cle, valeur) VALUES (?,?)', cle, ref);
      const chef = db.get('SELECT * FROM utilisateurs WHERE id = ?', d.chef_dispositif_id);
      notifier(db, { canal: 'push', utilisateur: chef, demandeId: d.id, message: `Point de situation à établir (${d.reference}).` });
    }
  }
}

module.exports = { genererPointSituation, fichesAvecEtat, cocher, cloturer, bilan, purgerDonnees, rappelsPeriodiques };
