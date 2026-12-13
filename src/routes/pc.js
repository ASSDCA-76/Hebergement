// Poste de commandement ASSDCA : demandes entrantes, décision, mobilisation, main courante, messagerie.
'use strict';
const express = require('express');
const { html, brut, iso, heure, dateHeure, json, minutesDepuis } = require('../outils');
const { aRole, astreinteEnCours, QUALIFICATIONS, mainCourante } = require('../services/socle');
const dem = require('../services/demandes');
const imp = require('../services/impliques');
const { exiger, membreAssdca, dispositif, estChef } = require('./acces');
const { navDispositif, badgeDemande, chiffre, mainCouranteListe, chronologieDemande } = require('../vues/gabarit');
const { vuePointSituation } = require('./mairie');

const CADRES = ['cadre_astreinte', 'admin', 'chef_dispositif'];

module.exports = (app) => {
  const db = app.locals.db;
  const r = express.Router();
  r.use(membreAssdca);

  r.get('/', (req, res) => {
    const actives = db.all(`SELECT d.*, c.nom commune FROM demandes d JOIN communes c ON c.id = d.commune_id
                            WHERE d.statut NOT IN ('cloturee','reorientee') ORDER BY d.statut = 'transmise' DESC, d.id DESC`);
    const recentes = db.all(`SELECT d.*, c.nom commune FROM demandes d JOIN communes c ON c.id = d.commune_id
                             WHERE d.statut IN ('cloturee','reorientee') ORDER BY d.id DESC LIMIT 10`);
    const astreinte = astreinteEnCours(db);
    const lots = db.all('SELECT * FROM lots');
    res.rendre({ titre: 'Dispositifs', u: req.u, actif: '/pc', live: '0', corps: html`
      <h1>Dispositifs</h1>
      <div class="grille-2">
        <section class="carte"><h2>Astreinte en cours</h2>${astreinte.length ? html`<ul>${astreinte.map((a) => html`<li>${a.rang === 1 ? 'Titulaire' : 'Suppléant'} : <strong>${a.nom}</strong> — ${a.telephone}</li>`)}</ul>` : html`<p class="message erreur">Aucun cadre d’astreinte en cours !</p>`}</section>
        <section class="carte"><h2>Lots</h2><ul>${lots.map((l) => html`<li>${l.nom} : <span class="badge ${l.statut === 'disponible' ? 'vert' : l.statut === 'engage' ? 'orange' : 'rouge'}">${l.statut}</span></li>`)}</ul></section>
      </div>
      <section class="carte"><h2>En cours</h2>
      ${actives.length ? html`<table><thead><tr><th>Référence</th><th>Commune</th><th>Nature</th><th>Personnes</th><th>Transmise</th><th>Statut</th><th></th></tr></thead><tbody>
      ${actives.map((d) => html`<tr class="${d.statut === 'transmise' ? 'urgent' : ''}"><td>${d.reference}${d.exercice ? html` <span class="badge violet">Exercice</span>` : ''}</td><td>${d.commune}</td><td>${d.nature}</td><td>${d.nb_personnes}</td>
        <td>${heure(d.transmise_le)}${d.statut === 'transmise' ? html` <span class="chrono" data-depuis="${d.transmise_le}"></span>` : ''}</td><td>${badgeDemande(d.statut)}</td><td><a class="btn" href="/pc/${d.id}">Ouvrir</a></td></tr>`)}
      </tbody></table>` : html`<p class="muted">Aucun dispositif en cours.</p>`}</section>
      ${recentes.length ? html`<section class="carte"><h2>Terminés</h2><ul>${recentes.map((d) => html`<li><a href="/pc/${d.id}">${d.reference}</a> — ${d.commune} — ${badgeDemande(d.statut)}</li>`)}</ul></section>` : ''}` });
  });

  // ---------- Synthèse et décision (maquette 4, partie gauche) ----------
  r.get('/:id', dispositif, (req, res) => {
    const d = req.d;
    const c = db.get('SELECT * FROM communes WHERE id = ?', d.commune_id);
    const demandeur = db.get('SELECT nom, telephone, qualite FROM utilisateurs WHERE id = ?', d.demandeur_id);
    const site = d.site_id ? db.get('SELECT * FROM sites WHERE id = ?', d.site_id) : null;
    const chef = d.chef_dispositif_id ? db.get('SELECT nom, telephone FROM utilisateurs WHERE id = ?', d.chef_dispositif_id) : null;
    const eff = dem.effectifs(db, d.id);
    const cpt = imp.compteurs(db, d.id);
    const cadre = aRole(req.u, ...CADRES);
    const enDecision = ['transmise', 'prise_en_compte'].includes(d.statut);
    const ps = db.get('SELECT * FROM points_situation WHERE demande_id = ? ORDER BY id DESC LIMIT 1', d.id);
    res.rendre({ titre: d.reference, u: req.u, actif: '/pc', demande: d, live: d.id, large: true, sousNav: navDispositif(d, req.u, ''), corps: html`
      ${d.statut === 'transmise' ? html`<div class="message erreur grand">Demande non prise en compte depuis <span class="chrono" data-depuis="${d.transmise_le}"></span> — accusez réception.</div>` : ''}
      <div class="grille-2">
        <section class="carte"><h2>Demande de concours</h2>
          <dl class="recap"><dt>Commune</dt><dd>${c.nom}</dd><dt>Demandeur</dt><dd>${demandeur.nom} (${demandeur.qualite || '—'}) — <a href="tel:${demandeur.telephone}">${demandeur.telephone}</a></dd>
          <dt>Événement</dt><dd>${d.nature}</dd><dt>Personnes estimées</dt><dd><strong>${d.nb_personnes}</strong></dd><dt>Vulnérabilités</dt><dd>${d.vulnerabilites || '—'}</dd>
          <dt>Durée prévisible</dt><dd>${d.duree_previsible || '—'}</dd>
          <dt>Site</dt><dd>${site ? html`${site.nom} — ${site.adresse || ''}<br><span class="petit">${site.capacite || '?'} places · ${site.acces || ''} · ${site.sanitaires || ''} · gardien : ${site.contact_gardien || '—'}</span>` : d.site_libre || '—'}</dd>
          <dt>Contact sur place</dt><dd>${d.contact_sur_place || '—'}</dd><dt>Services engagés</dt><dd>${d.services_engages || '—'}</dd><dt>PCS</dt><dd>${d.etat_pcs || '—'}</dd>
          ${d.motif ? html`<dt>Motif / précisions</dt><dd>${d.motif}</dd>` : ''}</dl>
        </section>
        <section class="carte">
          ${cadre && enDecision ? html`<h2>Décision du cadre d’astreinte</h2>
            <ol class="pas">
              <li class="${d.accuse_le ? 'fait' : ''}">${d.accuse_le ? html`Accusé de réception à ${heure(d.accuse_le)}` : html`<form method="post" action="/pc/${d.id}/accuser"><button class="btn principal grand">Accuser réception</button></form>`}</li>
              <li class="${d.rappel_le ? 'fait' : ''}">${d.rappel_le ? html`Mairie rappelée à ${heure(d.rappel_le)}` : html`<form method="post" action="/pc/${d.id}/rappel" class="pile">
                <p>Rappelez <a href="tel:${demandeur.telephone}">${demandeur.nom} — ${demandeur.telephone}</a> pour authentifier la demande.</p>
                <input name="compte_rendu" placeholder="Compte rendu de l’appel (facultatif)" aria-label="Compte rendu"><button class="btn">Rappel effectué</button></form>`}</li>
              <li><form method="post" action="/pc/${d.id}/accepter" class="ligne"><label>Effectif bénévoles<input type="number" name="effectif" min="1" value="${dem.effectifPropose(d.nb_personnes)}"></label>
                <button class="btn principal" ${d.rappel_le ? '' : 'disabled'}>Accepter</button></form></li>
            </ol>
            <details><summary>Demander des précisions</summary><form method="post" action="/pc/${d.id}/precisions" class="ligne"><input name="question" required placeholder="Question à la mairie"><button class="btn">Envoyer</button></form></details>
            <details><summary>Réorienter la demande</summary><form method="post" action="/pc/${d.id}/reorienter" class="pile"><input name="motif" required placeholder="Motif (tracé et transmis à la mairie)"><button class="btn danger">Réorienter</button></form></details>`
    : html`<h2>Chronologie</h2>${chronologieDemande(dem.chronologie(d))}`}
        </section>
      </div>
      <div class="grille-3">
        <section class="carte"><h2>Équipe</h2><div class="chiffres">${chiffre(`${eff.disponibles}/${d.effectif_demande || '—'}`, 'confirmés / demandés', eff.disponibles >= (d.effectif_demande || 1) ? 'ok' : 'attention')}${chiffre(eff.enAttente, 'sans réponse')}</div>
          <p>Chef de dispositif : ${chef ? html`<strong>${chef.nom}</strong> — ${chef.telephone}` : html`<em>non désigné</em>`}</p><a href="/pc/${d.id}/mobilisation" class="btn">Mobilisation</a></section>
        <section class="carte"><h2>Centre</h2><div class="chiffres">${chiffre(cpt.presents, 'présents')}${chiffre(cpt.foyers, 'foyers')}${chiffre(cpt.nonRetrouves, 'non retrouvés', cpt.nonRetrouves ? 'alerte' : '')}</div><a href="/pc/${d.id}/centre" class="btn">Pilotage du centre</a></section>
        <section class="carte"><h2>Dernier point de situation</h2>${ps ? html`<p>${dateHeure(ps.genere_le)}${ps.transmis_le ? ' — transmis à la mairie' : ''}</p>` : html`<p class="muted">Aucun.</p>`}
          ${estChef(req.u, d) && !['transmise', 'prise_en_compte', 'reorientee', 'cloturee'].includes(d.statut) ? html`<form method="post" action="/pc/${d.id}/point-situation"><button class="btn">Générer et transmettre</button></form>` : ''}
          <a href="/pc/${d.id}/points">Tous les points</a></section>
      </div>` });
  });

  r.post('/:id/accuser', dispositif, exiger(...CADRES), (req, res) => { dem.accuserReception(db, req.u, req.d.id); res.redirect(`/pc/${req.d.id}`); });
  r.post('/:id/rappel', dispositif, exiger(...CADRES), (req, res) => { dem.enregistrerRappel(db, req.u, req.d.id, req.body.compte_rendu); res.redirect(`/pc/${req.d.id}`); });
  r.post('/:id/accepter', dispositif, exiger(...CADRES), (req, res) => {
    dem.accepter(db, req.u, req.d.id, { effectif: req.body.effectif });
    req.flash('Demande acceptée. Lancez maintenant la mobilisation.', 'succes');
    res.redirect(`/pc/${req.d.id}/mobilisation`);
  });
  r.post('/:id/precisions', dispositif, exiger(...CADRES), (req, res) => { dem.demanderPrecisions(db, req.u, req.d.id, req.body.question); res.redirect(`/pc/${req.d.id}`); });
  r.post('/:id/reorienter', dispositif, exiger(...CADRES), (req, res) => { dem.reorienter(db, req.u, req.d.id, req.body.motif); res.redirect(`/pc/${req.d.id}`); });

  // ---------- Mobilisation (maquette 4, partie droite) ----------
  r.get('/:id/mobilisation', dispositif, (req, res) => {
    const d = req.d;
    const liste = db.all(`SELECT m.*, u.nom, u.telephone, u.qualifications FROM mobilisations m JOIN utilisateurs u ON u.id = m.utilisateur_id
                          WHERE demande_id = ? ORDER BY m.reponse = 'disponible' DESC, m.reponse = 'en_attente' DESC, u.nom`, d.id);
    const eff = dem.effectifs(db, d.id);
    const cadres = db.all(`SELECT u.* FROM utilisateurs u WHERE commune_id IS NULL AND actif = 1 AND (roles LIKE '%chef_dispositif%' OR roles LIKE '%cadre_astreinte%' OR qualifications LIKE '%cadre%') ORDER BY nom`);
    const cadre = aRole(req.u, ...CADRES);
    const pct = d.effectif_demande ? Math.min(100, Math.round((eff.disponibles / d.effectif_demande) * 100)) : 0;
    res.rendre({ titre: `Mobilisation ${d.reference}`, u: req.u, demande: d, live: d.id, large: true, actif: '/pc', sousNav: navDispositif(d, req.u, '/mobilisation'), corps: html`
      <div class="grille-2">
        <section class="carte"><h2>Effectif</h2>
          <div class="jauge"><div style="width:${pct}%"></div></div>
          <p><strong>${eff.disponibles}</strong> confirmé(s) pour <strong>${d.effectif_demande || '—'}</strong> demandé(s) · ${eff.enAttente} sans réponse · ${eff.indisponibles} indisponible(s) · ${eff.surSite} sur site</p>
          ${cadre && ['acceptee', 'engagee', 'operationnelle'].includes(d.statut) ? html`<form method="post" action="/pc/${d.id}/mobiliser" class="pile">
            <fieldset><legend>Alerter les bénévoles qualifiés et disponibles</legend>
            ${Object.entries(QUALIFICATIONS).map(([k, l]) => html`<label class="case"><input type="checkbox" name="qualifications" value="${k}" ${['accueil', 'logistique', 'securite'].includes(k) ? 'checked' : ''}> ${l}</label>`)}</fieldset>
            <button class="btn principal">Envoyer l’alerte (SMS + notification)</button></form>` : ''}
        </section>
        <section class="carte"><h2>Chef de dispositif</h2>
          ${cadre ? html`<form method="post" action="/pc/${d.id}/chef" class="ligne"><select name="chef_id" aria-label="Chef de dispositif">${cadres.map((c) => html`<option value="${c.id}"${c.id === d.chef_dispositif_id ? brut(' selected') : ''}>${c.nom}</option>`)}</select><button class="btn">Désigner</button></form>` : ''}
          <p class="petit muted">La mairie reçoit automatiquement ses coordonnées.</p>
        </section>
      </div>
      <section class="carte"><h2>Réponses</h2><table><thead><tr><th>Bénévole</th><th>Qualifications</th><th>Réponse</th><th>Arrivée prévue</th><th>Relances</th><th>Sur site</th></tr></thead><tbody>
      ${liste.map((m) => html`<tr><td>${m.nom}<br><a class="petit" href="tel:${m.telephone}">${m.telephone}</a></td><td class="petit">${json(m.qualifications).map((q) => QUALIFICATIONS[q] || q).join(', ')}</td>
        <td><span class="badge ${m.reponse === 'disponible' ? 'vert' : m.reponse === 'indisponible' ? 'gris' : 'orange'}">${m.reponse === 'en_attente' ? 'En attente' : m.reponse === 'disponible' ? 'Disponible' : 'Indisponible'}</span>${m.repondu_le ? html` <span class="petit">${heure(m.repondu_le)}</span>` : ''}</td>
        <td>${m.heure_arrivee || '—'}</td><td>${m.relances}</td>
        <td>${m.reponse === 'disponible' ? html`<form method="post" action="/pc/${d.id}/sur-site/${m.id}"><button class="btn discret">${m.sur_site ? 'Parti' : 'Arrivé'}</button></form>` : ''}</td></tr>`)}
      </tbody></table></section>` });
  });
  r.post('/:id/mobiliser', dispositif, exiger(...CADRES), (req, res) => {
    const n = dem.mobiliser(db, req.u, req.d.id, { qualifications: [].concat(req.body.qualifications || []) });
    req.flash(`${n} bénévole(s) alerté(s).`, 'succes');
    res.redirect(`/pc/${req.d.id}/mobilisation`);
  });
  r.post('/:id/chef', dispositif, exiger(...CADRES), (req, res) => { dem.designerChef(db, req.u, req.d.id, req.body.chef_id); res.redirect(`/pc/${req.d.id}/mobilisation`); });
  r.post('/:id/sur-site/:mid', dispositif, (req, res) => {
    const m = db.get('SELECT m.*, u.nom FROM mobilisations m JOIN utilisateurs u ON u.id = m.utilisateur_id WHERE m.id = ? AND demande_id = ?', Number(req.params.mid), req.d.id);
    if (!m) throw new dem.ErreurMetier('Bénévole introuvable.');
    db.run('UPDATE mobilisations SET sur_site = ? WHERE id = ?', m.sur_site ? 0 : 1, m.id);
    mainCourante(db, req.d.id, `${m.nom} ${m.sur_site ? 'a quitté le site' : 'est arrivé(e) sur site'}.`, { auteurId: req.u.id, categorie: 'equipe' });
    res.redirect(`/pc/${req.d.id}/mobilisation`);
  });

  // ---------- Main courante, messagerie, points de situation ----------
  r.get('/:id/main-courante', dispositif, (req, res) => {
    const d = req.d;
    const entrees = db.all('SELECT m.*, u.nom auteur FROM main_courante m LEFT JOIN utilisateurs u ON u.id = m.auteur_id WHERE demande_id = ? ORDER BY horodatage DESC, m.id DESC', d.id);
    res.rendre({ titre: 'Main courante', u: req.u, demande: d, live: d.id, actif: '/pc', sousNav: navDispositif(d, req.u, '/main-courante'), corps: html`
      <section class="carte"><form method="post" action="/pc/${d.id}/main-courante" class="ligne">
        <select name="categorie" aria-label="Catégorie"><option value="">Information</option><option value="decision">Décision</option><option value="alerte">Alerte</option><option value="equipe">Équipe</option><option value="incident">Incident</option></select>
        <input name="texte" required placeholder="Nouvel événement (faits, sans mention médicale)" aria-label="Événement"><button class="btn principal">Consigner</button></form>
        <p class="petit muted">Les entrées sont horodatées et ne peuvent plus être modifiées. Pour corriger, ajoutez une entrée rectificative.</p></section>
      <section class="carte">${mainCouranteListe(entrees)}</section>
      <p><a class="btn discret" href="/pc/${d.id}/main-courante/export">Exporter (CSV)</a></p>` });
  });
  r.post('/:id/main-courante', dispositif, (req, res) => {
    if (!req.body.texte) throw new dem.ErreurMetier('Texte vide.');
    mainCourante(db, req.d.id, req.body.texte, { auteurId: req.u.id, source: 'manuel', categorie: req.body.categorie || null });
    res.redirect(`/pc/${req.d.id}/main-courante`);
  });
  r.get('/:id/main-courante/export', dispositif, (req, res) => {
    const lignes = db.all('SELECT m.horodatage, m.source, m.categorie, u.nom, m.texte FROM main_courante m LEFT JOIN utilisateurs u ON u.id = m.auteur_id WHERE demande_id = ? ORDER BY horodatage', req.d.id);
    const csv = ['horodatage;source;categorie;auteur;texte', ...lignes.map((l) => [l.horodatage, l.source, l.categorie || '', l.nom || '', `"${String(l.texte).replace(/"/g, '""')}"`].join(';'))].join('\n');
    require('../services/socle').auditer(db, { utilisateurId: req.u.id, action: 'export_main_courante', cible: req.d.reference });
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="main-courante-${req.d.reference}.csv"`).send('﻿' + csv);
  });

  r.get('/:id/messagerie', dispositif, (req, res) => {
    const d = req.d;
    const messages = db.all('SELECT m.*, u.nom FROM messages m LEFT JOIN utilisateurs u ON u.id = m.auteur_id WHERE demande_id = ? ORDER BY horodatage', d.id);
    res.rendre({ titre: 'Messagerie mairie', u: req.u, demande: d, live: d.id, actif: '/pc', sousNav: navDispositif(d, req.u, '/messagerie'), corps: html`
      <section class="carte"><h2>Échanges avec la mairie</h2><div class="fil">${messages.map((m) => html`<div class="bulle ${m.cote === 'pc' ? 'mairie' : 'pc'}"><small>${m.nom} — ${dateHeure(m.horodatage)}</small><p>${m.texte}</p></div>`)}</div>
      <form method="post" action="/pc/${d.id}/messagerie" class="ligne"><input name="texte" required placeholder="Message à la mairie" aria-label="Message"><button class="btn principal">Envoyer</button></form>
      <p class="petit muted">Les échanges sont versés automatiquement à la main courante.</p></section>` });
  });
  r.post('/:id/messagerie', dispositif, (req, res) => { dem.envoyerMessage(db, req.u, req.d.id, req.body.texte, 'pc'); res.redirect(`/pc/${req.d.id}/messagerie`); });

  r.post('/:id/point-situation', dispositif, (req, res) => {
    if (!estChef(req.u, req.d)) throw Object.assign(new Error('Réservé au chef de dispositif.'), { statut: 403 });
    require('../services/centre').genererPointSituation(db, req.u, req.d.id, { commentaire: req.body.commentaire || '' });
    req.flash('Point de situation généré et transmis à la mairie.', 'succes');
    res.redirect(req.get('referer') || `/pc/${req.d.id}`);
  });
  r.get('/:id/points', dispositif, (req, res) => {
    const pts = db.all('SELECT * FROM points_situation WHERE demande_id = ? ORDER BY id DESC', req.d.id);
    res.rendre({ titre: 'Points de situation', u: req.u, demande: req.d, actif: '/pc', sousNav: navDispositif(req.d, req.u, ''), corps: html`<h1>Points de situation</h1>${pts.map(vuePointSituation)}` });
  });

  app.use('/pc', r);

  // ---------- Lecture autorité (option) ----------
  app.get('/autorite', exiger('autorite', 'admin'), (req, res) => {
    const actives = db.all(`SELECT d.*, c.nom commune FROM demandes d JOIN communes c ON c.id = d.commune_id WHERE d.statut NOT IN ('cloturee','reorientee') AND d.exercice = 0 ORDER BY d.id DESC`);
    res.rendre({ titre: 'Dispositifs en cours', u: req.u, actif: '/autorite', corps: html`<h1>Dispositifs d’hébergement d’urgence en cours</h1>
      ${actives.length ? actives.map((d) => {
    const ps = db.get('SELECT * FROM points_situation WHERE demande_id = ? AND transmis_le IS NOT NULL ORDER BY id DESC LIMIT 1', d.id);
    return html`<section class="carte"><h2>${d.reference} — ${d.commune} ${badgeDemande(d.statut)}</h2><p>${d.nature}, transmise le ${dateHeure(d.transmise_le)}.</p>${ps ? vuePointSituation(ps) : html`<p class="muted">Pas encore de point de situation.</p>`}</section>`;
  }) : html`<p class="muted">Aucun dispositif en cours.</p>`}` });
  });
};
