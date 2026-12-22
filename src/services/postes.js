// Postes de terrain enrôlés (une clé USB par poste) : enrôlement par code, jeton, entrée sans mot de passe
// du poste (la personne se connecte ensuite avec son propre compte), présence, révocation.
'use strict';
const crypto = require('node:crypto');
const { iso, maintenant, ajouterMinutes, codeNumerique, hacherCode, jeton, minutesDepuis } = require('../outils');
const { auditer } = require('./socle');
const { ErreurMetier } = require('./demandes');

const TYPES_POSTE = {
  accueil: 'Accueil',
  secours: 'Poste de secours',
  pc: 'Poste de commandement (second écran)',
  poste: 'Autre poste',
  pc_secours: 'Poste de commandement de secours',
};
const erreur = (m) => { throw new ErreurMetier(m); };

function creerCodeEnrolement(db, u, { type, nom }) {
  if (!TYPES_POSTE[type]) erreur('Type de poste inconnu.');
  const code = codeNumerique(6);
  db.run('INSERT INTO codes_enrolement (code_hash, type, nom, expire_le, cree_par) VALUES (?,?,?,?,?)',
    hacherCode(code), type, (nom || TYPES_POSTE[type]).slice(0, 60), iso(ajouterMinutes(maintenant(), 15)), u.id);
  auditer(db, { utilisateurId: u.id, action: 'code_enrolement', details: { type, nom } });
  return code;
}

function enroler(db, code, ip) {
  const c = db.get('SELECT * FROM codes_enrolement WHERE code_hash = ? AND utilise = 0 AND expire_le > ?', hacherCode(String(code || '').trim()), iso());
  if (!c) { auditer(db, { action: 'enrolement_refuse', ip }); erreur('Code d’enrôlement invalide ou expiré.'); }
  const j = jeton(32);
  db.run('UPDATE codes_enrolement SET utilise = 1 WHERE id = ?', c.id);
  const id = Number(db.run('INSERT INTO postes (nom, type, jeton_hash, cree_le, cree_par, derniere_ip) VALUES (?,?,?,?,?,?)',
    c.nom, c.type, hacherCode(j), iso(), c.cree_par, ip || null).lastInsertRowid);
  auditer(db, { utilisateurId: c.cree_par, action: 'poste_enrole', cible: c.nom, details: { type: c.type }, ip });
  return { id, nom: c.nom, type: c.type, jeton: j };
}

function parJeton(db, j) {
  const p = j && db.get('SELECT * FROM postes WHERE jeton_hash = ?', hacherCode(String(j)));
  if (!p || p.revoque) erreur('Clé de poste inconnue ou révoquée.');
  return p;
}

function presence(db, j, ip) {
  const p = parJeton(db, j);
  db.run('UPDATE postes SET dernier_contact_le = ?, derniere_ip = ? WHERE id = ?', iso(), ip || p.derniere_ip, p.id);
  return p;
}

// Ticket à usage unique (60 s) : le lanceur ouvre le navigateur sans exposer le jeton de la clé.
function ticket(db, j, ip) {
  const p = presence(db, j, ip);
  const t = jeton(24);
  db.run('INSERT INTO tickets_poste (ticket_hash, poste_id, expire_le) VALUES (?,?,?)', hacherCode(t), p.id, iso(ajouterMinutes(maintenant(), 1)));
  return t;
}
function consommerTicket(db, t) {
  const r = db.get('SELECT * FROM tickets_poste WHERE ticket_hash = ? AND utilise = 0 AND expire_le > ?', hacherCode(String(t || '')), iso());
  if (!r) return null;
  db.run('UPDATE tickets_poste SET utilise = 1 WHERE ticket_hash = ?', r.ticket_hash);
  const p = db.get('SELECT * FROM postes WHERE id = ? AND revoque = 0', r.poste_id);
  return p || null;
}

// Cookie de poste signé (identifie l'ordinateur, pas la personne).
function secret(db) {
  let s = db.param('secret_postes');
  if (!s) { s = crypto.randomBytes(32).toString('hex'); db.run('INSERT OR REPLACE INTO parametres (cle, valeur) VALUES (?,?)', 'secret_postes', s); }
  return s;
}
const signerPoste = (db, id) => `${id}.${crypto.createHmac('sha256', secret(db)).update(String(id)).digest('base64url')}`;
function lirePoste(db, valeur) {
  const [id, sig] = String(valeur || '').split('.');
  if (!id || !sig) return null;
  const attendu = crypto.createHmac('sha256', secret(db)).update(String(id)).digest('base64url');
  if (sig.length !== attendu.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(attendu))) return null;
  return db.get('SELECT * FROM postes WHERE id = ? AND revoque = 0', Number(id)) || null;
}

function liste(db) {
  return db.all('SELECT * FROM postes ORDER BY revoque, type, nom').map((p) => ({
    ...p, enLigne: !p.revoque && p.dernier_contact_le && minutesDepuis(p.dernier_contact_le) < 0.75,
  }));
}
function revoquer(db, u, id) {
  db.run('UPDATE postes SET revoque = 1 WHERE id = ?', Number(id));
  auditer(db, { utilisateurId: u.id, action: 'poste_revoque', cible: String(id) });
}

module.exports = { TYPES_POSTE, creerCodeEnrolement, enroler, parJeton, presence, ticket, consommerTicket, signerPoste, lirePoste, liste, revoquer };
