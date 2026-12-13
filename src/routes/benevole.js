// Espace bénévole (maquette 5) : alertes, missions, disponibilité, fiches réflexes.
'use strict';
const { html, heure, dateHeure, json } = require('../outils');
const { QUALIFICATIONS, auditer } = require('../services/socle');
const dem = require('../services/demandes');
const { membreAssdca } = require('./acces');

module.exports = (app) => {
  const db = app.locals.db;
  app.get('/benevole', membreAssdca, (req, res) => {
    const u = req.u;
    const alertes = db.all(`SELECT m.*, d.reference, d.nature, d.nb_personnes, d.exercice, d.statut, c.nom commune, s.nom site, s.adresse
                            FROM mobilisations m JOIN demandes d ON d.id = m.demande_id JOIN communes c ON c.id = d.commune_id LEFT JOIN sites s ON s.id = d.site_id
                            WHERE m.utilisateur_id = ? AND d.statut NOT IN ('cloturee','reorientee') ORDER BY m.id DESC`, u.id);
    const fiches = db.all('SELECT * FROM fiches_reflexes ORDER BY id');
    res.rendre({ titre: 'Mon espace bénévole', u, actif: '/benevole', live: '0', corps: html`
      <h1>Bonjour ${u.nom.split(' ')[0]}</h1>
      ${alertes.length ? alertes.map((a) => html`<section class="carte alerte-benevole ${a.reponse === 'en_attente' ? 'urgente' : ''}">
        <h2>${a.exercice ? '[EXERCICE] ' : ''}Mise à l’abri — ${a.commune}</h2>
        <p>${a.nature} · ${a.nb_personnes} personnes · alerte de ${heure(a.alerte_le)}</p>
        ${a.site ? html`<p>Lieu : <strong>${a.site}</strong>, ${a.adresse || ''}</p>` : ''}
        ${a.reponse === 'en_attente' ? html`<a class="btn principal grand" href="/r/${a.jeton}">Répondre à l’alerte</a>`
    : html`<p>Votre réponse : <strong>${a.reponse === 'disponible' ? `disponible${a.heure_arrivee ? `, arrivée ${a.heure_arrivee}` : ''}` : 'indisponible'}</strong> — <a href="/r/${a.jeton}">modifier</a></p>`}
        ${a.reponse === 'disponible' ? html`<p><a class="btn" href="/pc/${a.demande_id}">Ouvrir la mission</a> <a class="btn discret" href="/hors-ligne/${a.demande_id}">Enregistrement hors connexion</a></p>` : ''}
      </section>`) : html`<section class="carte"><p class="muted">Aucune alerte en cours.</p></section>`}
      <section class="carte"><h2>Ma disponibilité</h2>
        <form method="post" action="/benevole/disponibilite" class="ligne"><select name="disponibilite" aria-label="Disponibilité">
          ${[['disponible', 'Disponible pour être alerté'], ['indisponible', 'Indisponible (je ne serai pas alerté)']].map(([k, l]) => html`<option value="${k}" ${u.disponibilite === k ? 'selected' : ''}>${l}</option>`)}
        </select><button class="btn">Enregistrer</button></form>
        <p class="petit">Qualifications : ${json(u.qualifications).map((q) => QUALIFICATIONS[q] || q).join(', ') || '—'}</p></section>
      <section class="carte"><h2>Fiches réflexes</h2>${fiches.map((f) => html`<details><summary>${f.titre}</summary><ol>${json(f.items).map((x) => html`<li>${x}</li>`)}</ol></details>`)}</section>` });
  });
  app.post('/benevole/disponibilite', membreAssdca, (req, res) => {
    const v = req.body.disponibilite === 'indisponible' ? 'indisponible' : 'disponible';
    db.run('UPDATE utilisateurs SET disponibilite = ? WHERE id = ?', v, req.u.id);
    auditer(db, { utilisateurId: req.u.id, action: 'disponibilite', details: { v } });
    req.flash('Disponibilité enregistrée.', 'succes');
    res.redirect('/benevole');
  });
};
