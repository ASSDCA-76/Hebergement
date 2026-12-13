// Lot hébergement (maquette 6) : inventaire, alertes, contrôle au départ, consommation, retour, réassort.
'use strict';
const express = require('express');
const { html, brut, date, dateHeure, heure } = require('../outils');
const { aRole, auditer } = require('../services/socle');
const dem = require('../services/demandes');
const lotSvc = require('../services/lot');
const { exiger, membreAssdca, dispositif } = require('./acces');
const { navDispositif, chiffre } = require('../vues/gabarit');

const LOGISTIQUE = ['logistique', 'admin', 'cadre_astreinte', 'chef_dispositif'];

module.exports = (app) => {
  const db = app.locals.db;

  // ---------- Inventaire ----------
  const r = express.Router();
  r.use(membreAssdca, exiger(...LOGISTIQUE));
  r.get('/', (req, res) => {
    const lots = db.all('SELECT * FROM lots');
    const lot = lots.find((l) => l.id === Number(req.query.lot)) || lots[0];
    const articles = db.all('SELECT * FROM articles WHERE lot_id = ? ORDER BY contenant, designation', lot.id);
    const a = lotSvc.alertes(db, lot.id);
    const reassort = lotSvc.bonReassort(db, lot.id);
    const modif = aRole(req.u, 'logistique', 'admin');
    res.rendre({ titre: 'Lot hébergement', u: req.u, actif: '/lot', large: true, corps: html`
      <h1>${lot.nom} <span class="badge ${lot.statut === 'disponible' ? 'vert' : lot.statut === 'engage' ? 'orange' : 'rouge'}">${lot.statut}</span></h1>
      <div class="chiffres">${chiffre(articles.length, 'références')}${chiffre(a.perimes.length, 'périmés', a.perimes.length ? 'alerte' : '')}${chiffre(a.bientot.length, `péremption ≤ ${db.param('alerte_peremption_jours')} j`, a.bientot.length ? 'attention' : '')}${chiffre(a.hs.length, 'hors service', a.hs.length ? 'alerte' : '')}${chiffre(a.controles.length, 'contrôles à faire', a.controles.length ? 'attention' : '')}</div>
      ${lot.statut === 'reconditionnement' && modif ? html`<form method="post" action="/lot/${lot.id}/reassort" class="carte ligne"><p>Lot en reconditionnement : après nettoyage et réapprovisionnement selon le bon de réassort,</p><button class="btn principal">Déclarer le lot de nouveau disponible</button></form>` : ''}
      ${modif && lot.statut !== 'engage' ? html`<form method="post" action="/lot/${lot.id}/statut" class="ligne petit"><label>Statut du lot<select name="statut">${['disponible', 'indisponible', 'reconditionnement'].map((s) => html`<option${s === lot.statut ? brut(' selected') : ''}>${s}</option>`)}</select></label><button class="btn discret">Modifier</button></form>` : ''}
      <section class="carte"><h2>Composition</h2><table class="liste"><thead><tr><th>Article</th><th>Catégorie</th><th>Contenant</th><th>Code</th><th>Dotation</th><th>Disponible</th><th>État</th><th>Péremption</th><th>Prochain contrôle</th>${modif ? html`<th></th>` : ''}</tr></thead><tbody>
      ${articles.map((x) => { const e = lotSvc.etatArticle(x); const bientot = a.bientot.some((b) => b.id === x.id); return html`<tr class="${e.exclu ? 'urgent' : ''}">
        <td>${x.designation}</td><td>${lotSvc.CATEGORIES[x.categorie]}</td><td>${x.contenant}</td><td><code>${x.code_malle}</code></td><td>${x.dotation}</td>
        <td class="${x.quantite < x.dotation ? 'alerte-texte' : ''}">${x.quantite}</td><td><span class="badge ${e.code === 'ok' ? (bientot ? 'orange' : 'vert') : 'rouge'}">${bientot && e.code === 'ok' ? 'Bientôt périmé' : e.libelle}</span></td>
        <td>${date(x.peremption)}</td><td>${date(x.prochain_controle)}</td>
        ${modif ? html`<td><details><summary>Modifier</summary><form method="post" action="/lot/article/${x.id}" class="pile petit">
          <label>Quantité<input type="number" name="quantite" value="${x.quantite}" min="0"></label><label>Dotation<input type="number" name="dotation" value="${x.dotation}" min="0"></label>
          <label>État<select name="etat"><option value="ok"${x.etat === 'ok' ? brut(' selected') : ''}>Bon état</option><option value="hs"${x.etat === 'hs' ? brut(' selected') : ''}>Hors service</option></select></label>
          <label>Péremption<input type="date" name="peremption" value="${x.peremption || ''}"></label><label>Prochain contrôle<input type="date" name="prochain_controle" value="${x.prochain_controle || ''}"></label>
          <button class="btn">Enregistrer</button></form></details></td>` : ''}</tr>`; })}
      </tbody></table></section>
      ${modif ? html`<section class="carte"><h2>Ajouter un article</h2><form method="post" action="/lot/${lot.id}/article" class="grille-form">
        <label>Désignation<input name="designation" required></label><label>Catégorie<select name="categorie">${Object.entries(lotSvc.CATEGORIES).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
        <label>Dotation<input type="number" name="dotation" min="0" required></label><label>Contenant<input name="contenant"></label><label>Code de malle<input name="code_malle"></label>
        <label>Péremption<input type="date" name="peremption"></label><button class="btn">Ajouter</button></form></section>` : ''}
      <section class="carte"><h2>Bon de réassort (${reassort.length})</h2>${tableReassort(reassort)}</section>` });
  });
  r.post('/article/:aid', exiger('logistique', 'admin'), (req, res) => {
    const b = req.body;
    db.run('UPDATE articles SET quantite = ?, dotation = ?, etat = ?, peremption = ?, prochain_controle = ? WHERE id = ?',
      Number(b.quantite), Number(b.dotation), b.etat === 'hs' ? 'hs' : 'ok', b.peremption || null, b.prochain_controle || null, Number(req.params.aid));
    auditer(db, { utilisateurId: req.u.id, action: 'article_maj', cible: `article ${req.params.aid}` });
    res.redirect('/lot');
  });
  r.post('/:lid/article', exiger('logistique', 'admin'), (req, res) => {
    const b = req.body;
    db.run('INSERT INTO articles (lot_id, designation, categorie, dotation, quantite, contenant, code_malle, peremption) VALUES (?,?,?,?,?,?,?,?)',
      Number(req.params.lid), b.designation, b.categorie, Number(b.dotation), Number(b.dotation), b.contenant || null, b.code_malle || null, b.peremption || null);
    res.redirect('/lot');
  });
  r.post('/:lid/reassort', exiger('logistique', 'admin'), (req, res) => { lotSvc.reassortEffectue(db, req.u, req.params.lid); req.flash('Lot remis à disposition. Les mairies le voient disponible.', 'succes'); res.redirect('/lot'); });
  r.post('/:lid/statut', exiger('logistique', 'admin'), (req, res) => {
    const s = ['disponible', 'indisponible', 'reconditionnement'].includes(req.body.statut) ? req.body.statut : 'indisponible';
    db.run("UPDATE lots SET statut = ? WHERE id = ? AND statut != 'engage'", s, Number(req.params.lid));
    auditer(db, { utilisateurId: req.u.id, action: 'lot_statut', cible: `lot ${req.params.lid}`, details: { statut: s } });
    res.redirect('/lot');
  });
  app.use('/lot', r);

  // ---------- Lot d'un dispositif : contrôle au départ, consommation, retour ----------
  const p = express.Router();
  p.use(membreAssdca);
  p.get('/:id/lot', dispositif, (req, res) => {
    const d = req.d;
    const lotId = d.lot_id || db.get('SELECT id FROM lots ORDER BY id LIMIT 1').id;
    const depart = db.get("SELECT * FROM controles WHERE demande_id = ? AND type = 'depart' ORDER BY id DESC LIMIT 1", d.id);
    const retour = db.get("SELECT * FROM controles WHERE demande_id = ? AND type = 'retour' ORDER BY id DESC LIMIT 1", d.id);
    const logi = aRole(req.u, ...LOGISTIQUE);
    const conso = lotSvc.bilanConsommation(db, d.id);
    const denrees = db.all("SELECT * FROM articles WHERE lot_id = ? AND categorie IN ('restauration','hygiene','couchage') ORDER BY designation", lotId);
    const etape = !depart || !depart.valide_le ? 'depart' : retour && retour.valide_le ? 'fini' : ['levee', 'cloturee'].includes(d.statut) ? 'retour' : 'consommation';
    let corps;
    if (etape === 'depart') {
      corps = depart ? vueControle(d, depart, lotSvc.lignes(db, depart.id), logi)
        : html`<section class="carte"><h2>Contrôle au départ</h2>${['acceptee', 'engagee'].includes(d.statut) && logi ? html`<form method="post" action="/pc/${d.id}/lot/controle"><input type="hidden" name="type" value="depart"><button class="btn principal grand">Ouvrir le contrôle au départ</button></form>` : html`<p class="muted">Disponible une fois la demande acceptée.</p>`}</section>`;
    } else if (etape === 'retour' && logi) {
      corps = retour ? vueControle(d, retour, lotSvc.lignes(db, retour.id), logi)
        : html`<section class="carte"><h2>Retour du lot</h2><form method="post" action="/pc/${d.id}/lot/controle"><input type="hidden" name="type" value="retour"><button class="btn principal grand">Ouvrir l’inventaire de retour</button></form></section>`;
    } else if (etape === 'fini') {
      const docs = lotSvc.documentsRetour(db, retour.id);
      corps = html`<div class="message succes">Inventaire de retour validé le ${dateHeure(retour.valide_le)}.</div>
        <section class="carte"><h2>Inventaire contradictoire</h2><table><thead><tr><th>Article</th><th>Attendu</th><th>Constaté</th><th>Écart</th></tr></thead><tbody>
        ${docs.inventaire.filter((l) => !l.exclu).map((l) => html`<tr class="${l.ecart < 0 ? 'urgent' : ''}"><td>${l.designation}</td><td>${l.quantite_attendue}</td><td>${l.quantite_constatee}</td><td>${l.ecart}</td></tr>`)}</tbody></table></section>
        <div class="grille-2"><section class="carte"><h2>Liste de nettoyage</h2><ul>${docs.nettoyage.map((l) => html`<li>☐ ${l.designation} (${l.quantite_constatee})</li>`)}</ul></section>
        <section class="carte"><h2>Bon de réassort</h2>${tableReassort(docs.reassort)}</section></div>`;
    } else corps = html`<div class="message succes">Lot parti le ${dateHeure(d.depart_le)} après contrôle.</div>`;
    res.rendre({ titre: 'Lot du dispositif', u: req.u, demande: d, live: d.id, large: true, actif: '/pc', sousNav: navDispositif(d, req.u, '/lot'), corps: html`${corps}
      ${depart && depart.valide_le ? html`<div class="grille-2"><section class="carte"><h2>Consommation</h2>
        <table><tbody>${conso.map((c) => html`<tr><td>${c.designation}</td><td>${c.quantite}</td></tr>`)}</tbody></table>${!conso.length ? html`<p class="muted">Rien pour l’instant.</p>` : ''}</section>
        <section class="carte"><h2>Saisir une consommation</h2><form method="post" action="/pc/${d.id}/lot/consommation" class="pile">
          <select name="article_id" aria-label="Article">${denrees.map((a) => html`<option value="${a.id}">${a.designation}</option>`)}</select>
          <input type="number" name="quantite" value="1" min="1" aria-label="Quantité"><input name="motif" placeholder="Motif (petit-déjeuner, distribution…)" aria-label="Motif"><button class="btn">Enregistrer</button></form>
          <p class="petit muted">Les kits remis et prêts saisis sur les fiches sont comptés automatiquement.</p></section></div>` : ''}` });
  });
  p.post('/:id/lot/controle', dispositif, exiger(...LOGISTIQUE), (req, res) => {
    const lotId = req.d.lot_id || db.get('SELECT id FROM lots ORDER BY id LIMIT 1').id;
    lotSvc.ouvrirControle(db, req.u, { demandeId: req.d.id, lotId, type: req.body.type === 'retour' ? 'retour' : 'depart' });
    res.redirect(`/pc/${req.d.id}/lot`);
  });
  p.post('/:id/lot/controle/:cid/malle', dispositif, exiger(...LOGISTIQUE), (req, res) => {
    const n = lotSvc.scannerMalle(db, Number(req.params.cid), req.body.code);
    req.flash(`${n} ligne(s) contrôlée(s) pour le code ${req.body.code}.`, 'succes');
    res.redirect(`/pc/${req.d.id}/lot`);
  });
  p.post('/:id/lot/controle/:cid/lignes', dispositif, exiger(...LOGISTIQUE), (req, res) => {
    for (const [k, v] of Object.entries(req.body)) {
      const m = /^q_(\d+)$/.exec(k);
      if (m && v !== '') lotSvc.verifierLigne(db, Number(req.params.cid), Number(m[1]), v);
    }
    res.redirect(`/pc/${req.d.id}/lot`);
  });
  p.post('/:id/lot/controle/:cid/valider', dispositif, exiger(...LOGISTIQUE), (req, res) => {
    const c = db.get('SELECT * FROM controles WHERE id = ? AND demande_id = ?', Number(req.params.cid), req.d.id);
    if (!c) throw new dem.ErreurMetier('Contrôle introuvable.');
    if (c.type === 'depart') { lotSvc.validerDepart(db, req.u, c.id); req.flash('Départ du lot validé.', 'succes'); } else { lotSvc.validerRetour(db, req.u, c.id); req.flash('Inventaire de retour validé : bon de réassort généré.', 'succes'); }
    res.redirect(`/pc/${req.d.id}/lot`);
  });
  p.post('/:id/lot/consommation', dispositif, (req, res) => {
    lotSvc.consommer(db, req.u, req.d.id, req.body.article_id, req.body.quantite, req.body.motif);
    res.redirect(`/pc/${req.d.id}/lot`);
  });
  app.use('/pc', p);
};

function vueControle(d, c, lignes, logi) {
  const restant = lignes.filter((l) => !l.exclu && !l.verifie).length;
  const exclus = lignes.filter((l) => l.exclu && l.motif_exclusion !== 'Resté au local');
  const parContenant = {};
  for (const l of lignes.filter((x) => !(x.exclu && x.motif_exclusion === 'Resté au local'))) (parContenant[l.contenant || '—'] = parContenant[l.contenant || '—'] || []).push(l);
  return html`<section class="carte"><h2>${c.type === 'depart' ? 'Contrôle au départ' : 'Inventaire de retour'} — ouvert à ${heure(c.ouvert_le)}</h2>
    <div class="chiffres">${chiffre(lignes.filter((l) => l.verifie && !l.exclu).length, 'lignes contrôlées')}${chiffre(restant, 'restent', restant ? 'attention' : 'ok')}${c.type === 'depart' ? chiffre(exclus.length, 'exclus (périmés / HS)', exclus.length ? 'alerte' : '') : ''}</div>
    ${logi ? html`<form method="post" action="/pc/${d.id}/lot/controle/${c.id}/malle" class="ligne"><input name="code" required placeholder="Code de la malle (M1, INF…)" data-scan aria-label="Code malle"><button type="button" class="btn discret" data-scanner>📷 Lire</button><button class="btn principal">Malle conforme</button></form>` : ''}
    </section>
    <form method="post" action="/pc/${d.id}/lot/controle/${c.id}/lignes" class="carte">
    ${Object.entries(parContenant).map(([cont, ls]) => html`<h3>${cont}</h3><table><thead><tr><th>Article</th><th>Attendu</th><th>Constaté</th><th>État</th></tr></thead><tbody>
      ${ls.map((l) => html`<tr class="${l.exclu ? 'barre' : l.verifie ? (l.quantite_constatee < l.quantite_attendue ? 'urgent' : 'ok') : ''}"><td>${l.designation}</td><td>${l.quantite_attendue}</td>
        <td>${l.exclu ? '—' : html`<input type="number" name="q_${l.id}" min="0" value="${l.verifie ? l.quantite_constatee : ''}" placeholder="${l.quantite_attendue}" ${logi ? '' : 'disabled'} aria-label="Quantité constatée">`}</td>
        <td>${l.exclu ? html`<span class="badge rouge">Exclu : ${l.motif_exclusion}</span>` : l.verifie ? '✓' : ''}</td></tr>`)}</tbody></table>`)}
    ${logi ? html`<div class="actions"><button class="btn">Enregistrer les quantités</button></div>` : ''}</form>
    ${logi ? html`<form method="post" action="/pc/${d.id}/lot/controle/${c.id}/valider" class="carte"><button class="btn principal grand" ${restant ? 'disabled' : ''}>${c.type === 'depart' ? 'Valider le départ du lot' : 'Valider l’inventaire de retour'}</button>
      ${restant ? html`<p class="petit">La validation n’est possible qu’une fois toutes les lignes contrôlées.</p>` : ''}</form>` : ''}`;
}

function tableReassort(liste) {
  if (!liste.length) return html`<p class="muted">Rien à réapprovisionner.</p>`;
  return html`<table><thead><tr><th>Article</th><th>Manque</th><th>Motif</th></tr></thead><tbody>${liste.map((a) => html`<tr><td>${a.designation}</td><td>${Math.max(0, a.manque)}</td>
    <td class="petit">${[a.quantite < a.dotation ? 'sous dotation' : '', a.etat === 'hs' ? 'hors service' : '', a.peremption && a.peremption < new Date().toISOString().slice(0, 10) ? 'périmé' : ''].filter(Boolean).join(', ')}</td></tr>`)}</tbody></table>`;
}
