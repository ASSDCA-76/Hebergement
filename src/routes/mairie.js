// Espace mairie : tableau de bord, déclenchement, suivi, sites d'accueil, habilitations, historique.
'use strict';
const express = require('express');
const { html, brut, iso, date, dateHeure, heure, json } = require('../outils');
const { aRole, ROLES_MAIRIE, auditer, mainCourante } = require('../services/socle');
const dem = require('../services/demandes');
const imp = require('../services/impliques');
const { exiger, demandeMairie } = require('./acces');
const { badgeDemande, chiffre, chronologieDemande } = require('../vues/gabarit');

const ACTIONS_COMMUNE = {
  ouverture: 'Ouvrir le site d’accueil et désigner un agent présent',
  referent: 'Désigner un référent communal joignable',
  transport: 'Organiser le transport des personnes vers le centre',
  restauration: 'Organiser la restauration (repas chauds)',
  liste: 'Transmettre la liste des personnes attendues, si elle existe',
  information: 'Informer la population et la cellule d’information',
};
const LIBELLES_DISPO = { disponible: ['Disponible', 'vert'], engage: ['Engagé', 'orange'], indisponible: ['Indisponible', 'rouge'] };

module.exports = (app) => {
  const r = express.Router();
  const db = app.locals.db;
  r.use(exiger(...ROLES_MAIRIE));

  // ---------- Tableau de bord (maquette 1) ----------
  r.get('/', (req, res) => {
    const u = req.u;
    const c = db.get('SELECT * FROM communes WHERE id = ?', u.commune_id);
    const valide = dem.conventionValide(c);
    const dispo = dem.disponibilite(db);
    const refus = dem.peutDeclencher(db, u);
    const enCours = db.all(`SELECT * FROM demandes WHERE commune_id = ? AND statut NOT IN ('cloturee','reorientee') ORDER BY id DESC`, u.commune_id);
    const sites = db.all('SELECT * FROM sites WHERE commune_id = ? AND actif = 1', u.commune_id);
    const jours = c.convention_fin ? Math.round((new Date(c.convention_fin) - new Date()) / 86400000) : null;
    res.rendre({ titre: 'Espace mairie', u, actif: '/mairie', corps: html`
      <h1>${c.nom}</h1>
      <div class="grille-2">
        <section class="carte declenchement">
          ${!refus ? html`<a class="bouton-declencher" href="/mairie/declencher">Déclencher l’ASSDCA<small>Demande de concours — hébergement d’urgence</small></a>
            <p class="centre"><a href="/mairie/declencher?exercice=1" class="btn discret">Lancer un exercice</a></p>`
    : html`<div class="bouton-declencher inactif" aria-disabled="true">Déclencher l’ASSDCA<small>${refus}</small></div>`}
          <p class="centre petit">Le bouton transmet une demande ; l’ASSDCA vous rappelle sous 5 minutes pour confirmer.<br>
          En cas d’indisponibilité de l’outil : <strong>astreinte ASSDCA ${db.param('numero_astreinte')}</strong></p>
        </section>
        <section class="carte">
          <h2>Disponibilité</h2>
          <dl class="etats">
            <dt>Lot hébergement (50 pers.)</dt><dd><span class="badge ${LIBELLES_DISPO[dispo.lot][1]}">${LIBELLES_DISPO[dispo.lot][0]}</span></dd>
            <dt>Cadre d’astreinte</dt><dd><span class="badge ${LIBELLES_DISPO[dispo.astreinte][1]}">${LIBELLES_DISPO[dispo.astreinte][0]}</span></dd>
          </dl>
          <h2>Convention</h2>
          <p><span class="badge ${valide ? (jours < 60 ? 'orange' : 'vert') : 'rouge'}">${valide ? 'En cours de validité' : 'Non valide'}</span>
          ${c.convention_fin ? html` jusqu’au ${date(c.convention_fin)}${valide && jours < 60 ? html` — <strong>échéance dans ${jours} jours</strong>` : ''}` : ''}</p>
          <p class="petit muted">${c.convention_perimetre || ''}</p>
          <h2>Sites d’accueil</h2>
          <p>${sites.length} site(s) renseigné(s). <a href="/mairie/sites">Mettre à jour</a></p>
        </section>
      </div>
      <section class="carte"><h2>Demandes en cours</h2>
      ${enCours.length ? html`<table><thead><tr><th>Référence</th><th>Transmise</th><th>Nature</th><th>Statut</th><th></th></tr></thead><tbody>
        ${enCours.map((d) => html`<tr><td>${d.reference}${d.exercice ? html` <span class="badge violet">Exercice</span>` : ''}</td><td>${dateHeure(d.transmise_le)}</td><td>${d.nature}</td><td>${badgeDemande(d.statut)}</td><td><a class="btn" href="/mairie/demandes/${d.id}">Suivre</a></td></tr>`)}
      </tbody></table>` : html`<p class="muted">Aucune demande en cours.</p>`}</section>` });
  });

  // ---------- Déclenchement (maquette 2) ----------
  r.get('/declencher', (req, res) => {
    const refus = dem.peutDeclencher(db, req.u);
    if (refus) throw new dem.ErreurMetier(refus);
    const sites = db.all('SELECT * FROM sites WHERE commune_id = ? AND actif = 1', req.u.commune_id);
    const exercice = req.query.exercice === '1';
    res.rendre({ titre: 'Déclencher l’ASSDCA', u: req.u, actif: '/mairie', demande: { exercice }, corps: formulaireDemande(sites, exercice, req.query.retour ? req.query : {}) });
  });

  r.post('/declencher', (req, res) => {
    const b = req.body;
    const exercice = b.exercice === '1';
    const sites = db.all('SELECT * FROM sites WHERE commune_id = ? AND actif = 1', req.u.commune_id);
    if (b.etape === 'recapitulatif') {
      const refus = dem.peutDeclencher(db, req.u);
      if (refus) throw new dem.ErreurMetier(refus);
      if (!b.nature || !(Number(b.nb_personnes) > 0)) {
        return res.rendre({ titre: 'Déclencher l’ASSDCA', u: req.u, demande: { exercice }, alerte: { texte: 'La nature de l’événement et le nombre de personnes sont obligatoires.', type: 'erreur' }, corps: formulaireDemande(sites, exercice, b) });
      }
      const code = dem.envoyerCodeConfirmation(db, req.u);
      return res.rendre({ titre: 'Confirmer la demande', u: req.u, demande: { exercice }, corps: recapitulatif(b, sites, req.u, app.locals.demo ? code : null) });
    }
    try {
      const d = dem.creerDemande(db, req.u, b, { code: b.code, ip: req.ip, confirmerDoublon: b.confirmer_doublon === '1' });
      res.redirect(`/mairie/demandes/${d.id}?nouvelle=1`);
    } catch (e) {
      if (!(e instanceof dem.ErreurMetier)) throw e;
      if (e.doublon) {
        return res.rendre({ titre: 'Demande déjà en cours', u: req.u, demande: { exercice }, corps: html`<section class="carte etroite">
          <h1>Une demande est déjà en cours</h1><div class="message attention">${e.message}</div>
          <p><a class="btn principal" href="/mairie/demandes/${e.doublon.id}">Ouvrir le suivi de ${e.doublon.reference}</a></p>
          <p class="petit">S’il s’agit d’un second événement distinct, vous pouvez transmettre une nouvelle demande. Un nouveau code vous sera envoyé.</p>
          <form method="post">${champsCaches({ ...b, etape: 'recapitulatif' }, ['code', 'confirmer_doublon'])}<button class="btn">Événement distinct : nouvelle demande</button></form>
          </section>` });
      }
      const code = /code/.test(e.message) ? dem.envoyerCodeConfirmation(db, req.u) : null;
      res.rendre({ titre: 'Confirmer la demande', u: req.u, demande: { exercice }, alerte: { texte: `${e.message}${code ? ' Un nouveau code vous a été envoyé.' : ''}`, type: 'erreur' }, corps: recapitulatif(b, sites, req.u, app.locals.demo ? code : null) });
    }
  });

  // ---------- Suivi (maquette 3) ----------
  r.get('/demandes/:id', demandeMairie, (req, res) => {
    const d = req.d;
    const chef = d.chef_dispositif_id ? db.get('SELECT nom, telephone FROM utilisateurs WHERE id = ?', d.chef_dispositif_id) : null;
    const cadre = d.cadre_id ? db.get('SELECT nom, telephone FROM utilisateurs WHERE id = ?', d.cadre_id) : null;
    const c = imp.compteurs(db, d.id);
    const ps = db.get('SELECT * FROM points_situation WHERE demande_id = ? AND transmis_le IS NOT NULL ORDER BY id DESC LIMIT 1', d.id);
    const messages = db.all('SELECT m.*, u.nom FROM messages m LEFT JOIN utilisateurs u ON u.id = m.auteur_id WHERE demande_id = ? ORDER BY horodatage', d.id);
    const faites = new Set(db.all('SELECT code FROM actions_commune WHERE demande_id = ?', d.id).map((x) => x.code));
    const actif = !['cloturee', 'reorientee', 'levee'].includes(d.statut);
    res.rendre({ titre: `Suivi ${d.reference}`, u: req.u, actif: '/mairie', demande: d, live: d.id, alerte: req.query.nouvelle ? { type: 'succes', texte: `Demande ${d.reference} transmise. Le cadre d’astreinte de l’ASSDCA est alerté et va vous rappeler.` } : res.locals.alerte, corps: html`
      <h1>${d.reference} ${badgeDemande(d.statut)}</h1>
      <p class="muted">${d.nature} — ${d.nb_personnes} personne(s) estimée(s) — transmise le ${dateHeure(d.transmise_le)}</p>
      ${d.statut === 'reorientee' ? html`<div class="message attention">L’ASSDCA ne peut pas donner suite. Motif : ${d.motif}</div>` : ''}
      <div class="grille-3">
        <section class="carte"><h2>Chronologie</h2>${chronologieDemande(dem.chronologie(d))}</section>
        <section class="carte"><h2>Vos interlocuteurs</h2>
          ${chef ? html`<p><strong>Chef de dispositif</strong><br>${chef.nom}<br><a href="tel:${chef.telephone}">${chef.telephone}</a></p>` : html`<p class="muted">Chef de dispositif : en cours de désignation.</p>`}
          ${cadre ? html`<p><strong>Cadre d’astreinte</strong><br>${cadre.nom}<br><a href="tel:${cadre.telephone}">${cadre.telephone}</a></p>` : ''}
          <p class="petit">Astreinte ASSDCA : ${db.param('numero_astreinte')}</p>
          <p><a href="/mairie/demandes/${d.id}/document" class="btn discret">Demande de concours écrite (PDF imprimable)</a></p>
        </section>
        <section class="carte"><h2>Personnes accueillies</h2>
          <div class="chiffres">${chiffre(c.presents, 'présentes')}${chiffre(c.foyers, 'foyers')}${chiffre(c.mineurs, 'mineurs')}${chiffre(c.partis, 'parties')}</div>
          <p class="petit muted">Effectifs uniquement : l’identité des personnes n’est pas communiquée à la commune.</p>
          ${ps ? html`<p><a href="/mairie/demandes/${d.id}/points">Point de situation de ${heure(ps.genere_le)}</a></p>` : ''}
        </section>
      </div>
      <div class="grille-2">
        <section class="carte"><h2>Actions attendues de la commune</h2>
          <form method="post" action="/mairie/demandes/${d.id}/actions" class="pile">
          ${Object.entries(ACTIONS_COMMUNE).map(([k, l]) => html`<label class="case"><input type="checkbox" name="actions" value="${k}" ${faites.has(k) ? 'checked disabled' : ''}> ${l}</label>`)}
          ${actif ? html`<button class="btn">Enregistrer</button>` : ''}</form>
        </section>
        <section class="carte"><h2>Messagerie avec le poste de commandement</h2>
          <div class="fil">${messages.length ? messages.map((m) => html`<div class="bulle ${m.cote}"><small>${m.nom} — ${heure(m.horodatage)}</small><p>${m.texte}</p></div>`) : html`<p class="muted">Aucun message.</p>`}</div>
          ${d.statut !== 'cloturee' ? html`<form method="post" action="/mairie/demandes/${d.id}/message" class="ligne"><input name="texte" required placeholder="Votre message" aria-label="Message"><button class="btn">Envoyer</button></form>` : ''}
        </section>
      </div>
      ${actif && d.statut !== 'transmise' ? html`<section class="carte"><h2>Signaler, renforcer, lever</h2>
        <form method="post" action="/mairie/demandes/${d.id}/evolution" class="ligne">
          <select name="type" aria-label="Type"><option value="evolution">Signaler une évolution</option><option value="renfort">Demander un renfort</option></select>
          <input name="texte" required placeholder="Précisez (ex. 12 personnes supplémentaires)" aria-label="Précision"><button class="btn">Transmettre</button></form>
        ${['acceptee', 'engagee', 'operationnelle'].includes(d.statut) && aRole(req.u, 'declencheur_mairie') ? html`
        <form method="post" action="/mairie/demandes/${d.id}/levee" class="confirmer" data-confirmer="Confirmez-vous la levée du dispositif ? Les personnes encore hébergées devront être orientées.">
          <button class="btn danger">Décider la levée du dispositif</button></form>` : ''}
      </section>` : ''}` });
  });

  r.post('/demandes/:id/message', demandeMairie, (req, res) => { dem.envoyerMessage(db, req.u, req.d.id, req.body.texte, 'mairie'); res.redirect(`/mairie/demandes/${req.d.id}`); });
  r.post('/demandes/:id/evolution', demandeMairie, (req, res) => { dem.signalerEvolution(db, req.u, req.d.id, req.body.type, req.body.texte); res.redirect(`/mairie/demandes/${req.d.id}`); });
  r.post('/demandes/:id/levee', demandeMairie, exiger('declencheur_mairie'), (req, res) => { dem.deciderLevee(db, req.u, req.d.id); req.flash('Levée transmise au chef de dispositif.', 'succes'); res.redirect(`/mairie/demandes/${req.d.id}`); });
  r.post('/demandes/:id/actions', demandeMairie, (req, res) => {
    const liste = [].concat(req.body.actions || []).filter((k) => ACTIONS_COMMUNE[k]);
    for (const k of liste) {
      const ok = db.run('INSERT OR IGNORE INTO actions_commune (demande_id, code, fait_le, par) VALUES (?,?,?,?)', req.d.id, k, iso(), req.u.id);
      if (ok.changes) mainCourante(db, req.d.id, `Commune (${req.u.nom}) : ${ACTIONS_COMMUNE[k]} — fait.`, { auteurId: req.u.id, source: 'messagerie' });
    }
    res.redirect(`/mairie/demandes/${req.d.id}`);
  });

  r.get('/demandes/:id/points', demandeMairie, (req, res) => {
    const pts = db.all('SELECT * FROM points_situation WHERE demande_id = ? AND transmis_le IS NOT NULL ORDER BY id DESC', req.d.id);
    res.rendre({ titre: 'Points de situation', u: req.u, demande: req.d, corps: html`<h1>Points de situation — ${req.d.reference}</h1>
      <p><a href="/mairie/demandes/${req.d.id}">← Retour au suivi</a></p>${pts.map((p) => vuePointSituation(p))}` });
  });

  // MAI-11 : document horodaté valant demande de concours écrite.
  r.get('/demandes/:id/document', demandeMairie, (req, res) => {
    const d = req.d;
    const c = db.get('SELECT * FROM communes WHERE id = ?', d.commune_id);
    const site = d.site_id ? db.get('SELECT * FROM sites WHERE id = ?', d.site_id) : null;
    res.send(String(documentDemande(d, c, site)));
  });

  // ---------- Sites d'accueil (MAI-09) ----------
  r.get('/sites', (req, res) => {
    const sites = db.all('SELECT * FROM sites WHERE commune_id = ? AND actif = 1 ORDER BY nom', req.u.commune_id);
    const fichiers = db.all('SELECT id, site_id, nom, type FROM site_fichiers WHERE site_id IN (SELECT id FROM sites WHERE commune_id = ?)', req.u.commune_id);
    const gest = aRole(req.u, 'gestionnaire_mairie');
    res.rendre({ titre: 'Sites d’accueil', u: req.u, actif: '/mairie/sites', corps: html`<h1>Sites d’accueil</h1>
      ${sites.map((s) => html`<section class="carte"><h2>${s.nom}</h2>${formSite(s, gest)}
        <h3>Plans et photos</h3><ul class="fichiers">${fichiers.filter((f) => f.site_id === s.id).map((f) => html`<li><a href="/mairie/sites/fichier/${f.id}" target="_blank">${f.nom}</a></li>`)}</ul>
        ${gest ? html`<div class="televersement" data-site="${s.id}"><input type="file" accept="image/*,application/pdf" aria-label="Ajouter un plan ou une photo"><span class="petit muted">Image ou PDF, 5 Mo au plus.</span></div>` : ''}
      </section>`)}
      ${gest ? html`<section class="carte"><h2>Ajouter un site</h2>${formSite({}, true)}</section>` : html`<p class="muted">Seul le gestionnaire de la commune peut modifier les sites.</p>`}` });
  });
  r.post('/sites', exiger('gestionnaire_mairie'), (req, res) => {
    const b = req.body;
    const champs = ['nom', 'adresse', 'capacite', 'acces', 'sanitaires', 'chauffage', 'cuisine', 'contact_gardien', 'notes'];
    if (!b.nom) throw new dem.ErreurMetier('Le nom du site est obligatoire.');
    if (b.id) {
      const s = db.get('SELECT * FROM sites WHERE id = ? AND commune_id = ?', Number(b.id), req.u.commune_id);
      if (!s) throw new dem.ErreurMetier('Site introuvable.');
      if (b.supprimer) db.run('UPDATE sites SET actif = 0 WHERE id = ?', s.id);
      else db.run(`UPDATE sites SET ${champs.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...champs.map((c) => (c === 'capacite' ? Number(b[c]) || null : b[c] || null)), s.id);
    } else {
      db.run(`INSERT INTO sites (commune_id, ${champs.join(', ')}) VALUES (?, ${champs.map(() => '?').join(', ')})`, req.u.commune_id, ...champs.map((c) => (c === 'capacite' ? Number(b[c]) || null : b[c] || null)));
    }
    auditer(db, { utilisateurId: req.u.id, action: 'site_maj', cible: b.nom });
    req.flash('Site enregistré.', 'succes');
    res.redirect('/mairie/sites');
  });
  r.post('/sites/:id/fichier', exiger('gestionnaire_mairie'), (req, res) => {
    const s = db.get('SELECT * FROM sites WHERE id = ? AND commune_id = ?', Number(req.params.id), req.u.commune_id);
    if (!s) return res.status(404).json({ erreur: 'Site introuvable' });
    const { nom, type, donnees } = req.body;
    if (!/^(image\/(png|jpeg|webp)|application\/pdf)$/.test(type || '')) return res.status(400).json({ erreur: 'Format non accepté' });
    const buf = Buffer.from(String(donnees || ''), 'base64');
    if (!buf.length || buf.length > 5 * 1024 * 1024) return res.status(400).json({ erreur: 'Fichier vide ou trop volumineux' });
    db.run('INSERT INTO site_fichiers (site_id, nom, type, donnees, ajoute_le) VALUES (?,?,?,?,?)', s.id, String(nom).slice(0, 120), type, buf, iso());
    res.json({ ok: true });
  });
  r.get('/sites/fichier/:id', (req, res) => {
    const f = db.get('SELECT f.* FROM site_fichiers f JOIN sites s ON s.id = f.site_id WHERE f.id = ? AND s.commune_id = ?', Number(req.params.id), req.u.commune_id);
    if (!f) return res.status(404).send('Introuvable');
    res.set('Content-Type', f.type).set('Content-Disposition', `inline; filename="${encodeURIComponent(f.nom)}"`).send(Buffer.from(f.donnees));
  });

  // ---------- Habilitations (MAI-03) ----------
  r.get('/habilitations', exiger('gestionnaire_mairie'), (req, res) => {
    const personnes = db.all("SELECT * FROM utilisateurs WHERE commune_id = ? ORDER BY nom", req.u.commune_id);
    const propositions = db.all("SELECT * FROM demandes_habilitation WHERE commune_id = ? AND statut = 'proposee'", req.u.commune_id);
    res.rendre({ titre: 'Habilitations', u: req.u, actif: '/mairie/habilitations', corps: html`<h1>Personnes habilitées à déclencher</h1>
      <p>La liste est tenue par la commune et validée par l’ASSDCA. Le retrait d’une habilitation est immédiat.</p>
      <section class="carte"><table><thead><tr><th>Nom</th><th>Qualité</th><th>Téléphone</th><th>Déclenchement</th><th></th></tr></thead><tbody>
      ${personnes.map((p) => html`<tr><td>${p.nom}</td><td>${p.qualite || ''}</td><td>${p.telephone || ''}</td>
        <td>${json(p.roles).includes('declencheur_mairie') ? (p.habilitation_validee ? html`<span class="badge vert">Habilité</span>` : html`<span class="badge orange">En attente de validation</span>`) : html`<span class="badge gris">Non</span>`}</td>
        <td>${json(p.roles).includes('declencheur_mairie') && p.id !== req.u.id ? html`<form method="post" action="/mairie/habilitations/${p.id}/retirer" class="confirmer" data-confirmer="Retirer l’habilitation de ${p.nom} ?"><button class="btn discret">Retirer</button></form>` : ''}</td></tr>`)}
      </tbody></table></section>
      ${propositions.length ? html`<section class="carte"><h2>Propositions transmises à l’ASSDCA</h2><ul>${propositions.map((p) => html`<li>${p.nom} (${p.qualite || '—'}) — ${dateHeure(p.cree_le)}</li>`)}</ul></section>` : ''}
      <section class="carte"><h2>Proposer une personne habilitée</h2>
      <form method="post" action="/mairie/habilitations" class="grille-form">
        <label>Nom et prénom<input name="nom" required></label><label>Qualité<input name="qualite" placeholder="Maire, adjoint, agent d’astreinte…" required></label>
        <label>Adresse électronique<input type="email" name="email" required></label><label>Téléphone mobile<input name="telephone" required></label>
        <button class="btn principal">Transmettre à l’ASSDCA</button></form></section>` });
  });
  r.post('/habilitations', exiger('gestionnaire_mairie'), (req, res) => {
    const b = req.body;
    db.run('INSERT INTO demandes_habilitation (commune_id, propose_par, nom, email, telephone, qualite, cree_le) VALUES (?,?,?,?,?,?,?)',
      req.u.commune_id, req.u.id, b.nom, b.email, b.telephone, b.qualite, iso());
    auditer(db, { utilisateurId: req.u.id, action: 'habilitation_proposee', cible: b.email });
    req.flash('Proposition transmise à l’ASSDCA pour validation.', 'succes');
    res.redirect('/mairie/habilitations');
  });
  r.post('/habilitations/:uid/retirer', exiger('gestionnaire_mairie'), (req, res) => {
    const p = db.get('SELECT * FROM utilisateurs WHERE id = ? AND commune_id = ?', Number(req.params.uid), req.u.commune_id);
    if (!p) throw new dem.ErreurMetier('Personne introuvable.');
    db.run('UPDATE utilisateurs SET habilitation_validee = 0, roles = ? WHERE id = ?', JSON.stringify(json(p.roles).filter((x) => x !== 'declencheur_mairie')), p.id);
    auditer(db, { utilisateurId: req.u.id, action: 'habilitation_retiree', cible: p.email });
    req.flash(`Habilitation de ${p.nom} retirée.`, 'succes');
    res.redirect('/mairie/habilitations');
  });

  // ---------- Historique ----------
  r.get('/historique', (req, res) => {
    const liste = db.all('SELECT * FROM demandes WHERE commune_id = ? ORDER BY id DESC', req.u.commune_id);
    res.rendre({ titre: 'Historique', u: req.u, actif: '/mairie/historique', corps: html`<h1>Historique des demandes</h1><section class="carte">
      <table><thead><tr><th>Référence</th><th>Date</th><th>Nature</th><th>Personnes</th><th>Statut</th><th></th></tr></thead><tbody>
      ${liste.map((d) => html`<tr><td>${d.reference}</td><td>${date(d.transmise_le)}</td><td>${d.nature}</td><td>${d.nb_personnes}</td><td>${badgeDemande(d.statut)}</td><td><a href="/mairie/demandes/${d.id}">Ouvrir</a></td></tr>`)}
      </tbody></table></section>` });
  });

  app.use('/mairie', r);
};

// ---------- Vues ----------
function champsCaches(b, exclure = []) {
  return Object.entries(b).filter(([k]) => !exclure.includes(k)).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`);
}

function formulaireDemande(sites, exercice, b) {
  const sel = (v, x) => (String(v) === String(x) ? brut(' selected') : '');
  return html`<h1>${exercice ? 'Exercice — ' : ''}Demande de concours à l’ASSDCA</h1>
  <form method="post" class="etapes" data-etapes>
    <input type="hidden" name="etape" value="recapitulatif"><input type="hidden" name="exercice" value="${exercice ? '1' : '0'}">
    <fieldset class="carte etape"><legend>1. L’événement</legend>
      <label>Nature de l’événement<select name="nature" required>
        <option value="">— choisir —</option>${['Incendie d’immeuble', 'Inondation', 'Tempête', 'Évacuation préventive', 'Accident technologique', 'Coupure d’énergie prolongée', 'Autre'].map((n) => html`<option${sel(b.nature, n)}>${n}</option>`)}</select></label>
      <label>Nombre estimé de personnes à héberger<input type="number" name="nb_personnes" min="1" max="500" required value="${b.nb_personnes || ''}"></label>
      <label>Vulnérabilités connues<textarea name="vulnerabilites" rows="2" placeholder="Enfants en bas âge, personnes âgées, mobilité réduite… (sans information médicale)">${b.vulnerabilites || ''}</textarea></label>
      <label>Durée prévisible<select name="duree_previsible">${['Quelques heures', 'Une nuit', 'Plusieurs jours', 'Inconnue'].map((n) => html`<option${sel(b.duree_previsible, n)}>${n}</option>`)}</select></label>
    </fieldset>
    <fieldset class="carte etape"><legend>2. Accueil et contacts</legend>
      <label>Site d’accueil<select name="site_id"><option value="">— autre site (préciser) —</option>${sites.map((s) => html`<option value="${s.id}"${sel(b.site_id, s.id)}>${s.nom} (${s.capacite || '?'} places)</option>`)}</select></label>
      <label>Autre site ou précisions<input name="site_libre" value="${b.site_libre || ''}"></label>
      <label>Contact sur place (nom et téléphone)<input name="contact_sur_place" required value="${b.contact_sur_place || ''}"></label>
      <label>Services déjà engagés<input name="services_engages" placeholder="Sapeurs-pompiers, police municipale…" value="${b.services_engages || ''}"></label>
      <label>Plan communal de sauvegarde<select name="etat_pcs">${['Déclenché', 'Non déclenché', 'Pas de PCS'].map((n) => html`<option${sel(b.etat_pcs, n)}>${n}</option>`)}</select></label>
    </fieldset>
    <div class="actions"><a href="/mairie" class="btn discret">Annuler</a><button class="btn principal">Vérifier et confirmer</button></div>
  </form>`;
}

function recapitulatif(b, sites, u, codeDemo) {
  const site = sites.find((s) => String(s.id) === String(b.site_id));
  return html`<h1>3. Confirmer la demande${b.exercice === '1' ? ' d’exercice' : ''}</h1>
  <section class="carte"><dl class="recap">
    <dt>Événement</dt><dd>${b.nature}</dd><dt>Personnes estimées</dt><dd>${b.nb_personnes}</dd>
    <dt>Vulnérabilités</dt><dd>${b.vulnerabilites || '—'}</dd><dt>Durée prévisible</dt><dd>${b.duree_previsible}</dd>
    <dt>Site</dt><dd>${site ? site.nom : (b.site_libre || 'À préciser')}</dd><dt>Contact sur place</dt><dd>${b.contact_sur_place}</dd>
    <dt>Services engagés</dt><dd>${b.services_engages || '—'}</dd><dt>PCS</dt><dd>${b.etat_pcs}</dd></dl></section>
  <form method="post" class="carte pile">
    ${champsCaches(b, ['etape', 'code', 'attestation'])}<input type="hidden" name="etape" value="confirmer">
    <label class="case"><input type="checkbox" name="attestation" value="1" required> J’atteste agir en qualité de <strong>${u.qualite || 'personne habilitée'}</strong> de la commune et solliciter le concours de l’ASSDCA au titre de la convention.</label>
    <label>Code reçu par SMS au ${u.telephone || 'numéro enregistré'}<input name="code" inputmode="numeric" maxlength="6" required autocomplete="one-time-code"></label>
    ${codeDemo ? html`<div class="message info">Mode démonstration — code envoyé : <strong>${codeDemo}</strong></div>` : ''}
    <button class="btn principal grand">Transmettre la demande à l’ASSDCA</button>
  </form>
  <form method="post"><input type="hidden" name="etape" value="modifier">${champsCaches(b, ['etape', 'code'])}<button class="btn discret" formaction="/mairie/declencher?retour=1" formmethod="get">Modifier</button></form>`;
}

function formSite(s, modifiable) {
  const ch = (n, l, t = 'text') => html`<label>${l}<input type="${t}" name="${n}" value="${s[n] ?? ''}" ${modifiable ? '' : 'disabled'}></label>`;
  return html`<form method="post" action="/mairie/sites" class="grille-form">${s.id ? html`<input type="hidden" name="id" value="${s.id}">` : ''}
    ${ch('nom', 'Nom du site')}${ch('adresse', 'Adresse')}${ch('capacite', 'Capacité (personnes)', 'number')}${ch('acces', 'Accès')}
    ${ch('sanitaires', 'Sanitaires')}${ch('chauffage', 'Chauffage')}${ch('cuisine', 'Cuisine')}${ch('contact_gardien', 'Contact gardien')}
    ${ch('notes', 'Remarques')}
    ${modifiable ? html`<div class="actions"><button class="btn principal">Enregistrer</button>${s.id ? html`<button class="btn discret" name="supprimer" value="1">Retirer ce site</button>` : ''}</div>` : ''}</form>`;
}

function vuePointSituation(p) {
  const c = json(p.contenu, {});
  return html`<section class="carte"><h2>Point de situation — ${dateHeure(p.genere_le)}</h2>
    <div class="chiffres">${chiffre(c.effectifs.presents, 'présents')}${chiffre(c.foyers, 'foyers')}${chiffre(c.mineurs, 'mineurs')}${chiffre(c.personnesBesoins, 'besoins particuliers')}${chiffre(c.couchages.libres, 'couchages libres')}${chiffre(c.benevoles.disponibles, 'bénévoles')}</div>
    <p>Sortis temporairement : ${c.effectifs.sortis} — orientés : ${c.effectifs.orientes} — partis : ${c.effectifs.partis}${c.effectifs.nonRetrouves ? html` — <strong>non retrouvés : ${c.effectifs.nonRetrouves}</strong>` : ''}</p>
    ${c.sansSolution && c.sansSolution.length ? html`<h3>Foyers sans solution de sortie (état sans nom)</h3><table><thead><tr><th>Foyer</th><th>Personnes</th><th>Mineurs</th><th>Besoins de relogement</th></tr></thead><tbody>
      ${c.sansSolution.map((f) => html`<tr><td>${f.foyer}</td><td>${f.personnes}</td><td>${f.mineurs}</td><td>${f.besoins.join(', ') || '—'}</td></tr>`)}</tbody></table>` : ''}
    ${c.commentaire ? html`<p><strong>Commentaire :</strong> ${c.commentaire}</p>` : ''}</section>`;
}

function documentDemande(d, c, site) {
  return html`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Demande de concours ${d.reference}</title><link rel="stylesheet" href="/static/app.css"></head>
  <body class="document"><header class="doc-tete"><img src="/static/logo.png" alt="" width="70"><div><strong>ASSDCA — Association de Sauvetage et de Secourisme Dieppe Côte d’Albâtre</strong><br>
  8 rue Léon Rogé, 76200 Dieppe — SIRET 792 667 743 00035 — Agrément de sécurité civile n° 76D-2014-03-ADSC</div></header>
  <h1>Demande de concours — hébergement d’urgence${d.exercice ? ' (EXERCICE)' : ''}</h1>
  <p>Référence <strong>${d.reference}</strong> — transmise par voie numérique le <strong>${dateHeure(d.transmise_le)}</strong>.</p>
  <dl class="recap"><dt>Commune</dt><dd>${c.nom}</dd><dt>Demandeur</dt><dd>${d.attestation_qualite}</dd>
  <dt>Nature de l’événement</dt><dd>${d.nature}</dd><dt>Personnes estimées</dt><dd>${d.nb_personnes}</dd><dt>Vulnérabilités connues</dt><dd>${d.vulnerabilites || '—'}</dd>
  <dt>Durée prévisible</dt><dd>${d.duree_previsible || '—'}</dd><dt>Site d’accueil</dt><dd>${site ? `${site.nom}, ${site.adresse || ''}` : d.site_libre || '—'}</dd>
  <dt>Contact sur place</dt><dd>${d.contact_sur_place || '—'}</dd><dt>Services engagés</dt><dd>${d.services_engages || '—'}</dd><dt>Plan communal de sauvegarde</dt><dd>${d.etat_pcs || '—'}</dd>
  <dt>Accusé de réception ASSDCA</dt><dd>${dateHeure(d.accuse_le)}</dd><dt>Acceptation</dt><dd>${dateHeure(d.acceptee_le)}</dd></dl>
  <p class="petit">Demande authentifiée par double confirmation (attestation de qualité et code à usage unique) puis contre-appel du cadre d’astreinte. Cadre : code de la sécurité intérieure, art. L. 725-3 et L. 725-5 ; agrément de type B.</p>
  <p class="petit muted">Secourir · Aider · Protéger</p><script src="/static/imprimer.js"></script></body></html>`;
}

module.exports.vuePointSituation = vuePointSituation;
module.exports.ACTIONS_COMMUNE = ACTIONS_COMMUNE;
