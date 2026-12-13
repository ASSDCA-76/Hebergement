// Administration (ADM) : communes et conventions, comptes, habilitations, astreinte, paramètres, fiches réflexes, journaux.
'use strict';
const express = require('express');
const crypto = require('node:crypto');
const { html, brut, iso, date, dateHeure, json, hacherMotDePasse, ajouterMinutes, maintenant } = require('../outils');
const { ROLES, QUALIFICATIONS, auditer } = require('../services/socle');
const { conventionValide } = require('../services/demandes');
const lotSvc = require('../services/lot');
const { exiger } = require('./acces');
const QRCode = require('qrcode');
const acces = require('../acces-internet');
const { envoyerParPasserelle } = require('../services/socle');

const motDePasseTemporaire = () => `${crypto.randomBytes(9).toString('base64url')}-${crypto.randomInt(10, 99)}`;
const LIBELLES_PARAM = {
  delai_escalade_min: 'Délai avant escalade au suppléant puis à la direction (minutes)',
  delai_relance_benevole_min: 'Délai de relance des bénévoles sans réponse (minutes)',
  marge_retour_min: 'Marge avant alerte de retour non constaté (minutes)',
  alerte_peremption_jours: 'Alerte de péremption (jours)',
  intervalle_point_situation_h: 'Intervalle des points de situation (heures)',
  intervalle_pointage_general_h: 'Intervalle des pointages généraux (heures)',
  conservation_jours: 'Conservation des données nominatives après clôture (jours) — à valider par le DPO',
  numero_astreinte: 'Numéro d’astreinte affiché aux mairies (canal de secours)',
  sms_url: 'Passerelle SMS Android — adresse (ex. http://192.168.1.50:8080)',
  sms_utilisateur: 'Passerelle SMS — identifiant',
  sms_mdp: 'Passerelle SMS — mot de passe',
};

module.exports = (app) => {
  const db = app.locals.db;
  const r = express.Router();
  r.use(exiger('admin'));
  const vue = (req, titre, corps) => ({ titre, u: req.u, actif: '/admin', large: true, corps: html`<nav class="onglets">
    ${[['', 'Tableau de bord'], ['/acces', 'Accès internet'], ['/communes', 'Communes et conventions'], ['/utilisateurs', 'Comptes'], ['/habilitations', 'Habilitations mairies'], ['/astreinte', 'Astreinte'], ['/parametres', 'Paramètres'], ['/fiches', 'Fiches réflexes'], ['/audit', 'Journal d’audit'], ['/envois', 'Envois SMS / appels']]
    .map(([h, l]) => html`<a href="/admin${h}">${l}</a>`)}</nav>${corps}` });

  r.get('/', (req, res) => {
    const limite = iso(ajouterMinutes(maintenant(), 60 * 1440)).slice(0, 10);
    const echeances = db.all('SELECT * FROM communes WHERE actif = 1 AND convention_fin <= ? ORDER BY convention_fin', limite);
    const habil = db.get("SELECT COUNT(*) n FROM demandes_habilitation WHERE statut = 'proposee'").n + db.get("SELECT COUNT(*) n FROM utilisateurs WHERE roles LIKE '%declencheur_mairie%' AND habilitation_validee = 0").n;
    const a = lotSvc.alertes(db);
    const astr = db.get('SELECT COUNT(*) n FROM astreintes WHERE debut <= ? AND fin > ? AND rang = 1', iso(), iso()).n;
    const prochaineFin = db.get('SELECT MAX(fin) f FROM astreintes WHERE rang = 1').f;
    res.rendre(vue(req, 'Administration', html`<h1>Administration</h1>
      <div class="grille-2">
        <section class="carte"><h2>À traiter</h2><ul>
          ${!astr ? html`<li class="alerte-texte">Aucun cadre d’astreinte titulaire en ce moment.</li>` : ''}
          ${prochaineFin && prochaineFin < iso(ajouterMinutes(maintenant(), 7 * 1440)) ? html`<li class="alerte-texte">Le tableau d’astreinte s’arrête le ${dateHeure(prochaineFin)}.</li>` : ''}
          ${echeances.map((c) => html`<li>Convention ${c.nom} : ${conventionValide(c) ? `échéance le ${date(c.convention_fin)}` : 'expirée'}</li>`)}
          ${habil ? html`<li><a href="/admin/habilitations">${habil} habilitation(s) à valider</a></li>` : ''}
          ${a.perimes.length + a.hs.length ? html`<li><a href="/lot">${a.perimes.length} article(s) périmé(s), ${a.hs.length} hors service</a></li>` : ''}
          ${a.bientot.length ? html`<li><a href="/lot">${a.bientot.length} péremption(s) dans moins de ${db.param('alerte_peremption_jours')} jours</a></li>` : ''}
          ${a.controles.length ? html`<li><a href="/lot">${a.controles.length} contrôle(s) périodique(s) à réaliser</a></li>` : ''}
        </ul></section>
        <section class="carte"><h2>Activité</h2><ul>
          <li>${db.get("SELECT COUNT(*) n FROM demandes WHERE exercice = 0").n} déclenchement(s), ${db.get("SELECT COUNT(*) n FROM demandes WHERE exercice = 1").n} exercice(s)</li>
          <li>${db.get("SELECT COUNT(*) n FROM communes WHERE actif = 1").n} commune(s), ${db.get("SELECT COUNT(*) n FROM utilisateurs WHERE actif = 1").n} compte(s) actif(s)</li></ul></section>
      </div>`));
  });

  // ---------- Communes et conventions (ADM-01) ----------
  r.get('/communes', (req, res) => {
    const communes = db.all('SELECT * FROM communes ORDER BY nom');
    const fichiers = db.all('SELECT id, commune_id, nom FROM commune_fichiers');
    const formC = (c = {}) => html`<form method="post" action="/admin/communes" class="grille-form">${c.id ? html`<input type="hidden" name="id" value="${c.id}">` : ''}
      <label>Commune<input name="nom" value="${c.nom || ''}" required></label><label>Code INSEE<input name="code_insee" value="${c.code_insee || ''}"></label>
      <label>Début de convention<input type="date" name="convention_debut" value="${c.convention_debut || ''}"></label><label>Fin de convention<input type="date" name="convention_fin" value="${c.convention_fin || ''}"></label>
      <label>Périmètre<input name="convention_perimetre" value="${c.convention_perimetre || ''}"></label><label>Téléphone mairie<input name="telephone_mairie" value="${c.telephone_mairie || ''}"></label>
      <label class="case"><input type="checkbox" name="actif" value="1" ${c.actif !== 0 ? 'checked' : ''}> Active</label><button class="btn">Enregistrer</button></form>`;
    res.rendre(vue(req, 'Communes', html`<h1>Communes et conventions</h1>
      ${communes.map((c) => html`<section class="carte"><h2>${c.nom} <span class="badge ${conventionValide(c) ? 'vert' : 'rouge'}">${conventionValide(c) ? 'Convention valide' : 'Convention non valide'}</span></h2>${formC(c)}
        <h3>Pièces jointes</h3><ul class="fichiers">${fichiers.filter((f) => f.commune_id === c.id).map((f) => html`<li><a href="/admin/communes/fichier/${f.id}" target="_blank">${f.nom}</a></li>`)}</ul>
        <div class="televersement" data-url="/admin/communes/${c.id}/fichier"><input type="file" accept="application/pdf,image/*" aria-label="Ajouter la convention signée"><span class="petit muted">Convention signée, avenant… (PDF, 5 Mo)</span></div></section>`)}
      <section class="carte"><h2>Nouvelle commune</h2>${formC()}</section>`));
  });
  r.post('/communes', (req, res) => {
    const b = req.body;
    const v = [b.nom, b.code_insee || null, b.convention_debut || null, b.convention_fin || null, b.convention_perimetre || null, b.telephone_mairie || null, b.actif ? 1 : 0];
    if (b.id) db.run('UPDATE communes SET nom=?, code_insee=?, convention_debut=?, convention_fin=?, convention_perimetre=?, telephone_mairie=?, actif=? WHERE id = ?', ...v, Number(b.id));
    else db.run('INSERT INTO communes (nom, code_insee, convention_debut, convention_fin, convention_perimetre, telephone_mairie, actif) VALUES (?,?,?,?,?,?,?)', ...v);
    auditer(db, { utilisateurId: req.u.id, action: 'commune_maj', cible: b.nom });
    req.flash('Commune enregistrée.', 'succes'); res.redirect('/admin/communes');
  });
  r.post('/communes/:cid/fichier', (req, res) => {
    const { nom, type, donnees } = req.body;
    if (!/^(image\/(png|jpeg|webp)|application\/pdf)$/.test(type || '')) return res.status(400).json({ erreur: 'Format non accepté' });
    const buf = Buffer.from(String(donnees || ''), 'base64');
    if (!buf.length || buf.length > 5 * 1024 * 1024) return res.status(400).json({ erreur: 'Fichier vide ou trop volumineux' });
    db.run('INSERT INTO commune_fichiers (commune_id, nom, type, donnees, ajoute_le) VALUES (?,?,?,?,?)', Number(req.params.cid), String(nom).slice(0, 120), type, buf, iso());
    res.json({ ok: true });
  });
  r.get('/communes/fichier/:fid', (req, res) => {
    const f = db.get('SELECT * FROM commune_fichiers WHERE id = ?', Number(req.params.fid));
    if (!f) return res.status(404).send('Introuvable');
    res.set('Content-Type', f.type).send(Buffer.from(f.donnees));
  });

  // ---------- Comptes et rôles (ADM-02) ----------
  r.get('/utilisateurs', (req, res) => {
    const us = db.all('SELECT u.*, c.nom commune FROM utilisateurs u LEFT JOIN communes c ON c.id = u.commune_id ORDER BY u.commune_id IS NOT NULL, c.nom, u.nom');
    const communes = db.all('SELECT * FROM communes ORDER BY nom');
    const nouveau = req.query.mdp ? html`<div class="message attention">Mot de passe temporaire de <strong>${req.query.pour}</strong> : <code>${req.query.mdp}</code> — à transmettre par un canal sûr. Il ne sera plus affiché.</div>` : '';
    const formU = (u = {}) => html`<form method="post" action="/admin/utilisateurs" class="grille-form">${u.id ? html`<input type="hidden" name="id" value="${u.id}">` : ''}
      <label>Nom<input name="nom" value="${u.nom || ''}" required></label><label>Adresse électronique<input type="email" name="email" value="${u.email || ''}" required></label>
      <label>Téléphone<input name="telephone" value="${u.telephone || ''}"></label><label>Qualité<input name="qualite" value="${u.qualite || ''}"></label>
      <label>Commune (comptes mairie)<select name="commune_id"><option value="">— ASSDCA —</option>${communes.map((c) => html`<option value="${c.id}"${c.id === u.commune_id ? brut(' selected') : ''}>${c.nom}</option>`)}</select></label>
      <fieldset class="pleine"><legend>Rôles</legend><div class="cases">${Object.entries(ROLES).map(([k, l]) => html`<label class="case"><input type="checkbox" name="roles" value="${k}" ${json(u.roles).includes(k) ? 'checked' : ''}> ${l}</label>`)}</div></fieldset>
      <fieldset class="pleine"><legend>Qualifications</legend><div class="cases">${Object.entries(QUALIFICATIONS).map(([k, l]) => html`<label class="case"><input type="checkbox" name="qualifications" value="${k}" ${json(u.qualifications).includes(k) ? 'checked' : ''}> ${l}</label>`)}</div></fieldset>
      <label class="case"><input type="checkbox" name="habilitation_validee" value="1" ${u.habilitation_validee ? 'checked' : ''}> Habilitation à déclencher validée</label>
      <label class="case"><input type="checkbox" name="actif" value="1" ${u.actif !== 0 ? 'checked' : ''}> Compte actif</label>
      <div class="actions pleine"><button class="btn principal">Enregistrer</button>${u.id ? html` <button class="btn discret" name="reinit" value="mdp">Nouveau mot de passe</button> <button class="btn discret" name="reinit" value="2fa">Réinitialiser la double authentification</button>` : ''}</div></form>`;
    res.rendre(vue(req, 'Comptes', html`<h1>Comptes et rôles</h1>${nouveau}
      <section class="carte"><table class="liste"><thead><tr><th>Nom</th><th>Rattachement</th><th>Rôles</th><th>2FA</th><th></th></tr></thead><tbody>
      ${us.map((u) => html`<tr class="${u.actif ? '' : 'barre'}"><td>${u.nom}<br><small>${u.email}</small></td><td>${u.commune || 'ASSDCA'}</td><td class="petit">${json(u.roles).map((x) => ROLES[x]).join(', ')}</td><td>${u.totp_actif ? '✓' : 'à enrôler'}</td>
        <td><details><summary>Modifier</summary>${formU(u)}</details></td></tr>`)}</tbody></table></section>
      <section class="carte"><h2>Nouveau compte</h2>${formU()}</section>`));
  });
  r.post('/utilisateurs', (req, res) => {
    const b = req.body;
    const roles = JSON.stringify([].concat(b.roles || []).filter((x) => ROLES[x]));
    const quals = JSON.stringify([].concat(b.qualifications || []).filter((x) => QUALIFICATIONS[x]));
    const commune = b.commune_id ? Number(b.commune_id) : null;
    let id = Number(b.id) || null, mdp = null;
    if (id) {
      db.run('UPDATE utilisateurs SET nom=?, email=?, telephone=?, qualite=?, commune_id=?, roles=?, qualifications=?, habilitation_validee=?, actif=? WHERE id = ?',
        b.nom, b.email, b.telephone || null, b.qualite || null, commune, roles, quals, b.habilitation_validee ? 1 : 0, b.actif ? 1 : 0, id);
      if (b.reinit === 'mdp') { mdp = motDePasseTemporaire(); db.run('UPDATE utilisateurs SET mot_de_passe = ? WHERE id = ?', hacherMotDePasse(mdp), id); }
      if (b.reinit === '2fa') db.run('UPDATE utilisateurs SET totp_secret = NULL, totp_actif = 0 WHERE id = ?', id);
      if (!b.actif || b.reinit) db.run('DELETE FROM sessions WHERE utilisateur_id = ?', id);
    } else {
      mdp = motDePasseTemporaire();
      id = Number(db.run('INSERT INTO utilisateurs (nom, email, telephone, qualite, commune_id, roles, qualifications, habilitation_validee, actif, mot_de_passe) VALUES (?,?,?,?,?,?,?,?,?,?)',
        b.nom, b.email, b.telephone || null, b.qualite || null, commune, roles, quals, b.habilitation_validee ? 1 : 0, 1, hacherMotDePasse(mdp)).lastInsertRowid);
    }
    auditer(db, { utilisateurId: req.u.id, action: 'compte_maj', cible: b.email, details: { roles: json(roles), reinit: b.reinit || null } });
    res.redirect(mdp ? `/admin/utilisateurs?mdp=${encodeURIComponent(mdp)}&pour=${encodeURIComponent(b.email)}` : '/admin/utilisateurs');
  });

  // ---------- Habilitations mairies (MAI-03) ----------
  r.get('/habilitations', (req, res) => {
    const props = db.all("SELECT h.*, c.nom commune FROM demandes_habilitation h JOIN communes c ON c.id = h.commune_id WHERE h.statut = 'proposee' ORDER BY h.cree_le");
    const enAttente = db.all("SELECT u.*, c.nom commune FROM utilisateurs u JOIN communes c ON c.id = u.commune_id WHERE u.roles LIKE '%declencheur_mairie%' AND u.habilitation_validee = 0");
    const habilites = db.all("SELECT u.*, c.nom commune FROM utilisateurs u JOIN communes c ON c.id = u.commune_id WHERE u.roles LIKE '%declencheur_mairie%' AND u.habilitation_validee = 1 ORDER BY c.nom, u.nom");
    res.rendre(vue(req, 'Habilitations', html`<h1>Habilitations à déclencher</h1>
      <section class="carte"><h2>Propositions des communes</h2>${props.length ? html`<table><tbody>${props.map((p) => html`<tr><td>${p.commune}</td><td>${p.nom} — ${p.qualite}<br><small>${p.email} · ${p.telephone}</small></td>
        <td><form method="post" action="/admin/habilitations/${p.id}" class="ligne"><button name="decision" value="valider" class="btn principal">Valider et créer le compte</button><button name="decision" value="refuser" class="btn discret">Refuser</button></form></td></tr>`)}</tbody></table>` : html`<p class="muted">Aucune.</p>`}</section>
      ${enAttente.length ? html`<section class="carte"><h2>Comptes en attente de validation</h2><ul>${enAttente.map((u) => html`<li>${u.commune} — ${u.nom} (${u.qualite || '—'}) <form method="post" action="/admin/habilitations/compte/${u.id}" class="enligne"><button class="btn">Valider</button></form></li>`)}</ul></section>` : ''}
      <section class="carte"><h2>Personnes habilitées</h2><table><tbody>${habilites.map((u) => html`<tr><td>${u.commune}</td><td>${u.nom}</td><td>${u.qualite || ''}</td><td>${u.telephone || ''}</td></tr>`)}</tbody></table></section>`));
  });
  r.post('/habilitations/:hid', (req, res) => {
    const p = db.get("SELECT * FROM demandes_habilitation WHERE id = ? AND statut = 'proposee'", Number(req.params.hid));
    if (!p) return res.redirect('/admin/habilitations');
    if (req.body.decision !== 'valider') {
      db.run("UPDATE demandes_habilitation SET statut = 'refusee', traite_le = ? WHERE id = ?", iso(), p.id);
      auditer(db, { utilisateurId: req.u.id, action: 'habilitation_refusee', cible: p.email });
      return res.redirect('/admin/habilitations');
    }
    const existant = db.get('SELECT * FROM utilisateurs WHERE email = ?', p.email);
    let mdp = null;
    if (existant) {
      if (existant.commune_id !== p.commune_id) { req.flash('Cette adresse appartient à un compte d’une autre structure.'); return res.redirect('/admin/habilitations'); }
      const roles = [...new Set([...json(existant.roles), 'declencheur_mairie'])];
      db.run('UPDATE utilisateurs SET roles = ?, habilitation_validee = 1, qualite = ?, telephone = ? WHERE id = ?', JSON.stringify(roles), p.qualite, p.telephone, existant.id);
    } else {
      mdp = motDePasseTemporaire();
      db.run('INSERT INTO utilisateurs (nom, email, telephone, qualite, commune_id, roles, habilitation_validee, mot_de_passe) VALUES (?,?,?,?,?,?,1,?)',
        p.nom, p.email, p.telephone, p.qualite, p.commune_id, JSON.stringify(['declencheur_mairie']), hacherMotDePasse(mdp));
    }
    db.run("UPDATE demandes_habilitation SET statut = 'validee', traite_le = ? WHERE id = ?", iso(), p.id);
    auditer(db, { utilisateurId: req.u.id, action: 'habilitation_validee', cible: p.email });
    res.redirect(mdp ? `/admin/utilisateurs?mdp=${encodeURIComponent(mdp)}&pour=${encodeURIComponent(p.email)}` : '/admin/habilitations');
  });
  r.post('/habilitations/compte/:uid', (req, res) => {
    db.run("UPDATE utilisateurs SET habilitation_validee = 1 WHERE id = ? AND roles LIKE '%declencheur_mairie%'", Number(req.params.uid));
    auditer(db, { utilisateurId: req.u.id, action: 'habilitation_validee', cible: `utilisateur ${req.params.uid}` });
    res.redirect('/admin/habilitations');
  });

  // ---------- Tableau d'astreinte (ADM-02) ----------
  r.get('/astreinte', (req, res) => {
    const creneaux = db.all('SELECT a.*, u.nom, u.telephone FROM astreintes a JOIN utilisateurs u ON u.id = a.utilisateur_id WHERE a.fin > ? ORDER BY a.debut, a.rang', iso(ajouterMinutes(maintenant(), -7 * 1440)));
    const cadres = db.all("SELECT * FROM utilisateurs WHERE actif = 1 AND roles LIKE '%cadre_astreinte%' ORDER BY nom");
    res.rendre(vue(req, 'Astreinte', html`<h1>Tableau d’astreinte</h1>
      <section class="carte"><table><thead><tr><th>Rang</th><th>Cadre</th><th>Début</th><th>Fin</th><th></th></tr></thead><tbody>
      ${creneaux.map((a) => html`<tr class="${a.debut <= iso() && a.fin > iso() ? 'ok' : ''}"><td>${a.rang === 1 ? 'Titulaire' : 'Suppléant'}</td><td>${a.nom} — ${a.telephone}</td><td>${dateHeure(a.debut)}</td><td>${dateHeure(a.fin)}</td>
        <td><form method="post" action="/admin/astreinte/${a.id}/supprimer"><button class="btn discret">Retirer</button></form></td></tr>`)}</tbody></table></section>
      <section class="carte"><h2>Ajouter un créneau</h2><form method="post" action="/admin/astreinte" class="grille-form">
        <label>Cadre<select name="utilisateur_id">${cadres.map((c) => html`<option value="${c.id}">${c.nom}</option>`)}</select></label>
        <label>Rang<select name="rang"><option value="1">Titulaire</option><option value="2">Suppléant</option></select></label>
        <label>Début<input type="datetime-local" name="debut" required></label><label>Fin<input type="datetime-local" name="fin" required></label>
        <button class="btn principal">Ajouter</button></form><p class="petit muted">Heures de Paris.</p></section>`));
  });
  const versIso = (local) => { // datetime-local (heure de Paris) → ISO UTC
    const t = new Date(`${local}:00Z`);
    const decal = new Date(t.toLocaleString('en-US', { timeZone: 'Europe/Paris' })) - new Date(t.toLocaleString('en-US', { timeZone: 'UTC' }));
    return new Date(t.getTime() - decal).toISOString();
  };
  r.post('/astreinte', (req, res) => {
    const b = req.body;
    const debut = versIso(b.debut), fin = versIso(b.fin);
    if (fin <= debut) { req.flash('La fin doit suivre le début.'); return res.redirect('/admin/astreinte'); }
    db.run('INSERT INTO astreintes (utilisateur_id, rang, debut, fin) VALUES (?,?,?,?)', Number(b.utilisateur_id), Number(b.rang) === 2 ? 2 : 1, debut, fin);
    auditer(db, { utilisateurId: req.u.id, action: 'astreinte_ajout', details: { utilisateur: b.utilisateur_id, debut, fin } });
    res.redirect('/admin/astreinte');
  });
  r.post('/astreinte/:aid/supprimer', (req, res) => {
    db.run('DELETE FROM astreintes WHERE id = ?', Number(req.params.aid));
    auditer(db, { utilisateurId: req.u.id, action: 'astreinte_retrait', cible: req.params.aid });
    res.redirect('/admin/astreinte');
  });

  // ---------- Paramètres et fiches réflexes (ADM-03) ----------
  r.get('/parametres', (req, res) => {
    res.rendre(vue(req, 'Paramètres', html`<h1>Paramètres</h1><form method="post" action="/admin/parametres" class="carte pile">
      ${Object.entries(LIBELLES_PARAM).map(([k, l]) => html`<label>${l}<input name="${k}" value="${db.param(k) || ''}" ${k.startsWith('sms_') ? '' : 'required'} ${k === 'sms_mdp' ? brut('type="password" autocomplete="off"') : ''}></label>`)}
      <button class="btn principal">Enregistrer</button></form>
      <form method="post" action="/admin/parametres/test-sms" class="carte ligne"><label>Envoyer un SMS de test au<input name="tel" value="${req.u.telephone || ''}" required></label><button class="btn">Tester la passerelle</button></form>
      <p class="petit muted carte">Passerelle : application « SMS Gateway for Android » (capcom6) en mode « Local Server », sur un téléphone Android avec carte SIM, branché et relié au même Wi-Fi que ce PC — comme pour la régulation des DPS. Sans passerelle, les messages sont seulement journalisés (onglet « Envois »).</p>`));
  });
  r.post('/parametres/test-sms', async (req, res) => {
    let statut;
    try { statut = await envoyerParPasserelle(db, { canal: 'sms', destinataire: req.body.tel, message: 'ASSDCA hébergement d’urgence : SMS de test.' }); } catch (e) { statut = `erreur : ${e.message}`; }
    req.flash(statut === 'envoye' ? 'SMS de test envoyé.' : `Échec de l’envoi (${statut}). Vérifiez l’adresse, l’identifiant et que le téléphone est sur le même Wi-Fi.`, statut === 'envoye' ? 'succes' : 'erreur');
    res.redirect('/admin/parametres');
  });

  // ---------- Accès internet : adresse fixe à donner aux mairies et aux bénévoles ----------
  r.get('/acces', async (req, res) => {
    const fixe = acces.adresseFixe(db);
    const qr = await QRCode.toDataURL(fixe, { margin: 1, width: 220 });
    const e = acces.ETAT;
    res.rendre(vue(req, 'Accès internet', html`<h1>Accès internet</h1>
      <div class="message ${e.etat === 'actif' ? 'succes' : 'attention'}">${e.etat === 'actif' ? html`Accès internet actif${e.annonce ? ` — adresse annoncée à ${dateHeure(e.annonce)}` : ' — annonce en cours'}.` : e.message || 'Accès internet inactif : seul le réseau local fonctionne.'}</div>
      <div class="grille-2"><section class="carte"><h2>Adresse fixe</h2>
        <p>À donner aux mairies conventionnées et aux bénévoles (favori, écran d’accueil du téléphone). Elle retrouve ce PC même après un redémarrage.</p>
        <p><code style="word-break:break-all">${fixe}</code></p><p class="centre"><img src="${qr}" alt="QR code de l’adresse fixe" width="220" height="220"></p>
        <p class="petit muted">Les liens envoyés par SMS aux bénévoles passent aussi par cette adresse.</p></section>
      <section class="carte"><h2>Autres adresses</h2>
        <p>Sur ce PC : <code>http://localhost:${process.env.PORT || 8091}</code></p>
        <p>Réseau local (Wi-Fi du local) : <code>http://${acces.ipLocale()}:${process.env.PORT || 8091}</code></p>
        ${e.url ? html`<p>Adresse internet du moment : <code>${e.url}</code> (change à chaque redémarrage : ne pas la diffuser)</p>` : ''}
        <h2>Important</h2><p>Le service n’est joignable que si ce PC est allumé, connecté à internet et que la fenêtre du serveur est ouverte. Pour une astreinte 24 h/24, il faut un PC dédié, branché en permanence.</p></section></div>`));
  });
  r.post('/parametres', (req, res) => {
    for (const k of Object.keys(LIBELLES_PARAM)) if (req.body[k] !== undefined) db.run('INSERT OR REPLACE INTO parametres (cle, valeur) VALUES (?,?)', k, String(req.body[k]).trim());
    auditer(db, { utilisateurId: req.u.id, action: 'parametres_maj', details: req.body });
    req.flash('Paramètres enregistrés.', 'succes'); res.redirect('/admin/parametres');
  });
  r.get('/fiches', (req, res) => {
    const fiches = db.all('SELECT * FROM fiches_reflexes ORDER BY id');
    res.rendre(vue(req, 'Fiches réflexes', html`<h1>Fiches réflexes</h1><p>Une action par ligne. À aligner sur le guide détaillé de gestion d’un hébergement d’urgence.</p>
      ${fiches.map((f) => html`<form method="post" action="/admin/fiches/${f.id}" class="carte pile"><label>Titre<input name="titre" value="${f.titre}" required></label>
        <label>Actions<textarea name="items" rows="${json(f.items).length + 1}">${json(f.items).join('\n')}</textarea></label><button class="btn">Enregistrer</button></form>`)}`));
  });
  r.post('/fiches/:fid', (req, res) => {
    const items = String(req.body.items || '').split('\n').map((x) => x.trim()).filter(Boolean);
    db.run('UPDATE fiches_reflexes SET titre = ?, items = ? WHERE id = ?', req.body.titre, JSON.stringify(items), Number(req.params.fid));
    auditer(db, { utilisateurId: req.u.id, action: 'fiche_reflexe_maj', cible: req.body.titre });
    res.redirect('/admin/fiches');
  });

  // ---------- Journaux (ADM-04) ----------
  r.get('/audit', (req, res) => {
    const filtre = req.query.action ? 'WHERE a.action LIKE ?' : '';
    const lignes = db.all(`SELECT a.*, u.nom FROM audit a LEFT JOIN utilisateurs u ON u.id = a.utilisateur_id ${filtre} ORDER BY a.id DESC LIMIT 500`, ...(req.query.action ? [`%${req.query.action}%`] : []));
    res.rendre(vue(req, 'Journal d’audit', html`<h1>Journal d’audit</h1><form class="ligne" method="get"><input name="action" value="${req.query.action || ''}" placeholder="Filtrer par action (declenchement, consultation_fiche, export…)"><button class="btn">Filtrer</button></form>
      <section class="carte"><table class="liste"><thead><tr><th>Horodatage</th><th>Utilisateur</th><th>Action</th><th>Cible</th><th>Détails</th><th>IP</th></tr></thead><tbody>
      ${lignes.map((l) => html`<tr><td>${dateHeure(l.horodatage)}</td><td>${l.nom || '—'}</td><td>${l.action}</td><td>${l.cible || ''}</td><td class="petit">${l.details || ''}</td><td class="petit">${l.ip || ''}</td></tr>`)}</tbody></table></section>`));
  });
  r.get('/envois', (req, res) => {
    const lignes = db.all('SELECT n.*, u.nom FROM notifications n LEFT JOIN utilisateurs u ON u.id = n.destinataire_id ORDER BY n.id DESC LIMIT 300');
    res.rendre(vue(req, 'Envois', html`<h1>Envois (SMS, appels, notifications)</h1>
      <div class="message info">Les SMS partent par la passerelle Android réglée dans Paramètres. Sans passerelle, ils sont seulement journalisés ici. Les « appels vocaux » ne sont pas possibles avec la passerelle : l’alerte repose sur le SMS et la notification.</div>
      <section class="carte"><table class="liste"><thead><tr><th>Horodatage</th><th>Canal</th><th>Destinataire</th><th>Message</th><th>Statut</th></tr></thead><tbody>
      ${lignes.map((l) => html`<tr><td>${dateHeure(l.cree_le)}</td><td>${l.canal}</td><td>${l.nom || ''}<br><small>${l.destinataire}</small></td><td class="petit">${l.message}</td><td>${l.statut}</td></tr>`)}</tbody></table></section>`));
  });

  app.use('/admin', r);
};
