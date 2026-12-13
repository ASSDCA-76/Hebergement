// Réponse à l'alerte de mobilisation depuis le lien SMS : un geste, sans connexion (MOB-06).
// Le lien porte un jeton aléatoire propre au bénévole et au dispositif ; il ne donne accès à aucune donnée d'impliqué.
'use strict';
const { html, heure } = require('../outils');
const dem = require('../services/demandes');
const { page } = require('../vues/gabarit');

module.exports = (app) => {
  const db = app.locals.db;
  const charger = (j) => db.get(`SELECT m.*, d.reference, d.nature, d.nb_personnes, d.exercice, d.statut, c.nom commune, s.nom site, s.adresse, u.nom
                                FROM mobilisations m JOIN demandes d ON d.id = m.demande_id JOIN communes c ON c.id = d.commune_id
                                LEFT JOIN sites s ON s.id = d.site_id JOIN utilisateurs u ON u.id = m.utilisateur_id WHERE m.jeton = ?`, String(j));
  const vue = (m, message) => html`<section class="carte etroite alerte-benevole urgente">
    <h1>${m.exercice ? '[EXERCICE] ' : ''}Alerte ASSDCA</h1>
    <p><strong>Mise à l’abri — ${m.commune}</strong><br>${m.nature} · ${m.nb_personnes} personnes${m.site ? html`<br>Lieu : ${m.site}, ${m.adresse || ''}` : ''}</p>
    ${message ? html`<div class="message succes">${message}</div>` : ''}
    <p>${m.nom}, êtes-vous disponible ?</p>
    <form method="post" class="pile">
      <label>Heure d’arrivée prévue<input type="time" name="heure_arrivee" value="${m.heure_arrivee || ''}"></label>
      <button name="reponse" value="disponible" class="btn principal grand">✔ Je suis disponible</button>
      <button name="reponse" value="indisponible" class="btn grand">✖ Indisponible</button>
    </form>
    ${m.reponse !== 'en_attente' ? html`<p class="petit">Réponse enregistrée à ${heure(m.repondu_le)} : ${m.reponse}.</p>` : ''}
  </section>`;
  app.get('/r/:jeton', (req, res) => {
    const m = charger(req.params.jeton);
    if (!m || ['cloturee', 'reorientee'].includes(m.statut)) return res.status(404).send(String(page({ titre: 'Alerte', corps: html`<section class="carte etroite"><h1>Alerte terminée ou lien invalide</h1></section>` })));
    res.send(String(page({ titre: 'Alerte ASSDCA', corps: vue(m) })));
  });
  app.post('/r/:jeton', (req, res) => {
    const m0 = charger(req.params.jeton);
    if (!m0) return res.status(404).send('Lien invalide');
    dem.repondreMobilisation(db, req.params.jeton, req.body.reponse, req.body.heure_arrivee);
    const m = charger(req.params.jeton);
    res.send(String(page({ titre: 'Alerte ASSDCA', corps: vue(m, m.reponse === 'disponible' ? 'Merci ! Le cadre d’astreinte voit votre réponse. Consultez votre mission dans votre espace bénévole.' : 'Réponse enregistrée. Merci.') })));
  });
};
