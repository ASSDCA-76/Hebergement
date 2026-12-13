// API utilisée par le mode hors connexion (ENR-10) : contexte du dispositif et synchronisation sans perte.
'use strict';
const { BESOINS } = require('../services/socle');
const imp = require('../services/impliques');
const { membreAssdca, dispositif, voitNominatif, refuser } = require('./acces');

module.exports = (app) => {
  const db = app.locals.db;
  const nominatif = (req, res, next) => (voitNominatif(req.u, req.d) ? next() : next(refuser()));

  app.get('/hors-ligne/:id', membreAssdca, dispositif, nominatif, (req, res) => res.redirect(`/static/hors-ligne.html?d=${req.d.id}`));

  app.get('/api/dispositif/:id/contexte', membreAssdca, dispositif, nominatif, (req, res) => {
    res.json({ id: req.d.id, reference: req.d.reference, exercice: !!req.d.exercice, besoins: BESOINS, utilisateur: req.u.nom });
  });

  // Chaque fiche porte un identifiant généré sur l'appareil : un renvoi ne crée jamais de doublon.
  app.post('/api/sync/:id', membreAssdca, dispositif, nominatif, (req, res) => {
    const liste = Array.isArray(req.body.enregistrements) ? req.body.enregistrements.slice(0, 500) : [];
    const resultats = liste.map((e) => {
      try {
        if (!e.uid_client) throw new Error('Identifiant local manquant');
        const r = imp.enregistrer(db, req.u, req.d.id, { ...e, hors_connexion: true, besoins: [].concat(e.besoins || []) });
        return { uid_client: e.uid_client, ok: true, id: r.implique.id, doublons: r.doublons.length, deja: !!r.dejaSynchronise };
      } catch (err) {
        return { uid_client: e.uid_client, ok: false, erreur: err.message };
      }
    });
    res.json({ resultats });
  });
};
