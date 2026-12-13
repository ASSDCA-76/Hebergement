// Pilotage du centre (maquette 7) : tableau de bord, occupation, cellules, fiches réflexes, évacuation, clôture et bilan.
'use strict';
const express = require('express');
const { html, brut, heure, dateHeure, json } = require('../outils');
const { BESOINS, BESOINS_VULNERABLES } = require('../services/socle');
const dem = require('../services/demandes');
const imp = require('../services/impliques');
const centre = require('../services/centre');
const { membreAssdca, dispositif, estChef, voitNominatif, refuser } = require('./acces');
const { navDispositif, chiffre, mainCouranteListe, badgeImplique } = require('../vues/gabarit');

const ZONES = { familles: 'Familles', adultes: 'Adultes', calme: 'Zone calme et accessible' };

module.exports = (app) => {
  const db = app.locals.db;
  const r = express.Router();
  r.use(membreAssdca);
  const chef = (req, res, next) => (estChef(req.u, req.d) ? next() : next(refuser('Réservé au chef de dispositif.')));

  r.get('/:id/centre', dispositif, (req, res) => {
    const d = req.d;
    const c = imp.compteurs(db, d.id);
    const eff = dem.effectifs(db, d.id);
    const p = imp.plan(db, d.id);
    const nominatif = voitNominatif(req.u, d);
    const restauration = {};
    for (const i of db.all("SELECT besoins FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND statut IN ('enregistre','present','sorti_temporairement')", d.id)) {
      for (const b of json(i.besoins)) restauration[b] = (restauration[b] || 0) + 1;
    }
    const mc = db.all('SELECT m.*, u.nom auteur FROM main_courante m LEFT JOIN utilisateurs u ON u.id = m.auteur_id WHERE demande_id = ? ORDER BY horodatage DESC, m.id DESC LIMIT 12', d.id);
    const alertes = db.all("SELECT * FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND (statut = 'non_retrouve' OR mineur_non_accompagne = 1 OR alerte_retour_le IS NOT NULL AND statut = 'sorti_temporairement')", d.id);
    const ouvert = p.length > 0;
    res.rendre({ titre: `Centre ${d.reference}`, u: req.u, demande: d, live: d.id, large: true, actif: '/pc', sousNav: navDispositif(d, req.u, '/centre'), corps: html`
      ${alertes.length ? html`<div class="message erreur">${alertes.map((i) => html`<div>⚠ ${i.mineur_non_accompagne ? 'Mineur non accompagné' : i.statut === 'non_retrouve' ? 'Non retrouvé' : 'Retour non constaté'} — <a href="/pc/${d.id}/impliques/${i.id}">${nominatif ? imp.nomAffiche(i) : `bracelet ${i.bracelet}`}</a></div>`)}</div>` : ''}
      <div class="chiffres larges">${chiffre(c.presents, 'présents')}${chiffre(c.foyers, 'foyers')}${chiffre(c.mineurs, 'enfants')}${chiffre(c.besoins, 'besoins particuliers')}${chiffre(c.animaux, 'animaux')}${chiffre(c.sortis, 'sortis')}${chiffre(eff.surSite || eff.disponibles, 'bénévoles')}${chiffre(p.filter((x) => !x.implique_id).length, 'couchages libres')}</div>
      ${!ouvert && estChef(req.u, d) ? html`<section class="carte"><h2>Installer le centre</h2>
        <form method="post" action="/pc/${d.id}/centre/ouvrir" class="ligne">
          <label>Familles<input type="number" name="familles" value="20" min="0"></label><label>Adultes<input type="number" name="adultes" value="20" min="0"></label>
          <label>Zone calme et accessible<input type="number" name="calme" value="10" min="0"></label><button class="btn principal">Installer les couchages</button></form>
        <p class="petit">Suivez la fiche réflexe <a href="/pc/${d.id}/fiches#ouverture">« Ouverture du centre »</a>.</p></section>` : ''}
      ${ouvert && !d.operationnelle_le && estChef(req.u, d) ? html`<form method="post" action="/pc/${d.id}/centre/operationnel" class="carte"><button class="btn principal grand">Déclarer le centre opérationnel (notifié à la mairie)</button></form>` : ''}
      <div class="grille-2">
        <section class="carte" id="plan"><h2>Plan d’occupation</h2>
          ${Object.entries(ZONES).map(([z, l]) => {
    const cz = p.filter((x) => x.zone === z);
    if (!cz.length) return '';
    return html`<h3>${l} <span class="petit muted">${cz.filter((x) => x.implique_id).length}/${cz.length}</span></h3>
              <div class="plan">${cz.map((x) => html`<span class="lit ${x.implique_id ? 'occupe' : ''}" title="${x.numero}${x.implique_id && nominatif ? ` — ${imp.nomAffiche(x)}` : ''}">${x.implique_id && nominatif ? html`<a href="/pc/${d.id}/impliques/${x.implique_id}">${x.numero}</a>` : x.numero}</span>`)}</div>`;
  })}
          ${ouvert && estChef(req.u, d) ? html`<details><summary>Ajouter des couchages</summary><form method="post" action="/pc/${d.id}/centre/ajouter" class="ligne"><select name="zone">${Object.entries(ZONES).map(([z, l]) => html`<option value="${z}">${l}</option>`)}</select><input type="number" name="nombre" min="1" value="5"><button class="btn">Ajouter</button></form></details>` : ''}
        </section>
        <section class="carte"><h2>Main courante</h2>${mainCouranteListe(mc)}<a href="/pc/${d.id}/main-courante">Tout voir et saisir</a></section>
      </div>
      <div class="grille-2">
        <section class="carte"><h2>Pour la restauration et le couchage</h2>
          <p class="petit muted">Alimenté automatiquement par les besoins déclarés (cases à cocher).</p>
          <ul>${Object.entries(restauration).map(([k, n]) => html`<li>${BESOINS[k]} : <strong>${n}</strong>${BESOINS_VULNERABLES.includes(k) ? ' (vulnérabilité)' : ''}</li>`)}</ul>
          ${!Object.keys(restauration).length ? html`<p class="muted">Aucun besoin déclaré.</p>` : ''}
          <p><a href="/pc/${d.id}/evacuation" class="btn discret">Liste d’évacuation par zone</a></p>
        </section>
        <section class="carte"><h2>Point de situation</h2>
          ${estChef(req.u, d) ? html`<form method="post" action="/pc/${d.id}/point-situation" class="pile"><textarea name="commentaire" rows="2" placeholder="Commentaire du chef de dispositif (facultatif)"></textarea><button class="btn principal">Générer et transmettre à la mairie</button></form>` : ''}
          <p class="petit">Rappel automatique toutes les ${db.param('intervalle_point_situation_h')} h. <a href="/pc/${d.id}/points">Historique</a></p>
        </section>
      </div>` });
  });

  r.post('/:id/centre/ouvrir', dispositif, chef, (req, res) => { imp.ouvrirCentre(db, req.u, req.d.id, req.body); res.redirect(`/pc/${req.d.id}/centre`); });
  r.post('/:id/centre/operationnel', dispositif, chef, (req, res) => { imp.declarerOperationnel(db, req.u, req.d.id); req.flash('Centre déclaré opérationnel. La mairie est informée.', 'succes'); res.redirect(`/pc/${req.d.id}/centre`); });
  r.post('/:id/centre/ajouter', dispositif, chef, (req, res) => {
    const zone = ZONES[req.body.zone] ? req.body.zone : 'adultes';
    const pre = { familles: 'F', adultes: 'A', calme: 'C' }[zone];
    const n = db.get('SELECT COUNT(*) n FROM couchages WHERE demande_id = ? AND zone = ?', req.d.id, zone).n;
    for (let k = 1; k <= Math.min(100, Number(req.body.nombre) || 0); k++) db.run('INSERT INTO couchages (demande_id, zone, numero) VALUES (?,?,?)', req.d.id, zone, `${pre}${String(n + k).padStart(2, '0')}`);
    res.redirect(`/pc/${req.d.id}/centre`);
  });

  // ---------- Fiches réflexes (CEN-04) ----------
  r.get('/:id/fiches', dispositif, (req, res) => {
    const fiches = centre.fichesAvecEtat(db, req.d.id);
    res.rendre({ titre: 'Fiches réflexes', u: req.u, demande: req.d, live: req.d.id, actif: '/pc', sousNav: navDispositif(req.d, req.u, '/fiches'), corps: html`
      <div class="grille-2">${fiches.map((f) => html`<section class="carte" id="${f.code}"><h2>${f.titre} <span class="petit muted">${f.faits}/${f.items.length}</span></h2>
        <ul class="liste-cases">${f.items.map((it) => html`<li><form method="post" action="/pc/${req.d.id}/fiches/${f.id}/${it.k}">
          <input type="hidden" name="valeur" value="${it.coche ? '0' : '1'}"><button class="case-bouton ${it.coche ? 'coche' : ''}" aria-pressed="${it.coche ? 'true' : 'false'}">${it.coche ? '☑' : '☐'}</button>
          <span>${it.libelle}${it.coche ? html` <small class="muted">— ${it.par}, ${heure(it.le)}</small>` : ''}</span></form></li>`)}</ul></section>`)}</div>` });
  });
  r.post('/:id/fiches/:fiche/:item', dispositif, (req, res) => {
    centre.cocher(db, req.u, req.d.id, req.params.fiche, req.params.item, req.body.valeur === '1');
    res.redirect(`/pc/${req.d.id}/fiches#${db.get('SELECT code FROM fiches_reflexes WHERE id = ?', Number(req.params.fiche)).code}`);
  });

  // ---------- Liste d'évacuation (MVT-07), imprimable et mise en cache hors connexion ----------
  r.get('/:id/evacuation', dispositif, (req, res) => {
    const d = req.d;
    const liste = db.all(`SELECT i.*, c.zone, c.numero FROM impliques i LEFT JOIN couchages c ON c.id = i.couchage_id
                          WHERE i.demande_id = ? AND i.fusionne_dans IS NULL AND i.statut IN ('enregistre','present') ORDER BY c.zone, c.numero`, d.id);
    const nominatif = voitNominatif(req.u, d);
    const parZone = {};
    for (const i of liste) (parZone[i.zone || 'sans'] = parZone[i.zone || 'sans'] || []).push(i);
    res.send(String(html`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Évacuation ${d.reference}</title><link rel="stylesheet" href="/static/app.css"></head>
      <body class="document"><h1>Liste d’évacuation — ${d.reference}</h1><p>Éditée le ${dateHeure(new Date().toISOString())} — ${liste.length} personne(s) présente(s). Les personnes signalées ♿ sont à évacuer en priorité.</p>
      ${Object.entries(parZone).map(([z, ls]) => html`<h2>${ZONES[z] || 'Sans couchage'} (${ls.length})</h2><table><thead><tr><th>✓</th><th>Couchage</th><th>Bracelet</th><th>Nom</th><th>Mineur</th><th>Priorité</th></tr></thead><tbody>
        ${ls.map((i) => { const b = json(i.besoins); return html`<tr><td>☐</td><td>${i.numero || '—'}</td><td>${i.bracelet}</td><td>${nominatif ? imp.nomAffiche(i) : '—'}</td><td>${i.mineur ? 'oui' : ''}</td><td>${b.includes('pmr') || b.includes('fauteuil') ? '♿ ' : ''}${b.includes('appareillage') ? 'appareillage' : ''}</td></tr>`; })}</tbody></table>`)}
      <p class="petit">Après transfert vers un site de repli, lancer un nouveau pointage général pour reconstituer l’effectif.</p><script src="/static/imprimer.js"></script></body></html>`));
  });

  // ---------- Clôture et bilan (CLO) ----------
  r.get('/:id/cloture', dispositif, (req, res) => {
    const d = req.d;
    const restants = imp.aRegulariser(db, d.id);
    const ferm = centre.fichesAvecEtat(db, d.id).find((f) => f.code === 'fermeture');
    const nominatif = voitNominatif(req.u, d);
    res.rendre({ titre: 'Clôture', u: req.u, demande: d, live: d.id, actif: '/pc', sousNav: navDispositif(d, req.u, '/cloture'), corps: html`
      <h1>Levée et clôture</h1>
      ${d.statut === 'cloturee' ? html`<div class="message succes">Dispositif clôturé le ${dateHeure(d.cloturee_le)}.${d.donnees_purgees_le ? ` Données nominatives effacées le ${dateHeure(d.donnees_purgees_le)}.` : ` Les données nominatives seront effacées ${db.param('conservation_jours')} jours après la clôture.`}</div>`
    : d.statut !== 'levee' ? html`<div class="message info">La levée est décidée par l’autorité requérante (la mairie) depuis son espace. Elle sera tracée ici.</div>`
      : html`<div class="message attention">Levée décidée le ${dateHeure(d.levee_le)}. Procédez aux départs puis à la fermeture.</div>`}
      <div class="grille-2">
        <section class="carte"><h2>1. Impliqués à régulariser (${restants.length})</h2>
          ${restants.length ? html`<ul>${restants.map((i) => html`<li><a href="/pc/${d.id}/impliques/${i.id}">${nominatif ? imp.nomAffiche(i) : `Bracelet ${i.bracelet}`}</a> ${badgeImplique(i.statut)}</li>`)}</ul><a class="btn" href="/pc/${d.id}/depart">Traiter les départs</a>` : html`<p>✓ Tous les impliqués sont partis ou orientés.</p>`}</section>
        <section class="carte"><h2>2. Fiche réflexe de fermeture (${ferm.faits}/${ferm.items.length})</h2><a href="/pc/${d.id}/fiches#fermeture" class="btn">Ouvrir la fiche</a></section>
      </div>
      ${d.statut === 'levee' && estChef(req.u, d) ? html`<form method="post" action="/pc/${d.id}/cloture" class="carte pile">
        <h2>3. Clôturer</h2><label>État des lieux de restitution du site<textarea name="etat_des_lieux" rows="3" required placeholder="Constat contradictoire avec le gardien, réserves éventuelles, photographies prises"></textarea></label>
        <button class="btn principal">Clôturer le dispositif</button></form>` : ''}
      <p><a href="/pc/${d.id}/bilan" class="btn">Bilan du dispositif</a> <a href="/pc/${d.id}/lot" class="btn discret">Retour du lot</a></p>` });
  });
  r.post('/:id/cloture', dispositif, chef, (req, res) => {
    centre.cloturer(db, req.u, req.d.id, { etatDesLieux: req.body.etat_des_lieux });
    req.flash('Dispositif clôturé. Pensez à l’inventaire de retour du lot.', 'succes');
    res.redirect(`/pc/${req.d.id}/bilan`);
  });

  r.get('/:id/bilan', dispositif, (req, res) => {
    const b = centre.bilan(db, req.d.id);
    const d = b.demande;
    res.rendre({ titre: `Bilan ${d.reference}`, u: req.u, demande: d, actif: '/pc', sousNav: navDispositif(d, req.u, '/cloture'), corps: html`
      <h1>Bilan — ${d.reference}</h1>
      <div class="chiffres larges">${chiffre(b.compteurs.total, 'personnes accueillies')}${chiffre(b.compteurs.foyers || '—', 'foyers présents')}${chiffre(b.benevoles, 'bénévoles engagés')}${chiffre(b.heuresBenevolat, 'heures de bénévolat')}${chiffre(b.pointsSituation, 'points de situation')}</div>
      <div class="grille-2">
        <section class="carte"><h2>Solutions de sortie</h2><table><tbody>${b.sorties.map((s) => html`<tr><td>${s.solution}</td><td>${s.n}</td></tr>`)}</tbody></table>
          <p>Orientés : ${b.compteurs.orientes}</p></section>
        <section class="carte"><h2>Matériel consommé ou remis</h2><table><tbody>${b.consommation.map((c) => html`<tr><td>${c.designation}</td><td>${c.quantite}</td></tr>`)}</tbody></table></section>
      </div>
      <section class="carte"><h2>Pointages généraux</h2><ul>${b.pointages.map((p) => html`<li>${dateHeure(p.lance_le)} : ${p.effectif_pointe} pointé(s) / ${p.effectif_theorique} attendu(s)</li>`)}</ul></section>
      <section class="carte"><h2>Chronologie (main courante)</h2>${mainCouranteListe(b.mainCourante.slice().reverse())}</section>` });
  });

  app.use('/pc', r);
};
