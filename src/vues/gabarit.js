// Gabarit commun des pages et petits composants d'interface.
'use strict';
const { html, brut, heure, dateHeure } = require('../outils');
const { aRole, ROLES_MAIRIE, STATUTS_IMPLIQUE } = require('../services/socle');
const { STATUTS_DEMANDE } = require('../services/demandes');

function navigation(u) {
  if (!u) return [];
  const liens = [];
  if (aRole(u, ...ROLES_MAIRIE)) {
    liens.push(['/mairie', 'Espace mairie'], ['/mairie/sites', 'Sites d’accueil'], ['/mairie/historique', 'Historique']);
    if (aRole(u, 'gestionnaire_mairie')) liens.push(['/mairie/habilitations', 'Habilitations']);
    return liens;
  }
  if (aRole(u, 'autorite')) return [['/autorite', 'Dispositifs en cours']];
  if (aRole(u, 'cadre_astreinte', 'chef_dispositif', 'admin', 'resp_accueil', 'benevole_accueil', 'controle_acces', 'logistique')) liens.push(['/pc', 'Dispositifs']);
  if (aRole(u, 'logistique', 'admin', 'cadre_astreinte', 'chef_dispositif')) liens.push(['/lot', 'Lot hébergement']);
  liens.push(['/benevole', 'Mon espace bénévole']);
  if (aRole(u, 'admin')) liens.push(['/admin', 'Administration']);
  return liens;
}

function page({ titre, u, corps, demande = null, sousNav = null, live = null, actif = '', large = false, alerte = null }) {
  const nav = navigation(u);
  const mairie = u && aRole(u, ...ROLES_MAIRIE);
  return html`<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${titre} — ASSDCA hébergement d’urgence</title>
<link rel="stylesheet" href="/static/app.css"><link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#1C1C68"><link rel="icon" href="/static/icone-192.png">
</head><body${live ? brut(` data-live="${Number(live)}"`) : ''}>
${demande && demande.exercice ? html`<div class="bandeau-exercice">EXERCICE — aucun moyen réel n’est engagé</div>` : ''}
<header class="entete"><a class="marque" href="/"><img src="/static/logo.png" alt=""><span><strong>ASSDCA</strong><small>Hébergement d’urgence</small></span></a>
${u ? html`<nav class="nav">${nav.map(([h, l]) => html`<a href="${h}"${actif === h ? brut(' class="actif"') : ''}>${l}</a>`)}</nav>
<div class="qui"><span>${u.nom}</span><form method="post" action="/deconnexion"><button class="lien">Déconnexion</button></form></div>` : ''}
</header>
${mairie ? html`<div class="rappel-secours" role="note"><strong>En cas d’urgence vitale, appelez le 18, le 15 ou le 112.</strong> Cet outil ne remplace pas l’alerte des secours.</div>` : ''}
${sousNav || ''}
<main class="${large ? 'large' : ''}">
${alerte ? html`<div class="message ${alerte.type || 'info'}">${alerte.texte}</div>` : ''}
${corps}
</main>
<div id="maj" class="maj" hidden>Nouvelles informations disponibles — <a href="">actualiser</a></div>
<script src="/static/app.js" defer></script>
</body></html>`;
}

// Sous-navigation d'un dispositif côté ASSDCA.
function navDispositif(d, u, actif) {
  const base = `/pc/${d.id}`;
  const onglets = [
    ['', 'Synthèse'], ['/mobilisation', 'Mobilisation'], ['/lot', 'Lot'], ['/centre', 'Centre'],
    ['/impliques', 'Impliqués'], ['/enregistrer', 'Enregistrer'], ['/acces', 'Contrôle des accès'], ['/pointage', 'Pointage'],
    ['/demandes', 'Demandes'], ['/proches', 'Proches'], ['/fiches', 'Fiches réflexes'], ['/main-courante', 'Main courante'],
    ['/messagerie', 'Messagerie'], ['/cloture', 'Clôture'],
  ];
  const visibles = aRole(u, 'controle_acces') && !aRole(u, 'chef_dispositif', 'resp_accueil', 'admin', 'cadre_astreinte')
    ? onglets.filter(([o]) => ['/acces', '/pointage'].includes(o)) : onglets;
  return html`<div class="dispositif-tete"><div><span class="ref">${d.reference}</span> ${badgeDemande(d.statut)}
  <span class="muted">${d.nature} — ${d.nb_personnes} pers. estimées</span></div></div>
  <nav class="sous-nav">${visibles.map(([o, l]) => html`<a href="${base}${o}"${actif === o ? brut(' class="actif"') : ''}>${l}</a>`)}</nav>`;
}

const COULEURS_DEMANDE = { transmise: 'rouge', prise_en_compte: 'orange', acceptee: 'orange', engagee: 'bleu', operationnelle: 'vert', levee: 'gris', cloturee: 'gris', reorientee: 'gris' };
const badgeDemande = (s) => html`<span class="badge ${COULEURS_DEMANDE[s] || ''}">${STATUTS_DEMANDE[s] || s}</span>`;
const COULEURS_IMPLIQUE = { attendu: 'gris', enregistre: 'bleu', present: 'vert', sorti_temporairement: 'orange', oriente: 'violet', parti: 'gris', non_retrouve: 'rouge' };
const badgeImplique = (s) => html`<span class="badge ${COULEURS_IMPLIQUE[s]}">${STATUTS_IMPLIQUE[s] ? STATUTS_IMPLIQUE[s].libelle : s}</span>`;

const chiffre = (valeur, libelle, classe = '') => html`<div class="chiffre ${classe}"><b>${valeur}</b><span>${libelle}</span></div>`;

function mainCouranteListe(entrees) {
  if (!entrees.length) return html`<p class="muted">Aucune entrée.</p>`;
  return html`<ol class="mc">${entrees.map((e) => html`<li class="${e.categorie === 'alerte' || e.categorie === 'escalade' ? 'alerte' : ''}">
    <time>${dateHeure(e.horodatage)}</time><span class="src ${e.source}">${e.source === 'manuel' ? 'saisie' : e.source}</span>
    ${e.auteur ? html`<em>${e.auteur}</em>` : ''}<p>${e.texte}</p></li>`)}</ol>`;
}

function chronologieDemande(jalons) {
  return html`<ol class="jalons">${jalons.map(([l, t]) => html`<li class="${t ? 'fait' : ''}"><span>${l}</span><time>${t ? heure(t) : '—'}</time></li>`)}</ol>`;
}

module.exports = { page, navDispositif, badgeDemande, badgeImplique, chiffre, mainCouranteListe, chronologieDemande };
