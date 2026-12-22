// Contrôles d'accès communs aux routes.
'use strict';
const { aRole, ROLES_MAIRIE, ROLES_NOMINATIFS } = require('../services/socle');

function refuser(message = 'Accès non autorisé pour votre profil.') {
  const e = new Error(message); e.statut = 403; return e;
}

function exiger(...roles) {
  return (req, res, next) => (aRole(req.u, ...roles) ? next() : next(refuser()));
}

// Membre de l'ASSDCA (ni mairie ni autorité).
function membreAssdca(req, res, next) { // (les secouristes du poste de secours sont membres de l'ASSDCA)
  if (!req.u.commune_id && !aRole(req.u, 'autorite', ...ROLES_MAIRIE)) return next();
  next(refuser());
}

// Accès à un dispositif côté ASSDCA : renseigne req.d.
function dispositif(req, res, next) {
  const d = req.app.locals.db.get('SELECT * FROM demandes WHERE id = ?', Number(req.params.id));
  if (!d) return next(refuser('Dispositif introuvable.'));
  req.d = d;
  next();
}

// Une mairie n'accède qu'à ses propres demandes.
function demandeMairie(req, res, next) {
  const d = req.app.locals.db.get('SELECT * FROM demandes WHERE id = ? AND commune_id = ?', Number(req.params.id), req.u.commune_id);
  if (!d) return next(refuser('Demande introuvable.'));
  req.d = d;
  next();
}

const voitNominatif = (u, d) => aRole(u, ...ROLES_NOMINATIFS) || (d && d.chef_dispositif_id === u.id);
const estChef = (u, d) => aRole(u, 'admin', 'cadre_astreinte') || (d && d.chef_dispositif_id === u.id);

module.exports = { exiger, membreAssdca, dispositif, demandeMairie, voitNominatif, estChef, refuser };
