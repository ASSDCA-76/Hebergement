// Gestion du lot hébergement : inventaire, contrôle au départ, consommation, retour, réassort.
'use strict';
const { iso, maintenant, ajouterMinutes } = require('../outils');
const { mainCourante, auditer, signaler } = require('./socle');
const { erreur, charger } = require('./demandes');

const CATEGORIES = {
  couchage: 'Couchage', hygiene: 'Hygiène', restauration: 'Restauration', informatique: 'Informatique et suivi',
  signaletique: 'Signalétique', electrique: 'Électrique', suivi: 'Bracelets et fiches papier',
};
// Articles réutilisables à nettoyer au retour (LOT-06).
const A_NETTOYER = ['couchage', 'restauration', 'signaletique'];

function etatArticle(a, jour = iso().slice(0, 10)) {
  if (a.etat === 'hs') return { code: 'hs', libelle: 'Hors service', exclu: true };
  if (a.peremption && a.peremption < jour) return { code: 'perime', libelle: 'Périmé', exclu: true };
  return { code: 'ok', libelle: 'Bon état', exclu: false };
}

// LOT-04 : alertes de péremption à 60 jours (paramétrable) et contrôles périodiques.
function alertes(db, lotId = null) {
  const jour = iso().slice(0, 10);
  const limite = iso(ajouterMinutes(maintenant(), db.paramNum('alerte_peremption_jours') * 1440)).slice(0, 10);
  const filtre = lotId ? 'AND lot_id = ?' : '';
  const p = lotId ? [lotId] : [];
  return {
    perimes: db.all(`SELECT * FROM articles WHERE peremption IS NOT NULL AND peremption < ? ${filtre} ORDER BY peremption`, jour, ...p),
    bientot: db.all(`SELECT * FROM articles WHERE peremption IS NOT NULL AND peremption >= ? AND peremption <= ? ${filtre} ORDER BY peremption`, jour, limite, ...p),
    hs: db.all(`SELECT * FROM articles WHERE etat = 'hs' ${filtre}`, ...p),
    controles: db.all(`SELECT * FROM articles WHERE prochain_controle IS NOT NULL AND prochain_controle <= ? ${filtre} ORDER BY prochain_controle`, limite, ...p),
  };
}

function ouvrirControle(db, u, { demandeId = null, lotId, type }) {
  const lot = db.get('SELECT * FROM lots WHERE id = ?', Number(lotId));
  if (!lot) erreur('Lot introuvable.');
  const existant = db.get('SELECT * FROM controles WHERE lot_id = ? AND type = ? AND valide_le IS NULL AND (demande_id IS ? OR demande_id = ?)', lot.id, type, demandeId, demandeId);
  if (existant) return existant;
  const r = db.run('INSERT INTO controles (demande_id, lot_id, type, utilisateur_id, ouvert_le) VALUES (?,?,?,?,?)', demandeId, lot.id, type, u.id, iso());
  const cid = Number(r.lastInsertRowid);
  const articles = db.all('SELECT * FROM articles WHERE lot_id = ? ORDER BY contenant, designation', lot.id);
  for (const a of articles) {
    if (type === 'retour' && demandeId) {
      const dep = quantitePartie(db, demandeId, a.id);
      if (!dep) { // article resté au local : rien à recompter
        db.run(`INSERT INTO controle_lignes (controle_id, article_id, quantite_attendue, quantite_constatee, exclu, motif_exclusion, verifie)
                VALUES (?,?,0,0,1,'Resté au local',1)`, cid, a.id);
        continue;
      }
      const attendu = Math.max(0, dep - consommeNet(db, demandeId, a.id));
      db.run('INSERT INTO controle_lignes (controle_id, article_id, quantite_attendue) VALUES (?,?,?)', cid, a.id, attendu);
      continue;
    }
    const e = etatArticle(a);
    const exclu = type === 'depart' && e.exclu ? 1 : 0;
    db.run('INSERT INTO controle_lignes (controle_id, article_id, quantite_attendue, exclu, motif_exclusion) VALUES (?,?,?,?,?)',
      cid, a.id, a.quantite, exclu, exclu ? e.libelle : null);
  }
  return db.get('SELECT * FROM controles WHERE id = ?', cid);
}

function lignes(db, controleId) {
  return db.all(`SELECT l.*, a.designation, a.categorie, a.contenant, a.code_malle, a.emplacement, a.peremption, a.dotation
                 FROM controle_lignes l JOIN articles a ON a.id = l.article_id WHERE l.controle_id = ? ORDER BY a.contenant, a.designation`, controleId);
}

function verifierLigne(db, controleId, ligneId, quantite) {
  const c = db.get('SELECT * FROM controles WHERE id = ?', controleId);
  if (!c || c.valide_le) erreur('Ce contrôle est clos.');
  const q = Number(quantite);
  if (!Number.isInteger(q) || q < 0) erreur('Quantité invalide.');
  db.run('UPDATE controle_lignes SET quantite_constatee = ?, verifie = 1 WHERE id = ? AND controle_id = ? AND exclu = 0', q, Number(ligneId), controleId);
}

// LOT-02 : lecture du code d'une malle — toutes ses lignes sont pointées conformes.
function scannerMalle(db, controleId, code) {
  const c = db.get('SELECT * FROM controles WHERE id = ?', controleId);
  if (!c || c.valide_le) erreur('Ce contrôle est clos.');
  const r = db.run(`UPDATE controle_lignes SET quantite_constatee = quantite_attendue, verifie = 1
                    WHERE controle_id = ? AND exclu = 0 AND article_id IN (SELECT id FROM articles WHERE code_malle = ?)`, controleId, String(code).trim());
  if (!r.changes) erreur(`Aucun article ne correspond au code « ${code} ».`);
  return r.changes;
}

function validerDepart(db, u, controleId) {
  const c = db.get('SELECT * FROM controles WHERE id = ?', controleId);
  if (!c || c.type !== 'depart') erreur('Contrôle introuvable.');
  if (c.valide_le) return c;
  const reste = db.get('SELECT COUNT(*) n FROM controle_lignes WHERE controle_id = ? AND exclu = 0 AND verifie = 0', c.id).n;
  if (reste) erreur(`Le départ ne peut être validé : ${reste} ligne(s) restent à contrôler.`);
  const d = charger(db, c.demande_id);
  const exclus = db.get('SELECT COUNT(*) n FROM controle_lignes WHERE controle_id = ? AND exclu = 1', c.id).n;
  const ecarts = db.get('SELECT COUNT(*) n FROM controle_lignes WHERE controle_id = ? AND exclu = 0 AND quantite_constatee < quantite_attendue', c.id).n;
  db.transaction(() => {
    db.run('UPDATE controles SET valide_le = ?, utilisateur_id = ? WHERE id = ?', iso(), u.id, c.id);
    // Le stock est recalé sur la quantité réellement constatée au départ.
    db.run(`UPDATE articles SET quantite = (SELECT quantite_constatee FROM controle_lignes l WHERE l.controle_id = ? AND l.article_id = articles.id)
            WHERE id IN (SELECT article_id FROM controle_lignes WHERE controle_id = ? AND exclu = 0)`, c.id, c.id);
    db.run("UPDATE demandes SET depart_le = ?, statut = CASE WHEN statut = 'acceptee' THEN 'engagee' ELSE statut END WHERE id = ?", iso(), d.id);
    // LOT-07 : l'état du lot met à jour la disponibilité affichée aux mairies (pas en exercice).
    if (!d.exercice) db.run("UPDATE lots SET statut = 'engage' WHERE id = ?", c.lot_id);
  });
  mainCourante(db, d.id, `Contrôle au départ validé par ${u.nom}. ${exclus} article(s) exclu(s) (périmés ou hors service), ${ecarts} écart(s) de quantité. Départ du lot.`, { auteurId: u.id, categorie: 'lot' });
  auditer(db, { utilisateurId: u.id, action: 'depart_lot', cible: d.reference });
  return db.get('SELECT * FROM controles WHERE id = ?', c.id);
}

function consommer(db, u, demandeId, articleId, quantite, motif, impliqueId = null) {
  const q = Number(quantite);
  if (!Number.isInteger(q) || q === 0) erreur('Quantité invalide.');
  db.run('INSERT INTO consommations (demande_id, article_id, quantite, motif, implique_id, utilisateur_id, horodatage) VALUES (?,?,?,?,?,?,?)',
    demandeId, Number(articleId), q, motif || null, impliqueId, u.id, iso());
  signaler(demandeId, 'lot');
}

function articleParCategorie(db, demandeId, categorie, motCle) {
  const d = charger(db, demandeId);
  if (!d.lot_id) return null;
  return db.get(`SELECT * FROM articles WHERE lot_id = ? AND categorie = ? AND designation LIKE ? ORDER BY id LIMIT 1`, d.lot_id, categorie, `%${motCle}%`);
}

function bilanConsommation(db, demandeId) {
  return db.all(`SELECT a.designation, a.categorie, SUM(c.quantite) quantite FROM consommations c JOIN articles a ON a.id = c.article_id
                 WHERE c.demande_id = ? GROUP BY a.id ORDER BY a.categorie, a.designation`, demandeId);
}

// LOT-06 : inventaire contradictoire, liste de nettoyage, bon de réassort.
function validerRetour(db, u, controleId) {
  const c = db.get('SELECT * FROM controles WHERE id = ?', controleId);
  if (!c || c.type !== 'retour') erreur('Contrôle introuvable.');
  const reste = db.get('SELECT COUNT(*) n FROM controle_lignes WHERE controle_id = ? AND verifie = 0', c.id).n;
  if (reste) erreur(`Inventaire de retour incomplet : ${reste} ligne(s) restent à compter.`);
  db.transaction(() => {
    for (const l of lignes(db, c.id)) {
      if (l.exclu) continue;
      // Stock = ce qui est resté au local + ce qui est revenu.
      const a = db.get('SELECT * FROM articles WHERE id = ?', l.article_id);
      const parti = c.demande_id ? quantitePartie(db, c.demande_id, a.id) : a.quantite;
      db.run('UPDATE articles SET quantite = ? WHERE id = ?', Math.max(0, a.quantite - parti + l.quantite_constatee), a.id);
    }
    db.run('UPDATE controles SET valide_le = ?, utilisateur_id = ? WHERE id = ?', iso(), u.id, c.id);
    db.run("UPDATE lots SET statut = 'reconditionnement' WHERE id = ?", c.lot_id);
  });
  if (c.demande_id) mainCourante(db, c.demande_id, `Inventaire de retour validé par ${u.nom}. Lot en reconditionnement.`, { auteurId: u.id, categorie: 'lot' });
  return documentsRetour(db, c.id);
}
function quantitePartie(db, demandeId, articleId) {
  const r = db.get(`SELECT l.quantite_constatee q FROM controle_lignes l JOIN controles c ON c.id = l.controle_id
                    WHERE c.demande_id = ? AND c.type = 'depart' AND c.valide_le IS NOT NULL AND l.article_id = ? AND l.exclu = 0`, demandeId, articleId);
  return r ? r.q : 0;
}
function consommeNet(db, demandeId, articleId) {
  if (!demandeId) return 0;
  return db.get('SELECT COALESCE(SUM(quantite),0) s FROM consommations WHERE demande_id = ? AND article_id = ?', demandeId, articleId).s;
}

function documentsRetour(db, controleId) {
  const c = db.get('SELECT * FROM controles WHERE id = ?', controleId);
  const ls = lignes(db, controleId);
  const inventaire = ls.map((l) => ({ ...l, ecart: (l.quantite_constatee ?? 0) - l.quantite_attendue }));
  const nettoyage = ls.filter((l) => A_NETTOYER.includes(l.categorie) && (l.quantite_constatee || 0) > 0);
  return { controle: c, inventaire, nettoyage, reassort: bonReassort(db, c.lot_id) };
}

function bonReassort(db, lotId) {
  const jour = iso().slice(0, 10);
  return db.all(`SELECT *, (dotation - quantite) manque FROM articles WHERE lot_id = ?
                 AND (quantite < dotation OR etat = 'hs' OR (peremption IS NOT NULL AND peremption < ?)) ORDER BY categorie, designation`, lotId, jour);
}

function reassortEffectue(db, u, lotId) {
  db.run("UPDATE articles SET quantite = dotation WHERE lot_id = ? AND quantite < dotation", Number(lotId));
  db.run("UPDATE lots SET statut = 'disponible' WHERE id = ?", Number(lotId));
  auditer(db, { utilisateurId: u.id, action: 'reassort', cible: `lot ${lotId}` });
}

module.exports = {
  CATEGORIES, etatArticle, alertes, ouvrirControle, lignes, verifierLigne, scannerMalle, validerDepart,
  consommer, articleParCategorie, bilanConsommation, validerRetour, documentsRetour, bonReassort, reassortEffectue,
};
