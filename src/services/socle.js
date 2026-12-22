// Services transverses : rôles, audit, main courante, notifications, diffusion temps réel.
'use strict';
const { EventEmitter } = require('node:events');
const { iso, json } = require('../outils');

const ROLES = {
  declencheur_mairie: 'Déclencheur mairie',
  gestionnaire_mairie: 'Gestionnaire mairie',
  cadre_astreinte: 'Cadre d’astreinte',
  chef_dispositif: 'Chef de dispositif',
  logistique: 'Responsable logistique',
  resp_accueil: 'Responsable accueil',
  benevole_accueil: 'Bénévole accueil',
  controle_acces: 'Contrôle des accès',
  poste_secours: 'Poste de secours (secouriste)',
  benevole: 'Bénévole',
  admin: 'Administrateur',
  autorite: 'Lecture autorité (préfecture)',
};
const ROLES_MAIRIE = ['declencheur_mairie', 'gestionnaire_mairie'];
// Rôles qui voient l'identité des impliqués (section 7.5, « Données suivies et règles d'accès »).
const ROLES_NOMINATIFS = ['chef_dispositif', 'resp_accueil', 'benevole_accueil', 'admin', 'cadre_astreinte'];
const ROLES_CENTRE = ['chef_dispositif', 'resp_accueil', 'benevole_accueil', 'controle_acces', 'logistique', 'cadre_astreinte', 'admin'];

const QUALIFICATIONS = {
  cadre: 'Cadre opérationnel',
  accueil: 'Accueil / soutien aux populations',
  logistique: 'Logistique',
  securite: 'Contrôle des accès',
  secouriste: 'Secouriste (PSE)',
  conducteur: 'Conducteur',
};

const STATUTS_IMPLIQUE = {
  attendu: { libelle: 'Attendu', present: false },
  enregistre: { libelle: 'Enregistré', present: true },
  present: { libelle: 'Présent', present: true },
  sorti_temporairement: { libelle: 'Sorti temporairement', present: false },
  oriente: { libelle: 'Orienté', present: false },
  parti: { libelle: 'Parti', present: false },
  non_retrouve: { libelle: 'Non retrouvé', present: false },
};

const BESOINS = {
  pmr: 'Mobilité réduite',
  fauteuil: 'Fauteuil roulant',
  sans_porc: 'Repas sans porc',
  vegetarien: 'Repas végétarien',
  sans_gluten: 'Repas sans gluten',
  bebe: 'Nourrisson (lait, couches)',
  traitement: 'Traitement personnel à conserver',
  appareillage: 'Appareillage électrique',
  interprete: 'Besoin d’interprète',
  soutien: 'Soutien psychologique souhaité',
  animal: 'Animal de compagnie',
};
const BESOINS_VULNERABLES = ['pmr', 'fauteuil', 'bebe', 'traitement', 'appareillage'];

const bus = new EventEmitter();
bus.setMaxListeners(500);

function roles(u) { return u ? json(u.roles) : []; }
function aRole(u, ...r) { const mes = roles(u); return r.some((x) => mes.includes(x)); }

function auditer(db, { utilisateurId = null, action, cible = null, details = null, ip = null }) {
  db.run('INSERT INTO audit (horodatage, utilisateur_id, action, cible, details, ip) VALUES (?,?,?,?,?,?)',
    iso(), utilisateurId, action, cible, details ? JSON.stringify(details) : null, ip);
}

function signaler(demandeId, type = 'maj') {
  bus.emit('evenement', { demandeId, type });
}

function mainCourante(db, demandeId, texte, { auteurId = null, source = 'auto', categorie = null } = {}) {
  db.run('INSERT INTO main_courante (demande_id, horodatage, auteur_id, source, categorie, texte) VALUES (?,?,?,?,?,?)',
    demandeId, iso(), auteurId, source, categorie, texte);
  signaler(demandeId, 'main_courante');
}

// Envoi des SMS par la passerelle « SMS Gateway for Android » (mode local), comme pour la régulation des DPS.
// Sans passerelle réglée (Administration > Paramètres), les messages sont seulement journalisés.
function telE164(t) {
  let x = String(t || '').replace(/[^\d+]/g, '');
  if (x.startsWith('00')) x = '+' + x.slice(2);
  if (/^0[1-9]\d{8}$/.test(x)) x = '+33' + x.slice(1);
  return /^\+\d{8,15}$/.test(x) ? x : null;
}
async function envoyerParPasserelle(db, { canal, destinataire, message }) {
  const url = db.param('sms_url');
  if (!url || canal !== 'sms') return canal === 'vocal' ? 'sans_objet' : 'journalise';
  const tel = telE164(destinataire);
  if (!tel) return 'numero_invalide';
  const r = await fetch(url.replace(/\/$/, '') + '/message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${db.param('sms_utilisateur') || ''}:${db.param('sms_mdp') || ''}`).toString('base64') },
    body: JSON.stringify({ message, phoneNumbers: [tel] }),
    signal: AbortSignal.timeout(15000),
  });
  return r.ok ? 'envoye' : `echec ${r.status}`;
}
function notifier(db, { canal, utilisateur, destinataire, message, demandeId = null }) {
  const dem = demandeId ? db.get('SELECT exercice FROM demandes WHERE id = ?', demandeId) : null;
  const msg = dem && dem.exercice ? `[EXERCICE] ${message}` : message;
  const dest = destinataire || (utilisateur && (canal === 'courriel' ? utilisateur.email : utilisateur.telephone)) || '';
  const r = db.run('INSERT INTO notifications (canal, destinataire_id, destinataire, message, demande_id, cree_le) VALUES (?,?,?,?,?,?)',
    canal, utilisateur ? utilisateur.id : null, dest, msg, demandeId, iso());
  Promise.resolve(envoyerParPasserelle(db, { canal, destinataire: dest, message: msg })).then((statut) => {
    db.run('UPDATE notifications SET statut = ? WHERE id = ?', statut, Number(r.lastInsertRowid));
  }).catch(() => db.run("UPDATE notifications SET statut = 'echec' WHERE id = ?", Number(r.lastInsertRowid)));
  bus.emit('notification', { utilisateurId: utilisateur ? utilisateur.id : null });
}

// Alerte multicanale d'un utilisateur (MOB-01) : notification, SMS et appel vocal.
function alerter(db, utilisateur, message, demandeId) {
  for (const canal of ['push', 'sms', 'vocal']) notifier(db, { canal, utilisateur, message, demandeId });
}

function astreinteEnCours(db) {
  const t = iso();
  return db.all(`SELECT a.rang, u.* FROM astreintes a JOIN utilisateurs u ON u.id = a.utilisateur_id
                 WHERE a.debut <= ? AND a.fin > ? AND u.actif = 1 ORDER BY a.rang`, t, t);
}

module.exports = {
  ROLES, ROLES_MAIRIE, ROLES_NOMINATIFS, ROLES_CENTRE, QUALIFICATIONS, STATUTS_IMPLIQUE, BESOINS, BESOINS_VULNERABLES,
  bus, roles, aRole, telE164, envoyerParPasserelle, auditer, signaler, mainCourante, notifier, alerter, astreinteEnCours,
};
