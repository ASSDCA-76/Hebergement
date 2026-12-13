// Suivi des impliqués : enregistrement, foyers, couchages, mouvements, pointages, demandes, proches, départs.
'use strict';
const { iso, maintenant, minutesDepuis, json } = require('../outils');
const { mainCourante, notifier, alerter, auditer, signaler, STATUTS_IMPLIQUE, BESOINS } = require('./socle');
const { erreur, charger } = require('./demandes');
const lotSvc = require('./lot');

const PRESENTS = Object.entries(STATUTS_IMPLIQUE).filter(([, v]) => v.present).map(([k]) => k);
const ACTIFS_CENTRE = ['enregistre', 'present', 'sorti_temporairement', 'non_retrouve'];

function mouvement(db, impliqueId, type, details, auteurId) {
  db.run('INSERT INTO mouvements (implique_id, type, details, auteur_id, horodatage) VALUES (?,?,?,?,?)',
    impliqueId, type, details || null, auteurId || null, iso());
  db.run('UPDATE impliques SET dernier_contact_le = ? WHERE id = ?', iso(), impliqueId);
}

function nomAffiche(i) {
  if (!i) return '';
  if (i.sans_identite || (!i.nom && !i.prenom)) return `Bracelet ${i.bracelet || '?'}`;
  return [i.nom ? i.nom.toUpperCase() : '', i.prenom].filter(Boolean).join(' ');
}

function chargerImplique(db, id) {
  const i = db.get('SELECT * FROM impliques WHERE id = ?', Number(id));
  if (!i) erreur('Impliqué introuvable.');
  return i;
}
function parBracelet(db, demandeId, bracelet) {
  const b = String(bracelet || '').trim();
  return db.get('SELECT * FROM impliques WHERE demande_id = ? AND bracelet = ? AND fusionne_dans IS NULL', demandeId, b);
}

function compteurs(db, demandeId) {
  const liste = db.all('SELECT * FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL', demandeId);
  const parStatut = Object.fromEntries(Object.keys(STATUTS_IMPLIQUE).map((k) => [k, 0]));
  let mineurs = 0, besoins = 0, animaux = 0, incomplets = 0;
  const foyers = new Set();
  for (const i of liste) {
    parStatut[i.statut]++;
    if (PRESENTS.includes(i.statut)) {
      if (i.mineur) mineurs++;
      const b = json(i.besoins);
      if (b.length) besoins++;
      if (b.includes('animal')) animaux++;
      if (i.foyer_id) foyers.add(i.foyer_id);
      if (i.incomplet) incomplets++;
    }
  }
  const presents = PRESENTS.reduce((s, k) => s + parStatut[k], 0);
  return {
    parStatut, presents, sortis: parStatut.sorti_temporairement, orientes: parStatut.oriente, partis: parStatut.parti,
    nonRetrouves: parStatut.non_retrouve, attendus: parStatut.attendu,
    total: liste.length - parStatut.attendu, foyers: foyers.size, mineurs, besoins, animaux, incomplets,
  };
}

// ---------- Ouverture du centre ----------
function ouvrirCentre(db, u, demandeId, { familles = 20, adultes = 20, calme = 10 } = {}) {
  const d = charger(db, demandeId);
  if (db.get('SELECT COUNT(*) n FROM couchages WHERE demande_id = ?', d.id).n) erreur('Les couchages sont déjà installés.');
  const zones = { familles: ['F', familles], adultes: ['A', adultes], calme: ['C', calme] };
  db.transaction(() => {
    for (const [zone, [p, n]] of Object.entries(zones)) {
      for (let k = 1; k <= Number(n); k++) db.run('INSERT INTO couchages (demande_id, zone, numero) VALUES (?,?,?)', d.id, zone, `${p}${String(k).padStart(2, '0')}`);
    }
    if (!d.arrivee_le) db.run('UPDATE demandes SET arrivee_le = ? WHERE id = ?', iso(), d.id);
  });
  mainCourante(db, d.id, `Installation : ${familles} couchages familles, ${adultes} adultes, ${calme} en zone calme et accessible.`, { auteurId: u.id, categorie: 'centre' });
}

function declarerOperationnel(db, u, demandeId) {
  const d = charger(db, demandeId);
  if (d.operationnelle_le) return;
  db.run("UPDATE demandes SET operationnelle_le = ?, statut = CASE WHEN statut IN ('acceptee','engagee') THEN 'operationnelle' ELSE statut END, arrivee_le = COALESCE(arrivee_le, ?) WHERE id = ?", iso(), iso(), d.id);
  mainCourante(db, d.id, `Centre déclaré opérationnel par ${u.nom}.`, { auteurId: u.id, categorie: 'centre' });
  const dem = db.get('SELECT * FROM utilisateurs WHERE id = ?', d.demandeur_id);
  notifier(db, { canal: 'sms', utilisateur: dem, demandeId: d.id, message: `ASSDCA — le centre d’hébergement (${d.reference}) est opérationnel et peut accueillir la population.` });
}

function plan(db, demandeId) {
  return db.all(`SELECT c.*, i.id implique_id, i.nom, i.prenom, i.bracelet, i.sans_identite, i.foyer_id, i.statut
                 FROM couchages c LEFT JOIN impliques i ON i.couchage_id = c.id AND i.statut IN ('enregistre','present','sorti_temporairement','non_retrouve') AND i.fusionne_dans IS NULL
                 WHERE c.demande_id = ? ORDER BY c.zone, c.numero`, demandeId);
}
function couchagesLibres(db, demandeId, zone = null) {
  return plan(db, demandeId).filter((c) => !c.implique_id && (!zone || c.zone === zone));
}
function zoneConseillee(db, i) {
  const b = json(i.besoins);
  if (b.includes('pmr') || b.includes('fauteuil')) return 'calme';
  const taille = i.foyer_id ? db.get("SELECT COUNT(*) n FROM impliques WHERE foyer_id = ? AND fusionne_dans IS NULL AND statut NOT IN ('parti','oriente')", i.foyer_id).n : 1;
  return (i.mineur || taille > 1) ? 'familles' : 'adultes';
}

// ---------- Enregistrement ----------
function creerFoyer(db, demandeId, libelle) {
  const r = db.run('INSERT INTO foyers (demande_id, libelle) VALUES (?,?)', demandeId, libelle || 'Foyer');
  return Number(r.lastInsertRowid);
}

function normaliserBesoins(b) {
  const liste = Array.isArray(b) ? b : b ? [b] : [];
  return liste.filter((x) => BESOINS[x]); // ENR-06 : cases à cocher uniquement
}

function age(annee) { return annee ? maintenant().getFullYear() - Number(annee) : null; }

function enregistrer(db, u, demandeId, data) {
  const d = charger(db, demandeId);
  if (['cloturee', 'reorientee'].includes(d.statut)) erreur('Ce dispositif n’accepte plus d’enregistrement.');
  if (data.uid_client) {
    const deja = db.get('SELECT * FROM impliques WHERE uid_client = ?', data.uid_client);
    if (deja) return { implique: deja, doublons: [], dejaSynchronise: true };
  }
  const bracelet = String(data.bracelet || '').trim();
  if (!bracelet) erreur('Le numéro de bracelet est obligatoire.');
  if (parBracelet(db, d.id, bracelet)) erreur(`Le bracelet ${bracelet} est déjà attribué.`);
  const nom = (data.nom || '').trim() || null;
  const prenom = (data.prenom || '').trim() || null;
  const annee = data.annee_naissance ? Number(data.annee_naissance) : null;
  const a = age(annee);
  const mineur = data.mineur === '1' || data.mineur === true || data.mineur === 1 || (a !== null && a < 18) ? 1 : 0;
  const sansIdentite = (!nom && !prenom) || data.sans_identite ? 1 : 0;

  let foyerId = data.foyer_id ? Number(data.foyer_id) : null;
  if (!foyerId && data.foyer_bracelet) {
    const membre = parBracelet(db, d.id, data.foyer_bracelet);
    if (!membre) erreur(`Aucun impliqué ne porte le bracelet ${data.foyer_bracelet}.`);
    foyerId = membre.foyer_id || creerFoyerPour(db, membre);
  }
  if (!foyerId) foyerId = creerFoyer(db, d.id, nom ? `Foyer ${nom.toUpperCase()}` : `Foyer ${bracelet}`);

  let referent = data.adulte_referent_id ? Number(data.adulte_referent_id) : null;
  if (mineur && !referent) {
    const adulte = db.get("SELECT id FROM impliques WHERE foyer_id = ? AND mineur = 0 AND fusionne_dans IS NULL AND statut NOT IN ('parti','oriente') ORDER BY id LIMIT 1", foyerId);
    referent = adulte ? adulte.id : null;
  }
  const mna = mineur && !referent ? 1 : 0;
  const complet = sansIdentite || (nom && prenom && annee) ? 0 : 1;
  const besoins = normaliserBesoins(data.besoins);
  const t = data.horodatage_client && data.horodatage_client < iso() ? data.horodatage_client : iso();

  const r = db.run(`INSERT INTO impliques (demande_id, uid_client, bracelet, foyer_id, nom, prenom, annee_naissance, mineur, adulte_referent_id,
      adresse, telephone, personne_a_prevenir, statut, besoins, incomplet, sans_identite, accord_proches, accord_ccas, accord_suivi,
      information_remise, presence_confidentielle, mineur_non_accompagne, cree_le, dernier_contact_le)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'enregistre',?,?,?,?,?,?,?,?,?,?,?)`,
    d.id, data.uid_client || null, bracelet, foyerId, nom, prenom, annee, mineur, referent,
    data.adresse || null, data.telephone || null, data.personne_a_prevenir || null, JSON.stringify(besoins),
    data.rapide ? 1 : complet, sansIdentite, flag(data.accord_proches), flag(data.accord_ccas), flag(data.accord_suivi),
    flag(data.information_remise), flag(data.presence_confidentielle), mna, t, t);
  const id = Number(r.lastInsertRowid);
  mouvement(db, id, 'arrivee', `Enregistrement au guichet${data.hors_connexion ? ' (saisi hors connexion)' : ''}`, u.id);
  const i = chargerImplique(db, id);
  if (mna) signalerMNA(db, u, i);
  if (!mineur) { // un adulte rejoint son foyer : les mineurs déjà enregistrés retrouvent un référent
    const seuls = db.all('SELECT id, bracelet FROM impliques WHERE foyer_id = ? AND mineur = 1 AND adulte_referent_id IS NULL', foyerId);
    for (const m of seuls) {
      db.run('UPDATE impliques SET adulte_referent_id = ?, mineur_non_accompagne = 0 WHERE id = ?', id, m.id);
      mouvement(db, m.id, 'foyer', `Adulte référent : bracelet ${bracelet}`, u.id);
    }
  }
  signaler(d.id, 'implique');
  const doublons = nom && annee ? db.all(`SELECT * FROM impliques WHERE demande_id = ? AND id != ? AND fusionne_dans IS NULL
                     AND lower(nom) = lower(?) AND annee_naissance = ? AND coalesce(lower(prenom),'') = coalesce(lower(?),'')`, d.id, id, nom, annee, prenom) : [];
  return { implique: i, doublons };
}
const flag = (v) => (v === '1' || v === 1 || v === true || v === 'on' ? 1 : 0);
function creerFoyerPour(db, membre) {
  const f = creerFoyer(db, membre.demande_id, membre.nom ? `Foyer ${membre.nom.toUpperCase()}` : `Foyer ${membre.bracelet}`);
  db.run('UPDATE impliques SET foyer_id = ? WHERE id = ?', f, membre.id);
  return f;
}

function signalerMNA(db, u, i) {
  const d = charger(db, i.demande_id);
  mainCourante(db, d.id, `MINEUR NON ACCOMPAGNÉ — bracelet ${i.bracelet}. Fiche marquée, sortie bloquée. Appliquer la procédure de signalement.`, { auteurId: u.id, categorie: 'alerte' });
  const chef = d.chef_dispositif_id && db.get('SELECT * FROM utilisateurs WHERE id = ?', d.chef_dispositif_id);
  if (chef) alerter(db, chef, `Mineur non accompagné enregistré (bracelet ${i.bracelet}) — ${d.reference}.`, d.id);
}

const CHAMPS_FICHE = ['nom', 'prenom', 'annee_naissance', 'adresse', 'telephone', 'personne_a_prevenir', 'notes'];
function completer(db, u, id, data) {
  const i = chargerImplique(db, id);
  const maj = {};
  for (const c of CHAMPS_FICHE) if (c in data) maj[c] = (String(data[c] ?? '').trim() || null);
  if ('annee_naissance' in maj && maj.annee_naissance) maj.annee_naissance = Number(maj.annee_naissance);
  if ('besoins' in data || data.besoins_soumis) maj.besoins = JSON.stringify(normaliserBesoins(data.besoins));
  for (const c of ['accord_proches', 'accord_ccas', 'accord_suivi', 'information_remise', 'presence_confidentielle']) {
    if (data[`${c}_soumis`] || c in data) maj[c] = flag(data[c]);
  }
  const fusion = { ...i, ...maj };
  maj.sans_identite = !fusion.nom && !fusion.prenom ? 1 : 0;
  maj.incomplet = maj.sans_identite || (fusion.nom && fusion.prenom && fusion.annee_naissance) ? 0 : 1;
  const a = age(fusion.annee_naissance);
  if (a !== null) maj.mineur = a < 18 ? 1 : 0;
  const cles = Object.keys(maj);
  db.run(`UPDATE impliques SET ${cles.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...cles.map((k) => maj[k]), i.id);
  mouvement(db, i.id, 'fiche', `Fiche mise à jour (${cles.filter((k) => !['incomplet', 'sans_identite'].includes(k)).join(', ')})`, u.id);
  signaler(i.demande_id, 'implique');
  return chargerImplique(db, i.id);
}

function rattacherFoyer(db, u, id, braceletMembre) {
  const i = chargerImplique(db, id);
  const m = parBracelet(db, i.demande_id, braceletMembre);
  if (!m) erreur(`Aucun impliqué ne porte le bracelet ${braceletMembre}.`);
  const foyer = m.foyer_id || creerFoyerPour(db, m);
  db.run('UPDATE impliques SET foyer_id = ? WHERE id = ?', foyer, i.id);
  // Regroupement d'un foyer séparé : un mineur seul retrouve un adulte référent.
  if (i.mineur && !m.mineur) db.run('UPDATE impliques SET adulte_referent_id = ?, mineur_non_accompagne = 0 WHERE id = ?', m.id, i.id);
  if (!i.mineur && m.mineur && m.mineur_non_accompagne) db.run('UPDATE impliques SET adulte_referent_id = ?, mineur_non_accompagne = 0 WHERE id = ?', i.id, m.id);
  mouvement(db, i.id, 'foyer', `Rattaché au foyer du bracelet ${m.bracelet} (regroupement)`, u.id);
  mouvement(db, m.id, 'foyer', `Regroupement avec le bracelet ${i.bracelet}`, u.id);
  mainCourante(db, i.demande_id, `Regroupement familial : bracelets ${i.bracelet} et ${m.bracelet}.`, { auteurId: u.id });
}

function membresFoyer(db, foyerId) {
  return db.all("SELECT * FROM impliques WHERE foyer_id = ? AND fusionne_dans IS NULL ORDER BY mineur, id", foyerId);
}

// ENR-08 : fusion de doublons — la fiche conservée récupère l'historique.
function fusionner(db, u, garderId, fusionnerId) {
  const g = chargerImplique(db, garderId), f = chargerImplique(db, fusionnerId);
  if (g.demande_id !== f.demande_id || g.id === f.id) erreur('Fusion impossible.');
  db.transaction(() => {
    db.run('UPDATE mouvements SET implique_id = ? WHERE implique_id = ?', g.id, f.id);
    db.run('UPDATE requetes SET implique_id = ? WHERE implique_id = ?', g.id, f.id);
    db.run('UPDATE impliques SET fusionne_dans = ?, statut = ?, couchage_id = NULL WHERE id = ?', g.id, 'parti', f.id);
    if (!g.couchage_id && f.couchage_id) db.run('UPDATE impliques SET couchage_id = ? WHERE id = ?', f.couchage_id, g.id);
  });
  mouvement(db, g.id, 'fusion', `Fusion du doublon (bracelet ${f.bracelet} désactivé)`, u.id);
  auditer(db, { utilisateurId: u.id, action: 'fusion_doublon', cible: `${g.id}<-${f.id}` });
}

// ---------- Couchage et remises ----------
function attribuerCouchage(db, u, id, couchageId) {
  const i = chargerImplique(db, id);
  const c = db.get('SELECT * FROM couchages WHERE id = ? AND demande_id = ?', Number(couchageId), i.demande_id);
  if (!c) erreur('Couchage introuvable.');
  const occupant = db.get("SELECT id FROM impliques WHERE couchage_id = ? AND id != ? AND fusionne_dans IS NULL AND statut IN ('enregistre','present','sorti_temporairement','non_retrouve')", c.id, i.id);
  if (occupant) erreur(`Le couchage ${c.numero} est déjà occupé.`);
  const ancien = i.couchage_id && db.get('SELECT numero FROM couchages WHERE id = ?', i.couchage_id);
  db.run("UPDATE impliques SET couchage_id = ?, statut = CASE WHEN statut = 'enregistre' THEN 'present' ELSE statut END WHERE id = ?", c.id, i.id);
  mouvement(db, i.id, 'couchage', ancien ? `Changement de couchage : ${ancien.numero} → ${c.numero}` : `Couchage attribué : ${c.numero} (zone ${c.zone})`, u.id);
  signaler(i.demande_id, 'couchage');
}

function attribuerCouchageFoyer(db, u, foyerId) {
  const membres = membresFoyer(db, foyerId).filter((m) => ['enregistre', 'present'].includes(m.statut) && !m.couchage_id);
  if (!membres.length) return 0;
  const zone = zoneConseillee(db, membres[0]);
  const libres = couchagesLibres(db, membres[0].demande_id, zone);
  if (libres.length < membres.length) erreur(`Pas assez de couchages libres en zone ${zone} (${libres.length} pour ${membres.length}).`);
  membres.forEach((m, k) => attribuerCouchage(db, u, m.id, libres[k].id));
  return membres.length;
}

function remettreKit(db, u, id) {
  const i = chargerImplique(db, id);
  const art = lotSvc.articleParCategorie(db, i.demande_id, 'hygiene', 'Kit');
  if (art) lotSvc.consommer(db, u, i.demande_id, art.id, 1, 'Kit hygiène remis', i.id);
  mouvement(db, i.id, 'remise', 'Kit hygiène remis', u.id);
}

function pretMateriel(db, u, id, articleId, quantite = 1) {
  const i = chargerImplique(db, id);
  const a = db.get('SELECT * FROM articles WHERE id = ?', Number(articleId));
  if (!a) erreur('Article introuvable.');
  lotSvc.consommer(db, u, i.demande_id, a.id, Number(quantite), 'Prêt', i.id);
  mouvement(db, i.id, 'pret', `Prêt : ${quantite} × ${a.designation}`, u.id);
}
function pretsEnCours(db, impliqueId) {
  return db.all(`SELECT a.id article_id, a.designation, SUM(c.quantite) quantite FROM consommations c JOIN articles a ON a.id = c.article_id
                 WHERE c.implique_id = ? AND (c.motif = 'Prêt' OR c.motif = 'Restitution') GROUP BY a.id HAVING SUM(c.quantite) > 0`, impliqueId);
}

// ---------- Mouvements et contrôle des accès ----------
function pointerAcces(db, u, demandeId, bracelet, sens, { retourPrevu = null, accompagnant = null } = {}) {
  const i = parBracelet(db, demandeId, bracelet);
  if (!i) erreur(`Bracelet ${bracelet} inconnu dans ce centre.`);
  if (sens === 'entree') {
    if (!['sorti_temporairement', 'non_retrouve', 'enregistre', 'present'].includes(i.statut)) erreur(`Statut « ${STATUTS_IMPLIQUE[i.statut].libelle} » : entrée à traiter par l’accueil.`);
    const etait = i.statut;
    db.run('UPDATE impliques SET statut = ?, retour_prevu_le = NULL, alerte_retour_le = NULL WHERE id = ?', i.couchage_id ? 'present' : 'enregistre', i.id);
    mouvement(db, i.id, 'entree', 'Entrée pointée au contrôle des accès', u.id);
    if (etait === 'non_retrouve') mainCourante(db, demandeId, `Bracelet ${i.bracelet} retrouvé (entrée au contrôle des accès). Alerte levée.`, { auteurId: u.id, categorie: 'alerte' });
    signaler(demandeId, 'mouvement');
    return { implique: chargerImplique(db, i.id), message: 'Entrée enregistrée.' };
  }
  if (!PRESENTS.includes(i.statut)) erreur('Cette personne n’est pas comptée présente.');
  // MVT-03 : sortie d'un mineur sans adulte de son foyer bloquée.
  if (i.mineur) {
    const adulte = accompagnant && parBracelet(db, demandeId, accompagnant);
    const valide = adulte && !adulte.mineur && adulte.foyer_id && adulte.foyer_id === i.foyer_id && !i.mineur_non_accompagne;
    if (!valide) {
      const d = charger(db, demandeId);
      mainCourante(db, demandeId, `Sortie bloquée : mineur (bracelet ${i.bracelet}) sans adulte de son foyer.`, { auteurId: u.id, categorie: 'alerte' });
      for (const r of responsablesAccueil(db, d)) alerter(db, r, `Sortie de mineur bloquée au contrôle des accès (bracelet ${i.bracelet}).`, demandeId);
      erreur('SORTIE BLOQUÉE : mineur sans adulte de son foyer. Le responsable accueil est prévenu.');
    }
    if (PRESENTS.includes(adulte.statut)) pointerAcces(db, u, demandeId, adulte.bracelet, 'sortie', { retourPrevu });
  }
  if (!retourPrevu) erreur('Indiquez l’heure de retour prévue. Pour un départ définitif, passer par l’accueil.');
  db.run("UPDATE impliques SET statut = 'sorti_temporairement', retour_prevu_le = ?, alerte_retour_le = NULL WHERE id = ?", retourPrevu, i.id);
  mouvement(db, i.id, 'sortie', `Sortie temporaire, retour prévu ${new Date(retourPrevu).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })}${accompagnant ? ` (avec bracelet ${accompagnant})` : ''}`, u.id);
  signaler(demandeId, 'mouvement');
  return { implique: chargerImplique(db, i.id), message: 'Sortie temporaire enregistrée.' };
}

function responsablesAccueil(db, d) {
  const ids = db.all(`SELECT DISTINCT u.* FROM utilisateurs u JOIN mobilisations m ON m.utilisateur_id = u.id
                      WHERE m.demande_id = ? AND m.reponse = 'disponible' AND u.roles LIKE '%"resp_accueil"%'`, d.id);
  const chef = d.chef_dispositif_id && db.get('SELECT * FROM utilisateurs WHERE id = ?', d.chef_dispositif_id);
  return chef ? [...ids, chef] : ids;
}

// MVT-02 : retour non constaté à l'heure dite + marge.
function verifierRetours(db) {
  const marge = db.paramNum('marge_retour_min');
  const enRetard = db.all("SELECT * FROM impliques WHERE statut = 'sorti_temporairement' AND retour_prevu_le IS NOT NULL AND alerte_retour_le IS NULL");
  for (const i of enRetard) {
    if (minutesDepuis(i.retour_prevu_le) < marge) continue;
    db.run('UPDATE impliques SET alerte_retour_le = ? WHERE id = ?', iso(), i.id);
    const d = charger(db, i.demande_id);
    mainCourante(db, d.id, `Retour non constaté : bracelet ${i.bracelet}, attendu à ${new Date(i.retour_prevu_le).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })}.`, { categorie: 'alerte' });
    const chef = d.chef_dispositif_id && db.get('SELECT * FROM utilisateurs WHERE id = ?', d.chef_dispositif_id);
    if (chef) alerter(db, chef, `Retour non constaté (bracelet ${i.bracelet}) — ${d.reference}.`, d.id);
  }
}

// ---------- Pointage général (MVT-04 / MVT-05) ----------
function pointageEnCours(db, demandeId) {
  return db.get('SELECT * FROM pointages WHERE demande_id = ? AND clos_le IS NULL ORDER BY id DESC LIMIT 1', demandeId);
}
function lancerPointage(db, u, demandeId) {
  const en = pointageEnCours(db, demandeId);
  if (en) return en;
  const theorique = db.get(`SELECT COUNT(*) n FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND statut IN (${PRESENTS.map(() => '?').join(',')})`, demandeId, ...PRESENTS).n;
  const r = db.run('INSERT INTO pointages (demande_id, lance_le, auteur_id, effectif_theorique) VALUES (?,?,?,?)', demandeId, iso(), u.id, theorique);
  mainCourante(db, demandeId, `Pointage général lancé par ${u.nom} (effectif théorique : ${theorique}).`, { auteurId: u.id, categorie: 'pointage' });
  return db.get('SELECT * FROM pointages WHERE id = ?', Number(r.lastInsertRowid));
}
function pointer(db, u, pointageId, bracelet) {
  const p = db.get('SELECT * FROM pointages WHERE id = ?', Number(pointageId));
  if (!p || p.clos_le) erreur('Aucun pointage en cours.');
  const i = parBracelet(db, p.demande_id, bracelet);
  if (!i) erreur(`Bracelet ${bracelet} inconnu.`);
  db.run('INSERT OR IGNORE INTO pointage_lignes (pointage_id, implique_id, pointe_le) VALUES (?,?,?)', p.id, i.id, iso());
  db.run('UPDATE impliques SET dernier_contact_le = ? WHERE id = ?', iso(), i.id);
  return i;
}
function ecartsPointage(db, pointageId) {
  const p = db.get('SELECT * FROM pointages WHERE id = ?', Number(pointageId));
  const absents = db.all(`SELECT * FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND statut IN (${PRESENTS.map(() => '?').join(',')})
                          AND id NOT IN (SELECT implique_id FROM pointage_lignes WHERE pointage_id = ?)`, p.demande_id, ...PRESENTS, p.id);
  const horsEffectif = db.all(`SELECT i.* FROM pointage_lignes l JOIN impliques i ON i.id = l.implique_id
                               WHERE l.pointage_id = ? AND i.statut NOT IN (${PRESENTS.map(() => '?').join(',')})`, p.id, ...PRESENTS);
  const pointes = db.get('SELECT COUNT(*) n FROM pointage_lignes WHERE pointage_id = ?', p.id).n;
  return { pointage: p, absents, horsEffectif, pointes };
}
function clorePointage(db, u, pointageId) {
  const e = ecartsPointage(db, pointageId);
  if (e.pointage.clos_le) erreur('Pointage déjà clos.');
  db.transaction(() => {
    for (const i of e.absents) {
      db.run("UPDATE impliques SET statut = 'non_retrouve' WHERE id = ?", i.id);
      mouvement(db, i.id, 'non_retrouve', 'Absent au pointage général sans sortie déclarée', u.id);
    }
    db.run('UPDATE pointages SET clos_le = ?, effectif_pointe = ? WHERE id = ?', iso(), e.pointes, e.pointage.id);
  });
  const d = charger(db, e.pointage.demande_id);
  mainCourante(db, d.id, `Pointage général clos : ${e.pointes} pointé(s) pour ${e.pointage.effectif_theorique} attendu(s). ${e.absents.length} non retrouvé(s)${e.absents.length ? ` : bracelets ${e.absents.map((i) => i.bracelet).join(', ')}` : ''}.`, { auteurId: u.id, categorie: e.absents.length ? 'alerte' : 'pointage' });
  if (e.absents.length) {
    const chef = d.chef_dispositif_id && db.get('SELECT * FROM utilisateurs WHERE id = ?', d.chef_dispositif_id);
    if (chef) alerter(db, chef, `${e.absents.length} personne(s) non retrouvée(s) au pointage général — ${d.reference}.`, d.id);
  }
  signaler(d.id, 'pointage');
  return e;
}

// ---------- Orientation ----------
function orienter(db, u, id, destination, libererCouchage) {
  const i = chargerImplique(db, id);
  if (!destination) erreur('La destination est obligatoire.');
  db.run(`UPDATE impliques SET statut = 'oriente', orientation_destination = ? ${libererCouchage ? ', couchage_id = NULL' : ''} WHERE id = ?`, destination, i.id);
  mouvement(db, i.id, 'oriente', `Orienté vers : ${destination}${libererCouchage ? ' (couchage libéré)' : ' (couchage conservé)'}`, u.id);
  mainCourante(db, i.demande_id, `Bracelet ${i.bracelet} orienté vers ${destination}.`, { auteurId: u.id });
  // Le foyer est informé : une demande est créée pour l'accueil.
  if (i.foyer_id && membresFoyer(db, i.foyer_id).length > 1) {
    creerRequete(db, u, i.demande_id, { implique_id: i.id, objet: `Informer le foyer de l’orientation du bracelet ${i.bracelet}`, categorie: 'message', cellule: 'accueil', urgent: 1 });
  }
  signaler(i.demande_id, 'implique');
}

// ACC-03 : orientation vers un service, tracée sans en consigner le contenu.
function orienterService(db, u, id, service) {
  const i = chargerImplique(db, id);
  mouvement(db, i.id, 'orientation_service', `Orienté vers : ${service}`, u.id);
}

// ---------- Demandes des impliqués (ACC) ----------
const CELLULE_PAR_CATEGORIE = { materiel: 'logistique', repas: 'restauration', demarche: 'accueil', soutien: 'soutien', message: 'accueil', autre: 'accueil' };
function creerRequete(db, u, demandeId, { implique_id = null, objet, categorie = 'autre', cellule = null, urgent = 0 }) {
  if (!objet) erreur('Décrivez la demande.');
  const r = db.run('INSERT INTO requetes (demande_id, implique_id, objet, categorie, cellule, urgent, auteur_id, cree_le) VALUES (?,?,?,?,?,?,?,?)',
    demandeId, implique_id ? Number(implique_id) : null, objet, categorie, cellule || CELLULE_PAR_CATEGORIE[categorie] || 'accueil', flag(urgent), u.id, iso());
  if (implique_id) mouvement(db, Number(implique_id), 'demande', `Demande : ${objet}`, u.id);
  signaler(demandeId, 'requete');
  return Number(r.lastInsertRowid);
}
function changerStatutRequete(db, u, requeteId, statut) {
  if (!['a_faire', 'en_cours', 'fait'].includes(statut)) erreur('Statut invalide.');
  const q = db.get('SELECT * FROM requetes WHERE id = ?', Number(requeteId));
  if (!q) erreur('Demande introuvable.');
  db.run('UPDATE requetes SET statut = ?, clos_le = ? WHERE id = ?', statut, statut === 'fait' ? iso() : null, q.id);
  if (q.implique_id) mouvement(db, q.implique_id, 'demande', `Demande « ${q.objet} » : ${statut === 'fait' ? 'traitée' : statut === 'en_cours' ? 'prise en charge' : 'remise à faire'}`, u.id);
  signaler(q.demande_id, 'requete');
}

// ---------- Renseignements aux proches (PRO) ----------
function rechercherProche(db, u, demandeId, { personne, canal, lien, demandeur }) {
  if (!personne) erreur('Indiquez la personne recherchée.');
  const mots = personne.trim().toLowerCase().split(/\s+/);
  const candidats = db.all(`SELECT * FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND presence_confidentielle = 0
                            AND statut IN ('enregistre','present','sorti_temporairement')`, demandeId)
    .filter((i) => mots.every((m) => `${i.nom || ''} ${i.prenom || ''}`.toLowerCase().includes(m)));
  let resultat, reponse;
  if (!candidats.length) {
    resultat = 'non_trouve';
    reponse = 'Aucune information : orienté vers la cellule d’information de la mairie ou de la préfecture.';
  } else if (candidats.length === 1 && candidats[0].accord_proches) {
    resultat = 'confirme';
    reponse = 'Présence confirmée (accord de la personne).';
  } else {
    resultat = 'message';
    reponse = 'Pas d’accord enregistré : message proposé à la personne, sans confirmer sa présence.';
    for (const i of candidats) {
      creerRequete(db, u, demandeId, { implique_id: i.id, objet: `Transmettre un message de ${demandeur || 'un proche'} (${lien || 'lien non précisé'})${canal ? `, reçu par ${canal}` : ''}`, categorie: 'message', cellule: 'accueil' });
    }
  }
  db.run('INSERT INTO registre_proches (demande_id, horodatage, canal, personne_recherchee, lien_declare, demandeur, reponse, auteur_id) VALUES (?,?,?,?,?,?,?,?)',
    demandeId, iso(), canal || 'téléphone', personne, lien || null, demandeur || null, reponse, u.id);
  return { resultat, reponse, nombre: candidats.length };
}

// ---------- Départ (DEP) ----------
const VERIFICATIONS_DEPART = {
  demandes: 'Demandes en cours traitées ou transmises',
  effets: 'Effets personnels récupérés',
  materiel: 'Matériel prêté restitué',
  mineurs: 'Mineurs accompagnés d’un adulte',
};
function preparerDepart(db, ids) {
  const personnes = ids.map((x) => chargerImplique(db, x));
  const demandes = db.all(`SELECT * FROM requetes WHERE statut != 'fait' AND implique_id IN (${ids.map(() => '?').join(',')})`, ...ids.map(Number));
  const prets = personnes.flatMap((p) => pretsEnCours(db, p.id).map((x) => ({ ...x, implique_id: p.id })));
  return { personnes, demandes, prets };
}
function enregistrerDepart(db, u, ids, { solution, destination, transport, heure, verifications = [], sansFormalite = false, restitutions = [] }) {
  if (!ids.length) erreur('Aucune personne sélectionnée.');
  const { personnes } = preparerDepart(db, ids);
  const demandeId = personnes[0].demande_id;
  if (!sansFormalite) {
    if (!solution) erreur('Indiquez la solution de sortie.');
    const manquantes = Object.keys(VERIFICATIONS_DEPART).filter((k) => !verifications.includes(k));
    if (manquantes.length) erreur(`Vérifications à compléter : ${manquantes.map((k) => VERIFICATIONS_DEPART[k]).join(', ')}.`);
    const mineurSeul = personnes.some((p) => p.mineur) && !personnes.some((p) => !p.mineur);
    if (mineurSeul) erreur('Un mineur ne peut partir qu’accompagné d’un adulte : sélectionnez l’adulte qui l’accompagne.');
  }
  db.transaction(() => {
    for (const r of restitutions) lotSvc.consommer(db, u, demandeId, r.article_id, -Math.abs(Number(r.quantite)), 'Restitution', Number(r.implique_id));
    for (const p of personnes) {
      db.run(`UPDATE impliques SET statut = 'parti', couchage_id = NULL, solution_sortie = ?, destination = ?, transport = ? WHERE id = ?`,
        sansFormalite ? 'Départ sans formalité' : solution, destination || null, transport || null, p.id);
      mouvement(db, p.id, 'depart', sansFormalite ? 'Départ sans formalité (refus de rester) — enregistré sans blocage'
        : `Départ : ${solution}${destination ? `, vers ${destination}` : ''}${transport ? ` (${transport})` : ''}${heure ? ` à ${heure}` : ''}`, u.id);
    }
  });
  mainCourante(db, demandeId, `Départ de ${personnes.length} personne(s) : ${sansFormalite ? 'sans formalité' : solution}.`, { auteurId: u.id });
  signaler(demandeId, 'depart');
}

function sansSolution(db, demandeId) {
  const restants = db.all(`SELECT * FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND statut IN ('enregistre','present','sorti_temporairement','non_retrouve')`, demandeId);
  const foyers = new Map();
  for (const i of restants) {
    const k = i.foyer_id || `i${i.id}`;
    const f = foyers.get(k) || { personnes: 0, mineurs: 0, besoins: new Set() };
    f.personnes++; if (i.mineur) f.mineurs++;
    for (const b of json(i.besoins)) f.besoins.add(BESOINS[b]);
    foyers.set(k, f);
  }
  // DEP-04 : état sans nom transmis à la mairie.
  return [...foyers.values()].map((f, k) => ({ foyer: `Foyer ${k + 1}`, personnes: f.personnes, mineurs: f.mineurs, besoins: [...f.besoins] }));
}

function aRegulariser(db, demandeId) {
  return db.all("SELECT * FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND statut IN ('enregistre','present','sorti_temporairement','non_retrouve')", demandeId);
}

function fiche(db, id) {
  const i = chargerImplique(db, id);
  return {
    implique: i,
    couchage: i.couchage_id ? db.get('SELECT * FROM couchages WHERE id = ?', i.couchage_id) : null,
    foyer: i.foyer_id ? membresFoyer(db, i.foyer_id) : [i],
    chronologie: db.all(`SELECT m.*, u.nom auteur FROM mouvements m LEFT JOIN utilisateurs u ON u.id = m.auteur_id WHERE m.implique_id = ? ORDER BY m.horodatage DESC, m.id DESC`, i.id),
    requetes: db.all('SELECT * FROM requetes WHERE implique_id = ? ORDER BY statut, cree_le DESC', i.id),
    prets: pretsEnCours(db, i.id),
    referent: i.adulte_referent_id ? db.get('SELECT * FROM impliques WHERE id = ?', i.adulte_referent_id) : null,
  };
}

module.exports = {
  PRESENTS, ACTIFS_CENTRE, VERIFICATIONS_DEPART, nomAffiche, chargerImplique, parBracelet, compteurs, ouvrirCentre, declarerOperationnel, plan,
  couchagesLibres, zoneConseillee, creerFoyer, enregistrer, completer, rattacherFoyer, membresFoyer, fusionner, attribuerCouchage,
  attribuerCouchageFoyer, remettreKit, pretMateriel, pretsEnCours, pointerAcces, verifierRetours, pointageEnCours, lancerPointage, pointer,
  ecartsPointage, clorePointage, orienter, orienterService, creerRequete, changerStatutRequete, rechercherProche, preparerDepart,
  enregistrerDepart, sansSolution, aRegulariser, fiche, mouvement,
};
