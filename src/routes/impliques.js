// Suivi des impliqués (maquettes 8 à 13) : liste, enregistrement, fiche, accès, pointage, demandes, proches, départs.
'use strict';
const express = require('express');
const { html, brut, iso, heure, dateHeure, json, ajouterMinutes, maintenant } = require('../outils');
const { aRole, auditer, BESOINS, STATUTS_IMPLIQUE } = require('../services/socle');
const dem = require('../services/demandes');
const imp = require('../services/impliques');
const { membreAssdca, dispositif, voitNominatif, estChef, refuser } = require('./acces');
const { navDispositif, badgeImplique, chiffre } = require('../vues/gabarit');

const CATEGORIES_REQ = { materiel: 'Matériel', repas: 'Repas', demarche: 'Démarche', soutien: 'Soutien', message: 'Message', autre: 'Autre' };
const CELLULES = { accueil: 'Accueil', logistique: 'Logistique', restauration: 'Restauration', soutien: 'Soutien', direction: 'Chef de dispositif' };
const SERVICES = ['Poste de secours', 'Soutien psychologique', 'Services sociaux / CCAS', 'Mairie — cellule d’information', 'Assureur'];
const SOLUTIONS = ['Retour au domicile', 'Hébergement famille ou amis', 'Relogement par la mairie', 'Hôtel pris en charge', 'Structure d’hébergement adaptée', 'Autre'];

module.exports = (app) => {
  const db = app.locals.db;
  const r = express.Router();
  r.use(membreAssdca);
  const nominatif = (req, res, next) => (voitNominatif(req.u, req.d) ? next() : next(refuser('Accès réservé à la cellule accueil et au chef de dispositif.')));
  const accueil = (req, res, next) => (aRole(req.u, 'resp_accueil', 'admin') || estChef(req.u, req.d) ? next() : next(refuser('Réservé au responsable accueil et au chef de dispositif.')));
  const acces = (req, res, next) => (aRole(req.u, 'controle_acces', 'resp_accueil', 'benevole_accueil', 'admin', 'cadre_astreinte') || estChef(req.u, req.d) ? next() : next(refuser()));
  const ouvert = (req, res, next) => (['cloturee', 'reorientee'].includes(req.d.statut) && req.method === 'POST' ? next(new dem.ErreurMetier('Dispositif clôturé.')) : next());
  const implique = (req, res, next) => {
    const i = db.get('SELECT * FROM impliques WHERE id = ? AND demande_id = ?', Number(req.params.iid), req.d.id);
    if (!i) return next(refuser('Impliqué introuvable.'));
    // Présence à ne pas communiquer : accès restreint au responsable accueil et au chef de dispositif.
    if (i.presence_confidentielle && !(aRole(req.u, 'resp_accueil', 'admin') || estChef(req.u, req.d))) return next(refuser('Fiche à accès restreint.'));
    req.i = i; next();
  };
  const vue = (req, titre, onglet, corps, opts = {}) => ({ titre, u: req.u, demande: req.d, live: req.d.id, actif: '/pc', large: true, sousNav: navDispositif(req.d, req.u, onglet), corps, ...opts });

  // ---------- Liste (maquette 8) ----------
  r.get('/:id/impliques', dispositif, nominatif, (req, res) => {
    const d = req.d, q = req.query;
    let liste = db.all(`SELECT i.*, c.numero couchage, f.libelle foyer FROM impliques i LEFT JOIN couchages c ON c.id = i.couchage_id LEFT JOIN foyers f ON f.id = i.foyer_id
                        WHERE i.demande_id = ? AND i.fusionne_dans IS NULL ORDER BY i.cree_le DESC`, d.id);
    const cpt = imp.compteurs(db, d.id);
    if (q.statut) liste = liste.filter((i) => i.statut === q.statut);
    if (q.besoins) liste = liste.filter((i) => json(i.besoins).length);
    if (q.incomplets) liste = liste.filter((i) => i.incomplet);
    if (q.mineurs) liste = liste.filter((i) => i.mineur);
    if (q.texte) { const t = q.texte.toLowerCase(); liste = liste.filter((i) => `${i.nom || ''} ${i.prenom || ''} ${i.bracelet}`.toLowerCase().includes(t)); }
    const restreint = !(aRole(req.u, 'resp_accueil', 'admin') || estChef(req.u, d));
    res.rendre(vue(req, 'Impliqués', '/impliques', html`
      <div class="chiffres">${Object.entries(STATUTS_IMPLIQUE).map(([k, v]) => html`<a class="chiffre filtre ${q.statut === k ? 'actif' : ''} ${k === 'non_retrouve' && cpt.parStatut[k] ? 'alerte' : ''}" href="?statut=${k}"><b>${cpt.parStatut[k]}</b><span>${v.libelle}</span></a>`)}</div>
      <form class="carte ligne filtres" method="get">
        <input name="texte" value="${q.texte || ''}" placeholder="Nom ou bracelet" aria-label="Recherche">
        <select name="statut" aria-label="Statut"><option value="">Tous statuts</option>${Object.entries(STATUTS_IMPLIQUE).map(([k, v]) => html`<option value="${k}"${q.statut === k ? brut(' selected') : ''}>${v.libelle}</option>`)}</select>
        <label class="case"><input type="checkbox" name="besoins" value="1" ${q.besoins ? 'checked' : ''}> Besoins particuliers</label>
        <label class="case"><input type="checkbox" name="mineurs" value="1" ${q.mineurs ? 'checked' : ''}> Mineurs</label>
        <label class="case"><input type="checkbox" name="incomplets" value="1" ${q.incomplets ? 'checked' : ''}> Fiches incomplètes (${cpt.incomplets})</label>
        <button class="btn">Filtrer</button> <a href="/pc/${d.id}/enregistrer" class="btn principal">+ Enregistrer</a></form>
      <section class="carte"><table class="liste"><thead><tr><th>Bracelet</th><th>Nom</th><th>Foyer</th><th>Statut</th><th>Couchage</th><th>Besoins</th><th>Dernier contact</th></tr></thead><tbody>
      ${liste.map((i) => { const b = json(i.besoins); const masque = i.presence_confidentielle && restreint; return html`<tr class="${i.mineur_non_accompagne || i.statut === 'non_retrouve' ? 'urgent' : ''}">
        <td><a href="/pc/${d.id}/impliques/${i.id}">${i.bracelet}</a></td>
        <td>${masque ? html`<em>Accès restreint</em>` : html`<a href="/pc/${d.id}/impliques/${i.id}">${imp.nomAffiche(i)}</a>`}${i.mineur ? html` <span class="badge bleu">mineur</span>` : ''}${i.mineur_non_accompagne ? html` <span class="badge rouge">non accompagné</span>` : ''}${i.incomplet ? html` <span class="badge orange">incomplète</span>` : ''}${i.presence_confidentielle ? html` <span class="badge violet">confidentiel</span>` : ''}</td>
        <td class="petit">${masque ? '' : i.foyer}</td><td>${badgeImplique(i.statut)}</td><td>${i.couchage || '—'}</td>
        <td class="petit">${b.map((x) => BESOINS[x]).join(', ')}${b.includes('interprete') ? html` <strong>🗣</strong>` : ''}</td><td class="petit">${heure(i.dernier_contact_le)}</td></tr>`; })}
      </tbody></table>${!liste.length ? html`<p class="muted">Aucun impliqué.</p>` : ''}</section>`));
  });

  // ---------- Enregistrement (maquette 9) ----------
  r.get('/:id/enregistrer', dispositif, nominatif, (req, res) => {
    const d = req.d;
    const mode = req.query.mode === 'complet' ? 'complet' : 'rapide';
    res.rendre(vue(req, 'Enregistrer un impliqué', '/enregistrer', html`
      <div class="onglets"><a href="?mode=rapide" class="${mode === 'rapide' ? 'actif' : ''}">Enregistrement rapide (afflux)</a><a href="?mode=complet" class="${mode === 'complet' ? 'actif' : ''}">Fiche complète</a>
        <a href="/hors-ligne/${d.id}">Mode hors connexion</a></div>
      <form method="post" action="/pc/${d.id}/enregistrer" class="carte grille-form" autocomplete="off">
        <input type="hidden" name="rapide" value="${mode === 'rapide' ? '1' : ''}">
        <label>N° de bracelet<span class="ligne"><input name="bracelet" required inputmode="numeric" autofocus value="${req.query.suivant || ''}" data-scan><button type="button" class="btn discret" data-scanner>📷 Lire</button></span></label>
        <label>Nom<input name="nom"></label><label>Prénom<input name="prenom"></label>
        <label>Année de naissance<input name="annee_naissance" inputmode="numeric" pattern="[0-9]{4}" maxlength="4"></label>
        <label class="case"><input type="checkbox" name="mineur" value="1"> Mineur</label>
        <label>Rattacher au foyer du bracelet<input name="foyer_bracelet" inputmode="numeric" value="${req.query.foyer || ''}" placeholder="vide = nouveau foyer"></label>
        ${mode === 'complet' ? html`<label>Adresse habituelle<input name="adresse"></label><label>Téléphone<input name="telephone" type="tel"></label><label>Personne à prévenir<input name="personne_a_prevenir"></label>` : ''}
        <fieldset class="pleine"><legend>Besoins particuliers (aucune information médicale)</legend>
          <div class="cases">${Object.entries(BESOINS).map(([k, l]) => html`<label class="case"><input type="checkbox" name="besoins" value="${k}"> ${l}</label>`)}</div></fieldset>
        <fieldset class="pleine"><legend>Information et accords</legend>
          <label class="case"><input type="checkbox" name="information_remise" value="1" ${mode === 'complet' ? 'required' : ''}> Mention d’information remise (<a href="/static/mention-information.html" target="_blank">voir</a>)</label>
          <label class="case"><input type="checkbox" name="accord_proches" value="1"> Accepte que sa présence soit confirmée à ses proches</label>
          <label class="case"><input type="checkbox" name="accord_ccas" value="1"> Accepte la transmission d’une fiche de liaison au CCAS</label>
          <label class="case"><input type="checkbox" name="accord_suivi" value="1"> Accepte d’être rappelé(e) après son départ (7 et 30 jours)</label>
          <label class="case"><input type="checkbox" name="presence_confidentielle" value="1"> Présence à ne pas communiquer</label></fieldset>
        <p class="petit muted pleine">Une personne qui ne peut ou ne veut pas décliner son identité est enregistrée sous son seul numéro de bracelet.</p>
        <div class="actions pleine"><button class="btn principal grand">Enregistrer</button></div>
      </form>`));
  });
  r.post('/:id/enregistrer', dispositif, nominatif, ouvert, (req, res) => {
    const { implique: i, doublons } = imp.enregistrer(db, req.u, req.d.id, { ...req.body, besoins: [].concat(req.body.besoins || []) });
    if (doublons.length) return res.redirect(`/pc/${req.d.id}/doublons?a=${doublons[0].id}&b=${i.id}`);
    req.flash(html`Bracelet ${i.bracelet} enregistré${i.mineur_non_accompagne ? ' — MINEUR NON ACCOMPAGNÉ : le chef de dispositif est alerté' : ''}. <a href="/pc/${req.d.id}/enregistrer?foyer=${i.bracelet}">Enregistrer un autre membre du foyer</a> · <a href="/pc/${req.d.id}/impliques/${i.id}">Ouvrir la fiche</a>`, i.mineur_non_accompagne ? 'erreur' : 'succes');
    res.redirect(`/pc/${req.d.id}/enregistrer${req.body.rapide ? '' : '?mode=complet'}`);
  });

  r.get('/:id/doublons', dispositif, nominatif, (req, res) => {
    const a = imp.chargerImplique(db, req.query.a), b = imp.chargerImplique(db, req.query.b);
    if (a.demande_id !== req.d.id || b.demande_id !== req.d.id) throw refuser();
    const carte = (i) => html`<section class="carte"><h2>Bracelet ${i.bracelet}</h2><p>${imp.nomAffiche(i)} — ${i.annee_naissance || '?'}<br>Enregistré à ${heure(i.cree_le)} · ${badgeImplique(i.statut)}</p>
      <form method="post" action="/pc/${req.d.id}/doublons"><input type="hidden" name="garder" value="${i.id}"><input type="hidden" name="fusionner" value="${i.id === a.id ? b.id : a.id}"><button class="btn principal">Conserver cette fiche et fusionner</button></form></section>`;
    res.rendre(vue(req, 'Doublon probable', '/impliques', html`<h1>Doublon probable</h1><p>Même nom et même année de naissance. Vérifiez auprès de la personne avant de fusionner.</p>
      <div class="grille-2">${carte(a)}${carte(b)}</div><p><a href="/pc/${req.d.id}/impliques/${b.id}">Ce ne sont pas les mêmes personnes</a></p>`));
  });
  r.post('/:id/doublons', dispositif, nominatif, ouvert, (req, res) => {
    imp.fusionner(db, req.u, req.body.garder, req.body.fusionner);
    req.flash('Fiches fusionnées.', 'succes');
    res.redirect(`/pc/${req.d.id}/impliques/${req.body.garder}`);
  });

  // ---------- Fiche (maquette 10) ----------
  r.get('/:id/impliques/:iid', dispositif, nominatif, implique, (req, res) => {
    const d = req.d;
    const f = imp.fiche(db, req.i.id);
    const i = f.implique;
    auditer(db, { utilisateurId: req.u.id, action: 'consultation_fiche', cible: `implique ${i.id}`, ip: req.ip }); // FIC-07
    const zone = imp.zoneConseillee(db, i);
    const libres = imp.couchagesLibres(db, d.id);
    const b = json(i.besoins);
    const articlesPret = d.lot_id ? db.all("SELECT * FROM articles WHERE lot_id = ? AND categorie IN ('couchage','hygiene','electrique') ORDER BY designation", d.lot_id) : [];
    const coche = (n, l) => html`<label class="case"><input type="checkbox" name="${n}" value="1" ${i[n] ? 'checked' : ''}><input type="hidden" name="${n}_soumis" value="1"> ${l}</label>`;
    const actif = ['enregistre', 'present', 'sorti_temporairement', 'non_retrouve'].includes(i.statut);
    res.rendre(vue(req, imp.nomAffiche(i), '/impliques', html`
      <div class="fiche-tete"><div><h1>${imp.nomAffiche(i)} ${badgeImplique(i.statut)}</h1>
        <p>Bracelet <strong>${i.bracelet}</strong>${i.annee_naissance ? ` · né(e) en ${i.annee_naissance}` : ''}${i.mineur ? html` · <span class="badge bleu">mineur</span>` : ''}${i.incomplet ? html` · <span class="badge orange">fiche incomplète</span>` : ''}
        ${f.couchage ? html` · couchage <strong>${f.couchage.numero}</strong>` : ''}${i.orientation_destination ? ` · orienté vers ${i.orientation_destination}` : ''}</p></div>
        ${actif ? html`<a class="btn principal" href="/pc/${d.id}/depart?ids=${f.foyer.filter((m) => imp.ACTIFS_CENTRE.includes(m.statut)).map((m) => m.id).join(',')}">Préparer le départ du foyer</a>` : ''}</div>
      ${i.mineur_non_accompagne ? html`<div class="message erreur"><strong>Mineur non accompagné.</strong> Sortie bloquée. Appliquer la procédure de signalement (chef de dispositif). Rattacher un adulte du foyer dès qu’il est identifié.</div>` : ''}
      ${i.statut === 'non_retrouve' ? html`<div class="message erreur">Non retrouvé au dernier pointage général. Le pointage d’une entrée au contrôle des accès lève l’alerte.</div>` : ''}
      <div class="grille-3">
        <section class="carte"><h2>Identité et contacts</h2>
          <form method="post" action="/pc/${d.id}/impliques/${i.id}/completer" class="pile">
            <label>Nom<input name="nom" value="${i.nom || ''}"></label><label>Prénom<input name="prenom" value="${i.prenom || ''}"></label>
            <label>Année de naissance<input name="annee_naissance" value="${i.annee_naissance || ''}" inputmode="numeric"></label>
            <label>Adresse habituelle<input name="adresse" value="${i.adresse || ''}"></label><label>Téléphone<input name="telephone" value="${i.telephone || ''}"></label>
            <label>Personne à prévenir<input name="personne_a_prevenir" value="${i.personne_a_prevenir || ''}"></label>
            <fieldset><legend>Besoins particuliers</legend><input type="hidden" name="besoins_soumis" value="1"><div class="cases">${Object.entries(BESOINS).map(([k, l]) => html`<label class="case"><input type="checkbox" name="besoins" value="${k}" ${b.includes(k) ? 'checked' : ''}> ${l}</label>`)}</div></fieldset>
            <fieldset><legend>Information et accords</legend>${coche('information_remise', 'Mention d’information remise')}${coche('accord_proches', 'Confirmation de présence aux proches')}${coche('accord_ccas', 'Fiche de liaison CCAS')}${coche('accord_suivi', 'Rappel après départ')}${coche('presence_confidentielle', 'Présence à ne pas communiquer')}</fieldset>
            <label>Notes utiles à l’accueil<textarea name="notes" rows="2">${i.notes || ''}</textarea></label>
            <p class="petit avertissement">Faits utiles à l’accueil uniquement : aucune mention médicale, aucun jugement.</p>
            <button class="btn">Enregistrer la fiche</button></form>
        </section>
        <section class="carte"><h2>Foyer (${f.foyer.length})</h2>
          <ul>${f.foyer.map((m) => html`<li>${m.id === i.id ? html`<strong>${imp.nomAffiche(m)}</strong>` : html`<a href="/pc/${d.id}/impliques/${m.id}">${imp.nomAffiche(m)}</a>`} ${m.mineur ? '(mineur)' : ''} ${badgeImplique(m.statut)}</li>`)}</ul>
          ${f.referent ? html`<p class="petit">Adulte référent : ${imp.nomAffiche(f.referent)} (bracelet ${f.referent.bracelet})</p>` : ''}
          ${actif ? html`<form method="post" action="/pc/${d.id}/impliques/${i.id}/rattacher" class="ligne"><input name="bracelet" placeholder="Bracelet d’un membre" inputmode="numeric" required aria-label="Bracelet"><button class="btn discret">Regrouper</button></form>
          <form method="post" action="/pc/${d.id}/foyers/${i.foyer_id}/couchages"><button class="btn">Attribuer les couchages du foyer</button></form>
          <form method="post" action="/pc/${d.id}/foyers/${i.foyer_id}/kits"><button class="btn">Remettre un kit à chaque membre</button></form>` : ''}
          <h2>Couchage</h2>
          ${actif ? html`<form method="post" action="/pc/${d.id}/impliques/${i.id}/couchage" class="ligne"><select name="couchage_id" aria-label="Couchage">
            ${['calme', 'familles', 'adultes'].map((z) => { const ls = libres.filter((c) => c.zone === z); return ls.length ? html`<optgroup label="${z === zone ? `${z} (conseillé)` : z}">${ls.map((c, k) => html`<option value="${c.id}"${z === zone && k === 0 ? brut(' selected') : ''}>${c.numero}</option>`)}</optgroup>` : ''; })}
            </select><button class="btn">${f.couchage ? 'Changer' : 'Attribuer'}</button></form>
            ${b.includes('pmr') || b.includes('fauteuil') ? html`<p class="petit">Mobilité réduite : zone calme et accessible conseillée ; signalé sur la liste d’évacuation.</p>` : ''}` : ''}
          <h2>Remises et prêts</h2>
          ${actif ? html`<form method="post" action="/pc/${d.id}/impliques/${i.id}/kit"><button class="btn discret">Remettre un kit hygiène</button></form>
          <form method="post" action="/pc/${d.id}/impliques/${i.id}/pret" class="ligne"><select name="article_id" aria-label="Article prêté">${articlesPret.map((a) => html`<option value="${a.id}">${a.designation}</option>`)}</select><input type="number" name="quantite" value="1" min="1" aria-label="Quantité"><button class="btn discret">Prêter</button></form>` : ''}
          ${f.prets.length ? html`<p class="petit">En prêt : ${f.prets.map((p) => `${p.quantite} × ${p.designation}`).join(', ')}</p>` : ''}
        </section>
        <section class="carte"><h2>Demandes en cours</h2>
          <ul>${f.requetes.map((q) => html`<li><span class="badge ${q.statut === 'fait' ? 'gris' : q.urgent ? 'rouge' : 'orange'}">${q.statut === 'a_faire' ? 'À faire' : q.statut === 'en_cours' ? 'En cours' : 'Fait'}</span> ${q.objet} <small class="muted">(${CELLULES[q.cellule]})</small></li>`)}</ul>
          ${actif ? html`<form method="post" action="/pc/${d.id}/requetes" class="pile"><input type="hidden" name="implique_id" value="${i.id}">
            <input name="objet" required placeholder="Nouvelle demande" aria-label="Objet"><span class="ligne"><select name="categorie" aria-label="Catégorie">${Object.entries(CATEGORIES_REQ).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select>
            <label class="case"><input type="checkbox" name="urgent" value="1"> Urgent</label><button class="btn discret">Ajouter</button></span></form>
          <h2>Orientation</h2>
          <form method="post" action="/pc/${d.id}/impliques/${i.id}/orienter-service" class="ligne"><select name="service" aria-label="Service">${SERVICES.map((s) => html`<option>${s}</option>`)}</select><button class="btn discret">Orienter (tracé sans contenu)</button></form>
          <details><summary>Prise en charge ailleurs (hôpital, autre centre…)</summary><form method="post" action="/pc/${d.id}/impliques/${i.id}/orienter" class="pile">
            <input name="destination" required placeholder="Destination"><label class="case"><input type="checkbox" name="liberer" value="1"> Libérer le couchage</label><button class="btn">Statut « orienté »</button></form></details>` : ''}
          <h2>Chronologie</h2>
          <ol class="mc compact">${f.chronologie.map((m) => html`<li><time>${dateHeure(m.horodatage)}</time><em>${m.auteur || 'système'}</em><p>${m.details || m.type}</p></li>`)}</ol>
        </section>
      </div>`));
  });

  const post = (chemin, fn) => r.post(`/:id/impliques/:iid/${chemin}`, dispositif, nominatif, ouvert, implique, (req, res) => {
    const msg = fn(req);
    if (msg) req.flash(msg, 'succes');
    res.redirect(`/pc/${req.d.id}/impliques/${req.i.id}`);
  });
  post('completer', (req) => { imp.completer(db, req.u, req.i.id, { ...req.body, besoins: [].concat(req.body.besoins || []) }); return 'Fiche enregistrée.'; });
  post('couchage', (req) => { imp.attribuerCouchage(db, req.u, req.i.id, req.body.couchage_id); return 'Couchage attribué.'; });
  post('kit', (req) => { imp.remettreKit(db, req.u, req.i.id); return 'Kit remis.'; });
  post('pret', (req) => { imp.pretMateriel(db, req.u, req.i.id, req.body.article_id, req.body.quantite); return 'Prêt enregistré.'; });
  post('rattacher', (req) => { imp.rattacherFoyer(db, req.u, req.i.id, req.body.bracelet); return 'Foyer regroupé.'; });
  post('orienter', (req) => { imp.orienter(db, req.u, req.i.id, req.body.destination, req.body.liberer === '1'); return 'Orientation enregistrée.'; });
  post('orienter-service', (req) => { imp.orienterService(db, req.u, req.i.id, req.body.service); return 'Orientation tracée.'; });
  r.post('/:id/foyers/:fid/couchages', dispositif, nominatif, ouvert, (req, res) => {
    const n = imp.attribuerCouchageFoyer(db, req.u, Number(req.params.fid));
    req.flash(`${n} couchage(s) attribué(s).`, 'succes'); res.redirect(req.get('referer') || `/pc/${req.d.id}/impliques`);
  });
  r.post('/:id/foyers/:fid/kits', dispositif, nominatif, ouvert, (req, res) => {
    const membres = imp.membresFoyer(db, Number(req.params.fid)).filter((m) => m.demande_id === req.d.id && imp.ACTIFS_CENTRE.includes(m.statut));
    for (const m of membres) imp.remettreKit(db, req.u, m.id);
    req.flash(`${membres.length} kit(s) remis.`, 'succes'); res.redirect(req.get('referer') || `/pc/${req.d.id}/impliques`);
  });

  // ---------- Contrôle des accès (maquette 11, gauche) ----------
  r.get('/:id/acces', dispositif, acces, (req, res) => {
    const d = req.d;
    const dernier = req.query.dernier ? db.get('SELECT * FROM impliques WHERE id = ? AND demande_id = ?', Number(req.query.dernier), d.id) : null;
    const dehors = db.all("SELECT * FROM impliques WHERE demande_id = ? AND statut = 'sorti_temporairement' AND fusionne_dans IS NULL ORDER BY retour_prevu_le", d.id);
    const retour = new Date(ajouterMinutes(maintenant(), 120)).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
    res.rendre(vue(req, 'Contrôle des accès', '/acces', html`
      <div class="grille-2">
        <section class="carte"><h2>Pointer une entrée ou une sortie</h2>
          <form method="post" action="/pc/${d.id}/acces" class="pile">
            <label>Bracelet<span class="ligne"><input name="bracelet" required inputmode="numeric" autofocus data-scan><button type="button" class="btn discret" data-scanner>📷 Lire</button></span></label>
            <div class="ligne"><button name="sens" value="entree" class="btn principal grand">Entrée</button><button name="sens" value="sortie" class="btn grand">Sortie temporaire</button></div>
            <label>Retour prévu à<input type="time" name="retour" value="${retour}"></label>
            <label>Accompagnant (obligatoire pour un mineur)<input name="accompagnant" inputmode="numeric" placeholder="Bracelet de l’adulte du foyer"></label>
          </form>
          ${dernier ? html`<div class="message ${dernier.statut === 'sorti_temporairement' ? 'attention' : 'succes'}"><strong>${imp.nomAffiche(dernier)}</strong> — ${badgeImplique(dernier.statut)}</div>` : ''}
          <p class="petit muted">Pour un départ définitif, orienter la personne vers l’accueil.</p>
        </section>
        <section class="carte"><h2>Sortis temporairement (${dehors.length})</h2>
          <table><thead><tr><th>Bracelet</th><th>Nom</th><th>Retour prévu</th></tr></thead><tbody>
          ${dehors.map((i) => html`<tr class="${i.alerte_retour_le ? 'urgent' : ''}"><td>${i.bracelet}</td><td>${i.presence_confidentielle ? '—' : imp.nomAffiche(i)}</td><td>${heure(i.retour_prevu_le)}${i.alerte_retour_le ? ' ⚠ en retard' : ''}</td></tr>`)}</tbody></table>
        </section>
      </div>`));
  });
  r.post('/:id/acces', dispositif, acces, ouvert, (req, res) => {
    let retourPrevu = null;
    if (req.body.sens === 'sortie' && /^\d{2}:\d{2}$/.test(req.body.retour || '')) {
      const [h, m] = req.body.retour.split(':').map(Number);
      const t = maintenant();
      const paris = new Date(t.toLocaleString('en-US', { timeZone: 'Europe/Paris' }));
      const cible = new Date(paris); cible.setHours(h, m, 0, 0);
      if (cible < paris) cible.setDate(cible.getDate() + 1);
      retourPrevu = new Date(t.getTime() + (cible - paris)).toISOString();
    }
    const r2 = imp.pointerAcces(db, req.u, req.d.id, req.body.bracelet, req.body.sens, { retourPrevu, accompagnant: req.body.accompagnant || null });
    req.flash(r2.message, 'succes');
    res.redirect(`/pc/${req.d.id}/acces?dernier=${r2.implique.id}`);
  });

  // ---------- Pointage général (maquette 11, droite) ----------
  r.get('/:id/pointage', dispositif, acces, (req, res) => {
    const d = req.d;
    const p = imp.pointageEnCours(db, d.id);
    const e = p ? imp.ecartsPointage(db, p.id) : null;
    const derniers = db.all('SELECT * FROM pointages WHERE demande_id = ? AND clos_le IS NOT NULL ORDER BY id DESC LIMIT 5', d.id);
    const nom = (i) => (i.presence_confidentielle ? `Bracelet ${i.bracelet}` : imp.nomAffiche(i));
    res.rendre(vue(req, 'Pointage général', '/pointage', html`
      ${!p ? html`<section class="carte"><h2>Pointage général</h2><p>Compare les personnes pointées à l’effectif théorique et liste les écarts. Rappel toutes les ${db.param('intervalle_pointage_general_h')} h.</p>
        <form method="post" action="/pc/${d.id}/pointage/lancer"><button class="btn principal grand">Lancer un pointage général</button></form></section>`
    : html`<div class="grille-2"><section class="carte"><h2>Pointage en cours depuis ${heure(p.lance_le)}</h2>
        <div class="chiffres">${chiffre(`${e.pointes}/${p.effectif_theorique}`, 'pointés / attendus')}${chiffre(e.absents.length, 'restent à pointer', e.absents.length ? 'attention' : 'ok')}</div>
        <form method="post" action="/pc/${d.id}/pointage/${p.id}" class="ligne"><input name="bracelet" required inputmode="numeric" autofocus data-scan aria-label="Bracelet"><button type="button" class="btn discret" data-scanner>📷</button><button class="btn principal">Pointer</button></form>
        <form method="post" action="/pc/${d.id}/pointage/${p.id}/clore" class="confirmer" data-confirmer="Clore le pointage ? Les ${e.absents.length} personne(s) non pointée(s) passeront au statut « non retrouvé »."><button class="btn danger">Clore le pointage</button></form></section>
        <section class="carte"><h2>Restent à pointer</h2><ul class="colonnes">${e.absents.map((i) => html`<li>${i.bracelet} — ${nom(i)}</li>`)}</ul>
        ${e.horsEffectif.length ? html`<h3>Pointés mais hors effectif</h3><ul>${e.horsEffectif.map((i) => html`<li>${i.bracelet} — ${badgeImplique(i.statut)}</li>`)}</ul>` : ''}</section></div>`}
      ${derniers.length ? html`<section class="carte"><h2>Pointages précédents</h2><ul>${derniers.map((x) => html`<li>${dateHeure(x.lance_le)} : ${x.effectif_pointe}/${x.effectif_theorique}</li>`)}</ul></section>` : ''}`));
  });
  r.post('/:id/pointage/lancer', dispositif, acces, ouvert, (req, res) => { imp.lancerPointage(db, req.u, req.d.id); res.redirect(`/pc/${req.d.id}/pointage`); });
  r.post('/:id/pointage/:pid', dispositif, acces, ouvert, (req, res) => { const i = imp.pointer(db, req.u, req.params.pid, req.body.bracelet); req.flash(`Bracelet ${i.bracelet} pointé.`, 'succes'); res.redirect(`/pc/${req.d.id}/pointage`); });
  r.post('/:id/pointage/:pid/clore', dispositif, acces, ouvert, (req, res) => {
    const e = imp.clorePointage(db, req.u, req.params.pid);
    req.flash(`Pointage clos : ${e.absents.length} non retrouvé(s).`, e.absents.length ? 'erreur' : 'succes');
    res.redirect(`/pc/${req.d.id}/pointage`);
  });

  // ---------- Demandes des impliqués (maquette 12) ----------
  r.get('/:id/demandes', dispositif, nominatif, (req, res) => {
    const d = req.d;
    const qs = db.all(`SELECT q.*, i.bracelet, i.nom, i.prenom, i.sans_identite FROM requetes q LEFT JOIN impliques i ON i.id = q.implique_id
                       WHERE q.demande_id = ? AND (q.statut != 'fait' OR q.clos_le > ?) ORDER BY q.urgent DESC, q.cree_le`, d.id, iso(ajouterMinutes(maintenant(), -240)));
    const filtre = req.query.cellule;
    const liste = filtre ? qs.filter((q) => q.cellule === filtre) : qs;
    const col = (statut, titre) => html`<section class="colonne"><h2>${titre} (${liste.filter((q) => q.statut === statut).length})</h2>
      ${liste.filter((q) => q.statut === statut).map((q) => html`<article class="ticket ${q.urgent ? 'urgent' : ''}"><p>${q.objet}</p>
        <small>${q.implique_id ? html`<a href="/pc/${d.id}/impliques/${q.implique_id}">${imp.nomAffiche(q)}</a> · ` : ''}${CELLULES[q.cellule]} · ${heure(q.cree_le)}</small>
        <form method="post" action="/pc/${d.id}/requetes/${q.id}" class="ligne">${statut !== 'a_faire' ? html`<button name="statut" value="${statut === 'fait' ? 'en_cours' : 'a_faire'}" class="btn discret">←</button>` : ''}${statut !== 'fait' ? html`<button name="statut" value="${statut === 'a_faire' ? 'en_cours' : 'fait'}" class="btn discret">${statut === 'a_faire' ? 'Prendre' : 'Fait'} →</button>` : ''}</form></article>`)}</section>`;
    res.rendre(vue(req, 'Demandes', '/demandes', html`
      <form method="post" action="/pc/${d.id}/requetes" class="carte ligne"><input name="objet" required placeholder="Nouvelle demande (générale ou pour un impliqué)" aria-label="Objet">
        <input name="bracelet" placeholder="Bracelet (facultatif)" inputmode="numeric" aria-label="Bracelet"><select name="categorie" aria-label="Catégorie">${Object.entries(CATEGORIES_REQ).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select>
        <label class="case"><input type="checkbox" name="urgent" value="1"> Urgent</label><button class="btn principal">Ajouter</button></form>
      <p class="onglets"><a href="?" class="${!filtre ? 'actif' : ''}">Toutes les cellules</a>${Object.entries(CELLULES).map(([k, l]) => html`<a href="?cellule=${k}" class="${filtre === k ? 'actif' : ''}">${l}</a>`)}</p>
      <div class="kanban">${col('a_faire', 'À faire')}${col('en_cours', 'En cours')}${col('fait', 'Fait (4 dernières heures)')}</div>`));
  });
  r.post('/:id/requetes', dispositif, nominatif, ouvert, (req, res) => {
    let iid = req.body.implique_id || null;
    if (!iid && req.body.bracelet) { const i = imp.parBracelet(db, req.d.id, req.body.bracelet); if (!i) throw new dem.ErreurMetier('Bracelet inconnu.'); iid = i.id; }
    imp.creerRequete(db, req.u, req.d.id, { implique_id: iid, objet: req.body.objet, categorie: req.body.categorie, urgent: req.body.urgent });
    res.redirect(req.get('referer') || `/pc/${req.d.id}/demandes`);
  });
  r.post('/:id/requetes/:qid', dispositif, nominatif, (req, res) => {
    const q = db.get('SELECT * FROM requetes WHERE id = ? AND demande_id = ?', Number(req.params.qid), req.d.id);
    if (!q) throw refuser();
    imp.changerStatutRequete(db, req.u, q.id, req.body.statut);
    res.redirect(`/pc/${req.d.id}/demandes`);
  });

  // ---------- Renseignements aux proches ----------
  r.get('/:id/proches', dispositif, nominatif, (req, res) => {
    const d = req.d;
    const voitRegistre = aRole(req.u, 'resp_accueil', 'admin') || estChef(req.u, d);
    const reg = voitRegistre ? db.all('SELECT r.*, u.nom auteur FROM registre_proches r LEFT JOIN utilisateurs u ON u.id = r.auteur_id WHERE demande_id = ? ORDER BY horodatage DESC', d.id) : [];
    const res2 = req.query.resultat;
    res.rendre(vue(req, 'Renseignements aux proches', '/proches', html`
      <div class="grille-2"><section class="carte"><h2>Une personne demande des nouvelles</h2>
        <form method="post" action="/pc/${d.id}/proches" class="pile">
          <label>Personne recherchée (nom, prénom)<input name="personne" required></label>
          <label>Demandeur<input name="demandeur" placeholder="Nom de la personne qui appelle"></label>
          <label>Lien déclaré<input name="lien" placeholder="Fille, voisin, employeur…"></label>
          <label>Canal<select name="canal"><option>Téléphone</option><option>Sur place</option><option>Courriel</option><option>Mairie</option></select></label>
          <p class="petit avertissement">Vérifiez l’identité du demandeur. Seule la présence peut être confirmée — jamais l’état de la personne ni son emplacement dans le centre.</p>
          <button class="btn principal">Rechercher et inscrire au registre</button></form>
        ${res2 ? html`<div class="message ${res2 === 'confirme' ? 'succes' : 'attention'}">${{
      confirme: 'Vous pouvez confirmer la présence de la personne. Ne communiquez ni son état ni son emplacement.',
      message: 'Ne confirmez pas la présence. Proposez de transmettre un message : une demande a été créée pour l’accueil.',
      non_trouve: 'Aucune information à communiquer. Orientez vers la cellule d’information de la mairie ou de la préfecture.',
    }[res2]}</div>` : ''}</section>
      ${voitRegistre ? html`<section class="carte"><h2>Registre (${reg.length})</h2><table><thead><tr><th>Heure</th><th>Canal</th><th>Recherché</th><th>Lien</th><th>Réponse</th></tr></thead><tbody>
        ${reg.map((x) => html`<tr><td>${heure(x.horodatage)}</td><td>${x.canal}</td><td>${x.personne_recherchee}</td><td>${x.lien_declare || ''}</td><td class="petit">${x.reponse}</td></tr>`)}</tbody></table>
        <p class="petit muted">Registre effacé à la clôture du dispositif.</p></section>` : ''}</div>`));
  });
  r.post('/:id/proches', dispositif, nominatif, ouvert, (req, res) => {
    const x = imp.rechercherProche(db, req.u, req.d.id, req.body);
    res.redirect(`/pc/${req.d.id}/proches?resultat=${x.resultat}`);
  });

  // ---------- Départ (maquette 13) ----------
  r.get('/:id/depart', dispositif, nominatif, (req, res) => {
    const d = req.d;
    const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean);
    const restants = imp.aRegulariser(db, d.id);
    const ss = imp.sansSolution(db, d.id);
    if (!ids.length) {
      const foyers = new Map();
      for (const i of restants) { const k = i.foyer_id || `i${i.id}`; foyers.set(k, [...(foyers.get(k) || []), i]); }
      return res.rendre(vue(req, 'Départs', '/impliques', html`<h1>Départs</h1>
        <section class="carte"><h2>Foyers encore présents (${foyers.size})</h2><table><thead><tr><th>Foyer</th><th>Membres</th><th></th></tr></thead><tbody>
        ${[...foyers.values()].map((ms) => html`<tr><td>${ms[0].nom ? `Foyer ${ms[0].nom.toUpperCase()}` : `Bracelet ${ms[0].bracelet}`}</td><td>${ms.map((m) => html`${imp.nomAffiche(m)} ${badgeImplique(m.statut)} `)}</td>
          <td><a class="btn" href="?ids=${ms.map((m) => m.id).join(',')}">Préparer le départ</a></td></tr>`)}</tbody></table></section>
        <section class="carte"><h2>Sans solution de sortie — état transmis à la mairie (sans nom)</h2>
        <table><thead><tr><th>Foyer</th><th>Personnes</th><th>Mineurs</th><th>Besoins</th></tr></thead><tbody>${ss.map((f) => html`<tr><td>${f.foyer}</td><td>${f.personnes}</td><td>${f.mineurs}</td><td>${f.besoins.join(', ')}</td></tr>`)}</tbody></table>
        <form method="post" action="/pc/${d.id}/point-situation"><input type="hidden" name="commentaire" value="État des foyers sans solution de sortie."><button class="btn">Transmettre l’état à la mairie</button></form></section>`));
    }
    const p = imp.preparerDepart(db, ids);
    if (p.personnes.some((x) => x.demande_id !== d.id)) throw refuser();
    res.rendre(vue(req, 'Départ', '/impliques', html`<h1>Départ — ${p.personnes.length} personne(s)</h1>
      <form method="post" action="/pc/${d.id}/depart" class="grille-2">
        <input type="hidden" name="ids" value="${ids.join(',')}">
        <section class="carte"><h2>Personnes</h2><ul>${p.personnes.map((x) => html`<li>${imp.nomAffiche(x)} ${x.mineur ? '(mineur)' : ''} ${badgeImplique(x.statut)}</li>`)}</ul>
          <h2>Solution de sortie</h2>
          <label>Solution<select name="solution">${SOLUTIONS.map((s) => html`<option>${s}</option>`)}</select></label>
          <label>Destination<input name="destination" placeholder="Commune ou adresse (facultatif)"></label>
          <label>Moyen de transport<input name="transport" placeholder="Véhicule personnel, taxi, navette mairie…"></label>
          <label>Heure<input type="time" name="heure"></label></section>
        <section class="carte"><h2>Vérifications avant départ</h2>
          ${p.demandes.length ? html`<div class="message attention">${p.demandes.length} demande(s) en cours : ${p.demandes.map((q) => q.objet).join(' ; ')}</div>` : ''}
          ${p.prets.length ? html`<div class="message info">Matériel prêté : ${p.prets.map((x) => `${x.quantite} × ${x.designation}`).join(', ')} — sera versé au suivi du lot comme restitué.</div>` : ''}
          ${Object.entries(imp.VERIFICATIONS_DEPART).map(([k, l]) => html`<label class="case"><input type="checkbox" name="verifications" value="${k}"> ${l}</label>`)}
          <p class="petit">Accords : CCAS ${p.personnes.some((x) => x.accord_ccas) ? '✓' : '✗'} · rappel après départ ${p.personnes.some((x) => x.accord_suivi) ? '✓' : '✗'}</p>
          <div class="actions"><button class="btn principal grand">Valider le départ</button></div>
          <details><summary>Refus de rester / départ sans formalité</summary><p class="petit">Le départ est enregistré avec la mention correspondante, sans blocage.</p>
            <button class="btn danger" name="sans_formalite" value="1">Enregistrer un départ sans formalité</button></details>
        </section></form>`));
  });
  r.post('/:id/depart', dispositif, nominatif, ouvert, (req, res) => {
    const ids = String(req.body.ids || '').split(',').map(Number).filter(Boolean);
    const p = imp.preparerDepart(db, ids);
    if (p.personnes.some((x) => x.demande_id !== req.d.id)) throw refuser();
    const verifications = [].concat(req.body.verifications || []);
    imp.enregistrerDepart(db, req.u, ids, {
      solution: req.body.solution, destination: req.body.destination, transport: req.body.transport, heure: req.body.heure,
      verifications, sansFormalite: req.body.sans_formalite === '1', restitutions: verifications.includes('materiel') ? p.prets : [],
    });
    req.flash(`Départ enregistré pour ${ids.length} personne(s). Couchages libérés.`, 'succes');
    res.redirect(`/pc/${req.d.id}/depart`);
  });

  app.use('/pc', r);
};
