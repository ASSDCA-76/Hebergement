// Demandes de concours : déclenchement par la mairie, prise en compte, mobilisation, levée.
'use strict';
const { iso, maintenant, minutesDepuis, jeton, codeNumerique, hacherCode, ajouterMinutes, json } = require('../outils');
const { auditer, mainCourante, notifier, alerter, astreinteEnCours, aRole, signaler } = require('./socle');
const { lienPublic } = require('../acces-internet');

class ErreurMetier extends Error {}
const erreur = (m) => { throw new ErreurMetier(m); };

const STATUTS_DEMANDE = {
  transmise: 'Transmise',
  prise_en_compte: 'Prise en compte',
  acceptee: 'Acceptée — mobilisation',
  reorientee: 'Réorientée',
  engagee: 'Lot engagé — en route',
  operationnelle: 'Centre opérationnel',
  levee: 'Levée décidée',
  cloturee: 'Clôturée',
};
const STATUTS_ACTIFS = ['transmise', 'prise_en_compte', 'acceptee', 'engagee', 'operationnelle', 'levee'];

function conventionValide(commune, jour = iso().slice(0, 10)) {
  return !!(commune && commune.actif && commune.convention_debut && commune.convention_fin
    && commune.convention_debut <= jour && commune.convention_fin >= jour);
}

// MAI-08 / LOT-07 : état présenté aux mairies, sans détail interne.
function disponibilite(db) {
  const lots = db.all('SELECT statut FROM lots');
  let lot = 'indisponible';
  if (lots.some((l) => l.statut === 'disponible')) lot = 'disponible';
  else if (lots.some((l) => l.statut === 'engage')) lot = 'engage';
  const astreinte = astreinteEnCours(db).length ? 'disponible' : 'indisponible';
  return { lot, astreinte };
}

function peutDeclencher(db, u) {
  if (!u || !aRole(u, 'declencheur_mairie')) return 'Vous n’êtes pas habilité à déclencher.';
  if (!u.habilitation_validee) return 'Votre habilitation n’a pas encore été validée par l’ASSDCA.';
  const c = db.get('SELECT * FROM communes WHERE id = ?', u.commune_id);
  if (!conventionValide(c)) return 'La convention de votre commune n’est pas en cours de validité.';
  return null;
}

// MAI-06 : code à usage unique envoyé par SMS au déclencheur.
function envoyerCodeConfirmation(db, u) {
  const code = codeNumerique(6);
  db.run('UPDATE codes_confirmation SET utilise = 1 WHERE utilisateur_id = ? AND utilise = 0', u.id);
  db.run('INSERT INTO codes_confirmation (utilisateur_id, code_hash, objet, expire_le) VALUES (?,?,?,?)',
    u.id, hacherCode(code), 'declenchement', iso(ajouterMinutes(maintenant(), 10)));
  notifier(db, { canal: 'sms', utilisateur: u, message: `ASSDCA — code de confirmation de déclenchement : ${code} (valable 10 min)` });
  return code;
}
function consommerCode(db, u, code) {
  const r = db.get(`SELECT * FROM codes_confirmation WHERE utilisateur_id = ? AND utilise = 0 AND objet = 'declenchement'
                    ORDER BY id DESC LIMIT 1`, u.id);
  if (!r || r.expire_le < iso() || r.code_hash !== hacherCode(String(code || '').trim())) return false;
  db.run('UPDATE codes_confirmation SET utilise = 1 WHERE id = ?', r.id);
  return true;
}

function prochaineReference(db, exercice) {
  const an = maintenant().getFullYear();
  const prefixe = exercice ? `EX-${an}-` : `HU-${an}-`;
  const n = db.get('SELECT COUNT(*) n FROM demandes WHERE reference LIKE ?', prefixe + '%').n + 1;
  return prefixe + String(n).padStart(3, '0');
}

function creerDemande(db, u, d, { code, ip, confirmerDoublon = false } = {}) {
  const refus = peutDeclencher(db, u);
  if (refus) { auditer(db, { utilisateurId: u && u.id, action: 'declenchement_refuse', details: { motif: refus }, ip }); erreur(refus); }
  if (!d.attestation) erreur('Vous devez attester de votre qualité pour déclencher.');
  if (!d.nature || !(Number(d.nb_personnes) > 0)) erreur('La nature de l’événement et le nombre estimé de personnes sont obligatoires.');
  if (!consommerCode(db, u, code)) {
    auditer(db, { utilisateurId: u.id, action: 'declenchement_code_invalide', ip });
    erreur('Le code de confirmation est invalide ou expiré.');
  }
  const exercice = [true, 1, '1', 'on'].includes(d.exercice) ? 1 : 0; // « 0 » venant d'un formulaire n'est pas un exercice
  // Protection contre le double déclenchement : une demande active de moins de 2 h existe déjà.
  const recente = db.get(`SELECT * FROM demandes WHERE commune_id = ? AND exercice = ? AND statut IN (${STATUTS_ACTIFS.map(() => '?').join(',')})
                          ORDER BY id DESC LIMIT 1`, u.commune_id, exercice, ...STATUTS_ACTIFS);
  if (recente && minutesDepuis(recente.transmise_le) < 120 && !confirmerDoublon) {
    const e = new ErreurMetier(`Une demande est déjà en cours pour votre commune (${recente.reference}). Utilisez le suivi pour signaler une évolution ou demander un renfort.`);
    e.doublon = recente;
    throw e;
  }
  const t = iso();
  const ref = prochaineReference(db, exercice);
  const r = db.run(`INSERT INTO demandes (reference, commune_id, demandeur_id, exercice, nature, nb_personnes, vulnerabilites,
      duree_previsible, site_id, site_libre, contact_sur_place, services_engages, etat_pcs, attestation_qualite, transmise_le, derniere_escalade_le)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ref, u.commune_id, u.id, exercice, d.nature, Number(d.nb_personnes), d.vulnerabilites || null, d.duree_previsible || null,
    d.site_id ? Number(d.site_id) : null, d.site_libre || null, d.contact_sur_place || null, d.services_engages || null,
    d.etat_pcs || null, `${u.nom} — ${u.qualite || 'habilité'}`, t, t);
  const id = Number(r.lastInsertRowid);
  const commune = db.get('SELECT nom FROM communes WHERE id = ?', u.commune_id);
  mainCourante(db, id, `Demande de concours ${ref} transmise par ${u.nom} (${u.qualite || 'habilité'}), ${commune.nom} : ${d.nature}, ${d.nb_personnes} personne(s) estimée(s).`, { auteurId: u.id });
  auditer(db, { utilisateurId: u.id, action: 'declenchement', cible: ref, details: { exercice }, ip });
  // MOB-01 : alerte du cadre d'astreinte titulaire.
  const titulaires = astreinteEnCours(db).filter((a) => a.rang === 1);
  const msg = `Demande de concours ${ref} — ${commune.nom} : ${d.nature}, ${d.nb_personnes} pers. Accusez réception dans l’outil puis rappelez la mairie.`;
  for (const c of titulaires) alerter(db, c, msg, id);
  if (!titulaires.length) escalader(db, db.get('SELECT * FROM demandes WHERE id = ?', id), true);
  signaler(id, 'demande');
  return db.get('SELECT * FROM demandes WHERE id = ?', id);
}

function charger(db, id) {
  const d = db.get('SELECT * FROM demandes WHERE id = ?', Number(id));
  if (!d) erreur('Demande introuvable.');
  return d;
}

function accuserReception(db, u, id) {
  const d = charger(db, id);
  if (d.accuse_le) return d;
  db.run("UPDATE demandes SET accuse_le = ?, statut = 'prise_en_compte', cadre_id = ? WHERE id = ?", iso(), u.id, d.id);
  mainCourante(db, d.id, `Accusé de réception par ${u.nom} (cadre d’astreinte).`, { auteurId: u.id });
  notifierMairie(db, d, `ASSDCA — votre demande ${d.reference} est prise en compte. ${u.nom} va vous rappeler.`);
  auditer(db, { utilisateurId: u.id, action: 'accuse_reception', cible: d.reference });
  return charger(db, id);
}

// MOB-04 : contre-appel obligatoire, qui authentifie le demandeur.
function enregistrerRappel(db, u, id, compteRendu) {
  const d = charger(db, id);
  if (!d.accuse_le) accuserReception(db, u, id);
  db.run('UPDATE demandes SET rappel_le = ? WHERE id = ?', iso(), d.id);
  mainCourante(db, d.id, `Rappel téléphonique de la mairie effectué par ${u.nom}. ${compteRendu || ''}`.trim(), { auteurId: u.id });
  return charger(db, id);
}

function accepter(db, u, id, { effectif, lotId } = {}) {
  const d = charger(db, id);
  if (!['transmise', 'prise_en_compte'].includes(d.statut)) erreur('Cette demande n’est plus en attente de décision.');
  if (!d.rappel_le) erreur('Le rappel téléphonique de la mairie est obligatoire avant l’acceptation.');
  const lot = lotId ? db.get('SELECT * FROM lots WHERE id = ?', Number(lotId)) : db.get("SELECT * FROM lots WHERE statut = 'disponible' ORDER BY id LIMIT 1");
  if (!lot && !d.exercice) erreur('Aucun lot disponible.');
  const eff = Number(effectif) || effectifPropose(d.nb_personnes);
  db.run("UPDATE demandes SET statut = 'acceptee', acceptee_le = ?, effectif_demande = ?, lot_id = ?, cadre_id = ? WHERE id = ?",
    iso(), eff, lot ? lot.id : null, u.id, d.id);
  mainCourante(db, d.id, `Demande acceptée par ${u.nom}. Effectif demandé : ${eff} bénévoles. Lot : ${lot ? lot.nom : '—'}.`, { auteurId: u.id });
  notifierMairie(db, d, `ASSDCA — demande ${d.reference} acceptée. Mobilisation des bénévoles en cours.`);
  auditer(db, { utilisateurId: u.id, action: 'acceptation', cible: d.reference });
  return charger(db, id);
}
const effectifPropose = (n) => Math.max(4, Math.ceil(Number(n) / 8) + 2);

function demanderPrecisions(db, u, id, question) {
  const d = charger(db, id);
  if (!question) erreur('Précisez la question posée à la mairie.');
  envoyerMessage(db, u, d.id, `Demande de précisions : ${question}`, 'pc');
  db.run('UPDATE demandes SET motif = ? WHERE id = ?', `Précisions demandées : ${question}`, d.id);
  return charger(db, id);
}

function reorienter(db, u, id, motif) {
  const d = charger(db, id);
  if (!motif) erreur('Le motif de réorientation est obligatoire.');
  if (!['transmise', 'prise_en_compte'].includes(d.statut)) erreur('Cette demande n’est plus en attente de décision.');
  db.run("UPDATE demandes SET statut = 'reorientee', motif = ?, cadre_id = ? WHERE id = ?", motif, u.id, d.id);
  mainCourante(db, d.id, `Demande réorientée par ${u.nom}. Motif : ${motif}`, { auteurId: u.id });
  notifierMairie(db, d, `ASSDCA — demande ${d.reference} : l’ASSDCA ne peut pas y donner suite. Motif : ${motif}`);
  auditer(db, { utilisateurId: u.id, action: 'reorientation', cible: d.reference, details: { motif } });
  return charger(db, id);
}

function notifierMairie(db, d, message) {
  const dest = db.get('SELECT * FROM utilisateurs WHERE id = ?', d.demandeur_id);
  if (dest) notifier(db, { canal: 'sms', utilisateur: dest, message, demandeId: d.id });
}

// MOB-05 : alerte ciblée selon qualification et disponibilité déclarée.
function candidats(db, qualifications = []) {
  const tous = db.all(`SELECT * FROM utilisateurs WHERE actif = 1 AND commune_id IS NULL AND disponibilite != 'indisponible'`);
  return tous.filter((u) => {
    const q = json(u.qualifications);
    return !qualifications.length || qualifications.some((x) => q.includes(x));
  });
}

function mobiliser(db, u, id, { qualifications = [], utilisateurs = null } = {}) {
  const d = charger(db, id);
  if (!['acceptee', 'engagee', 'operationnelle'].includes(d.statut)) erreur('La demande doit être acceptée avant de mobiliser.');
  const cibles = utilisateurs ? utilisateurs.map((x) => db.get('SELECT * FROM utilisateurs WHERE id = ?', Number(x))).filter(Boolean)
    : candidats(db, qualifications).filter((b) => b.id !== u.id); // le cadre qui alerte est déjà engagé
  let n = 0;
  for (const b of cibles) {
    const existe = db.get('SELECT id FROM mobilisations WHERE demande_id = ? AND utilisateur_id = ?', d.id, b.id);
    if (existe) continue;
    const j = jeton(18);
    db.run('INSERT INTO mobilisations (demande_id, utilisateur_id, jeton, alerte_le) VALUES (?,?,?,?)', d.id, b.id, j, iso());
    const commune = db.get('SELECT nom FROM communes WHERE id = ?', d.commune_id);
    notifier(db, { canal: 'sms', utilisateur: b, demandeId: d.id,
      message: `ASSDCA — mise à l’abri ${commune.nom}, ${d.nb_personnes} pers. Répondez : ${lienPublic(db, `/r/${j}`)}` });
    notifier(db, { canal: 'push', utilisateur: b, demandeId: d.id, message: `Alerte hébergement d’urgence ${d.reference}` });
    n++;
  }
  if (!d.mobilisation_le) db.run('UPDATE demandes SET mobilisation_le = ? WHERE id = ?', iso(), d.id);
  mainCourante(db, d.id, `Alerte de mobilisation envoyée à ${n} bénévole(s)${qualifications.length ? ` (qualifications : ${qualifications.join(', ')})` : ''}.`, { auteurId: u.id });
  return n;
}

function repondreMobilisation(db, jetonTxt, reponse, heureArrivee) {
  const m = db.get('SELECT * FROM mobilisations WHERE jeton = ?', String(jetonTxt));
  if (!m) erreur('Lien d’alerte inconnu ou expiré.');
  const d = charger(db, m.demande_id);
  if (['cloturee', 'reorientee'].includes(d.statut)) erreur('Ce dispositif est terminé.');
  if (!['disponible', 'indisponible'].includes(reponse)) erreur('Réponse invalide.');
  db.run('UPDATE mobilisations SET reponse = ?, heure_arrivee = ?, repondu_le = ? WHERE id = ?',
    reponse, reponse === 'disponible' ? (heureArrivee || null) : null, iso(), m.id);
  const b = db.get('SELECT nom FROM utilisateurs WHERE id = ?', m.utilisateur_id);
  mainCourante(db, d.id, `${b.nom} : ${reponse === 'disponible' ? `disponible${heureArrivee ? `, arrivée prévue ${heureArrivee}` : ''}` : 'indisponible'}.`, { source: 'auto', categorie: 'mobilisation' });
  return db.get('SELECT * FROM mobilisations WHERE id = ?', m.id);
}

function effectifs(db, id) {
  const r = db.get(`SELECT SUM(reponse='disponible') dispo, SUM(reponse='indisponible') indispo,
                    SUM(reponse='en_attente') attente, SUM(sur_site) sur_site, COUNT(*) total FROM mobilisations WHERE demande_id = ?`, id);
  return { disponibles: r.dispo || 0, indisponibles: r.indispo || 0, enAttente: r.attente || 0, surSite: r.sur_site || 0, alertes: r.total || 0 };
}

function designerChef(db, u, id, chefId) {
  const d = charger(db, id);
  const chef = db.get('SELECT * FROM utilisateurs WHERE id = ? AND commune_id IS NULL', Number(chefId));
  if (!chef) erreur('Cadre introuvable.');
  db.run('UPDATE demandes SET chef_dispositif_id = ? WHERE id = ?', chef.id, d.id);
  mainCourante(db, d.id, `${chef.nom} désigné(e) chef de dispositif par ${u.nom}.`, { auteurId: u.id });
  notifier(db, { canal: 'sms', utilisateur: chef, demandeId: d.id, message: `ASSDCA — vous êtes chef de dispositif pour ${d.reference}.` });
  // SUI-02 : la mairie reçoit les coordonnées du chef de dispositif.
  notifierMairie(db, d, `ASSDCA — chef de dispositif pour ${d.reference} : ${chef.nom}, ${chef.telephone || 'tél. via le poste de commandement'}.`);
  return charger(db, id);
}

function envoyerMessage(db, u, id, texte, cote) {
  const d = charger(db, id);
  if (!texte || !texte.trim()) erreur('Message vide.');
  db.run('INSERT INTO messages (demande_id, auteur_id, cote, texte, horodatage) VALUES (?,?,?,?,?)', d.id, u.id, cote, texte.trim(), iso());
  mainCourante(db, d.id, `Message ${cote === 'mairie' ? 'de la mairie' : 'du poste de commandement'} (${u.nom}) : ${texte.trim()}`, { auteurId: u.id, source: 'messagerie' });
  if (cote === 'mairie') {
    const chef = d.chef_dispositif_id ? db.get('SELECT * FROM utilisateurs WHERE id = ?', d.chef_dispositif_id)
      : d.cadre_id ? db.get('SELECT * FROM utilisateurs WHERE id = ?', d.cadre_id) : null;
    if (chef) notifier(db, { canal: 'push', utilisateur: chef, demandeId: d.id, message: `Message mairie (${d.reference}) : ${texte.trim()}` });
  } else notifierMairie(db, d, `ASSDCA — nouveau message du poste de commandement (${d.reference}).`);
  signaler(d.id, 'message');
}

// SUI-05 : la mairie signale une évolution, demande un renfort ou décide la levée.
function signalerEvolution(db, u, id, type, texte) {
  const libelle = type === 'renfort' ? 'Demande de renfort' : 'Évolution signalée';
  envoyerMessage(db, u, id, `${libelle} : ${texte}`, 'mairie');
}

function deciderLevee(db, u, id) {
  const d = charger(db, id);
  if (!['acceptee', 'engagee', 'operationnelle'].includes(d.statut)) erreur('Le dispositif ne peut pas être levé dans son état actuel.');
  db.run("UPDATE demandes SET statut = 'levee', levee_le = ?, levee_par = ? WHERE id = ?", iso(), u.id, d.id);
  mainCourante(db, d.id, `Levée du dispositif décidée par ${u.nom} (autorité requérante).`, { auteurId: u.id, categorie: 'levee' });
  const chef = d.chef_dispositif_id && db.get('SELECT * FROM utilisateurs WHERE id = ?', d.chef_dispositif_id);
  if (chef) alerter(db, chef, `Levée du dispositif ${d.reference} décidée par la mairie. Procéder aux départs et à la fermeture.`, d.id);
  auditer(db, { utilisateurId: u.id, action: 'levee', cible: d.reference });
  return charger(db, id);
}

// MOB-02 : escalade automatique au suppléant puis à la direction.
function escalader(db, d, immediat = false) {
  const delai = db.paramNum('delai_escalade_min');
  if (!immediat && minutesDepuis(d.derniere_escalade_le || d.transmise_le) < delai) return false;
  if (d.niveau_escalade >= 3) return false;
  const niveau = d.niveau_escalade + 1;
  let cibles = niveau === 2 ? astreinteEnCours(db).filter((a) => a.rang === 2)
    : db.all(`SELECT * FROM utilisateurs WHERE actif = 1 AND roles LIKE '%"admin"%'`);
  db.run('UPDATE demandes SET niveau_escalade = ?, derniere_escalade_le = ? WHERE id = ?', niveau, iso(), d.id);
  const qui = niveau === 2 ? 'suppléant d’astreinte' : 'direction';
  mainCourante(db, d.id, `Sans accusé de réception, alerte transmise au ${qui} (${cibles.map((c) => c.nom).join(', ') || 'aucun destinataire'}).`, { categorie: 'escalade' });
  for (const c of cibles) alerter(db, c, `ESCALADE — demande ${d.reference} non prise en compte. Accusez réception immédiatement.`, d.id);
  if (!cibles.length && niveau === 2) return escalader(db, charger(db, d.id), true);
  return true;
}

function relancerBenevoles(db) {
  const delai = db.paramNum('delai_relance_benevole_min');
  const attente = db.all(`SELECT m.*, u.telephone, u.nom FROM mobilisations m JOIN utilisateurs u ON u.id = m.utilisateur_id
                          JOIN demandes d ON d.id = m.demande_id
                          WHERE m.reponse = 'en_attente' AND m.relances < 2 AND d.statut IN ('acceptee','engagee','operationnelle')`);
  for (const m of attente) {
    if (minutesDepuis(m.derniere_relance_le || m.alerte_le) < delai) continue;
    db.run('UPDATE mobilisations SET relances = relances + 1, derniere_relance_le = ? WHERE id = ?', iso(), m.id);
    const u = db.get('SELECT * FROM utilisateurs WHERE id = ?', m.utilisateur_id);
    notifier(db, { canal: 'sms', utilisateur: u, demandeId: m.demande_id, message: `RELANCE ASSDCA — merci de répondre à l’alerte : ${lienPublic(db, `/r/${m.jeton}`)}` });
  }
}

function chronologie(d) {
  return [
    ['Transmission', d.transmise_le], ['Accusé de réception', d.accuse_le], ['Acceptation', d.acceptee_le],
    ['Mobilisation', d.mobilisation_le], ['Départ du lot', d.depart_le], ['Arrivée sur site', d.arrivee_le],
    ['Centre opérationnel', d.operationnelle_le], ['Levée', d.levee_le], ['Clôture', d.cloturee_le],
  ];
}

module.exports = {
  ErreurMetier, erreur, STATUTS_DEMANDE, STATUTS_ACTIFS, conventionValide, disponibilite, peutDeclencher,
  envoyerCodeConfirmation, creerDemande, charger, accuserReception, enregistrerRappel, accepter, effectifPropose,
  demanderPrecisions, reorienter, candidats, mobiliser, repondreMobilisation, effectifs, designerChef, envoyerMessage,
  signalerEvolution, deciderLevee, escalader, relancerBenevoles, chronologie, notifierMairie,
};
