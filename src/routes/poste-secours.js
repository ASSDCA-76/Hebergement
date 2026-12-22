// Poste de secours du CARE : qui y est pris en charge, retour au CARE, transfert hospitalier.
// Aucun dossier médical : le bilan secouriste se fait sur la fiche bilan habituelle, hors de cet outil.
'use strict';
const express = require('express');
const { html, heure, iso, json } = require('../outils');
const { aRole, BESOINS, mainCourante } = require('../services/socle');
const dem = require('../services/demandes');
const imp = require('../services/impliques');
const { membreAssdca, dispositif, estChef, refuser } = require('./acces');
const { navDispositif, badgeImplique } = require('../vues/gabarit');

module.exports = (app) => {
  const db = app.locals.db;
  const r = express.Router();
  r.use(membreAssdca);
  const ps = (req, res, next) => (aRole(req.u, 'poste_secours', 'resp_accueil', 'admin', 'cadre_astreinte') || estChef(req.u, req.d) ? next() : next(refuser('Réservé au poste de secours et au chef de dispositif.')));
  const ouvert = (req, res, next) => (['cloturee', 'reorientee'].includes(req.d.statut) ? next(new dem.ErreurMetier('Dispositif clôturé.')) : next());

  r.get('/:id/poste-secours', dispositif, ps, (req, res) => {
    const d = req.d;
    const presents = db.all(`SELECT i.*, c.numero couchage FROM impliques i LEFT JOIN couchages c ON c.id = i.couchage_id
                             WHERE i.demande_id = ? AND i.fusionne_dans IS NULL AND i.au_poste_secours IS NOT NULL AND i.statut NOT IN ('parti','oriente') ORDER BY i.au_poste_secours`, d.id);
    const attendus = db.all(`SELECT DISTINCT i.*, m.horodatage oriente_le FROM mouvements m JOIN impliques i ON i.id = m.implique_id
                             WHERE i.demande_id = ? AND i.fusionne_dans IS NULL AND m.type = 'orientation_service' AND m.details LIKE '%Poste de secours%'
                             AND i.au_poste_secours IS NULL AND i.statut NOT IN ('parti','oriente') AND m.horodatage > COALESCE((SELECT MAX(horodatage) FROM mouvements x WHERE x.implique_id = i.id AND x.type = 'retour_care'), '')`, d.id);
    const ligne = (i, actions) => html`<tr><td><strong>${i.bracelet}</strong></td><td>${imp.nomAffiche(i)}${i.mineur ? html` <span class="badge bleu">mineur</span>` : ''}</td>
      <td class="petit">${json(i.besoins).map((b) => BESOINS[b]).join(', ')}</td><td>${badgeImplique(i.statut)}</td><td>${actions}</td></tr>`;
    res.rendre({ titre: 'Poste de secours', u: req.u, demande: d, live: d.id, large: true, actif: '/pc', sousNav: navDispositif(d, req.u, '/poste-secours'), corps: html`
      <h1>Poste de secours</h1>
      <div class="message attention">Aucune information médicale dans cet outil. Le bilan se fait sur la fiche bilan habituelle. Urgence vitale : 15 ou 112.</div>
      <section class="carte"><h2>Prendre en charge une personne</h2>
        <form method="post" action="/pc/${d.id}/poste-secours/arrivee" class="ligne"><input name="bracelet" required inputmode="numeric" autofocus data-scan placeholder="N° de bracelet" aria-label="Bracelet">
        <button type="button" class="btn discret" data-scanner>📷 Lire</button><button class="btn principal">Arrivée au poste de secours</button></form>
        <p class="petit muted">Une personne sans bracelet doit d’abord être enregistrée par l’accueil (même en mode rapide).</p></section>
      ${attendus.length ? html`<section class="carte"><h2>Orientées vers le poste de secours (${attendus.length})</h2><table><tbody>
        ${attendus.map((i) => ligne(i, html`<span class="petit">orientée à ${heure(i.oriente_le)}</span>`))}</tbody></table></section>` : ''}
      <section class="carte"><h2>Au poste de secours (${presents.length})</h2>
      ${presents.length ? html`<table><thead><tr><th>Bracelet</th><th>Nom</th><th>Besoins pratiques</th><th>Statut</th><th>Suite</th></tr></thead><tbody>
        ${presents.map((i) => ligne(i, html`<span class="petit">depuis ${heure(i.au_poste_secours)}</span>
          <form method="post" action="/pc/${d.id}/poste-secours/${i.id}/retour" class="enligne"><button class="btn">Retour au CARE</button></form>
          <details><summary>Transfert hospitalier</summary><form method="post" action="/pc/${d.id}/poste-secours/${i.id}/transfert" class="pile">
            <input name="destination" required placeholder="Établissement (ex. CH Dieppe)"><input name="vecteur" placeholder="Vecteur (VSAV, SMUR, ambulance…)">
            <label class="case"><input type="checkbox" name="liberer" value="1"> Libérer son couchage</label><button class="btn danger">Transférer</button></form></details>`))}
      </tbody></table>` : html`<p class="muted">Personne au poste de secours.</p>`}</section>` });
  });

  r.post('/:id/poste-secours/arrivee', dispositif, ps, ouvert, (req, res) => {
    const i = imp.parBracelet(db, req.d.id, req.body.bracelet);
    if (!i) throw new dem.ErreurMetier(`Bracelet ${req.body.bracelet} inconnu : faire enregistrer la personne par l’accueil.`);
    db.run('UPDATE impliques SET au_poste_secours = ? WHERE id = ?', iso(), i.id);
    imp.mouvement(db, i.id, 'poste_secours', 'Pris en charge au poste de secours', req.u.id);
    mainCourante(db, req.d.id, `Poste de secours : prise en charge du bracelet ${i.bracelet}.`, { auteurId: req.u.id });
    req.flash(`Bracelet ${i.bracelet} pris en charge.`, 'succes');
    res.redirect(`/pc/${req.d.id}/poste-secours`);
  });
  const charger = (req) => {
    const i = db.get('SELECT * FROM impliques WHERE id = ? AND demande_id = ?', Number(req.params.iid), req.d.id);
    if (!i) throw refuser('Personne introuvable.');
    return i;
  };
  r.post('/:id/poste-secours/:iid/retour', dispositif, ps, ouvert, (req, res) => {
    const i = charger(req);
    db.run('UPDATE impliques SET au_poste_secours = NULL WHERE id = ?', i.id);
    imp.mouvement(db, i.id, 'retour_care', 'Retour du poste de secours vers le CARE', req.u.id);
    mainCourante(db, req.d.id, `Poste de secours : retour au CARE du bracelet ${i.bracelet}.`, { auteurId: req.u.id });
    res.redirect(`/pc/${req.d.id}/poste-secours`);
  });
  r.post('/:id/poste-secours/:iid/transfert', dispositif, ps, ouvert, (req, res) => {
    const i = charger(req);
    const dest = `${req.body.destination}${req.body.vecteur ? ` (${req.body.vecteur})` : ''}`;
    db.run('UPDATE impliques SET au_poste_secours = NULL WHERE id = ?', i.id);
    imp.orienter(db, req.u, i.id, `Hôpital : ${dest}`, req.body.liberer === '1');
    req.flash(`Transfert du bracelet ${i.bracelet} enregistré. Le foyer sera informé par l’accueil.`, 'succes');
    res.redirect(`/pc/${req.d.id}/poste-secours`);
  });

  app.use('/pc', r);
};
