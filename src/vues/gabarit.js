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
  if (aRole(u, 'cadre_astreinte', 'chef_dispositif', 'admin', 'resp_accueil', 'benevole_accueil', 'controle_acces', 'logistique', 'poste_secours')) liens.push(['/pc', 'Dispositifs']);
  if (aRole(u, 'logistique', 'admin', 'cadre_astreinte', 'chef_dispositif')) liens.push(['/lot', 'Lot hébergement']);
  if (aRole(u, 'admin', 'cadre_astreinte', 'chef_dispositif')) liens.push(['/postes', 'Postes du CARE']);
  liens.push(['/benevole', 'Mon espace bénévole']);
  if (aRole(u, 'admin')) liens.push(['/admin', 'Administration']);
  return liens;
}

function page({ titre, u, corps, demande = null, sousNav = null, live = null, actif = '', large = false, alerte = null, poste = null }) {
  const nav = navigation(u);
  const mairie = u && aRole(u, ...ROLES_MAIRIE);
  return html`<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${titre} — ASSDCA hébergement d’urgence</title>
<link rel="stylesheet" href="/static/app.css?v=${VERSION}"><link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#1C1C68"><link rel="icon" href="/static/icone-192.png">
</head><body${live ? brut(` data-live="${Number(live)}"`) : ''}>
${demande && demande.exercice ? html`<div class="bandeau-exercice">EXERCICE — aucun moyen réel n’est engagé</div>` : ''}
<header class="entete"><a class="marque" href="/"><img src="/static/logo.png" alt=""><span><strong>ASSDCA</strong><small>Hébergement d’urgence</small></span></a>
${u ? html`<nav class="nav">${nav.map(([h, l]) => html`<a href="${h}"${actif === h ? brut(' class="actif"') : ''}>${l}</a>`)}</nav>
<div class="qui">${poste ? html`<span class="badge poste">${poste.nom}</span>` : ''}<span>${u.nom}</span><form method="post" action="/deconnexion"><button class="lien">Déconnexion</button></form></div>` : ''}
</header>
${mairie ? html`<div class="rappel-secours" role="note"><strong>En cas d’urgence vitale, appelez le 18, le 15 ou le 112.</strong> Cet outil ne remplace pas l’alerte des secours.</div>` : ''}
${sousNav ? html`<div class="disposition">${sousNav}${contenuPrincipal(large, alerte, corps)}</div>` : contenuPrincipal(large, alerte, corps)}
<div id="maj" class="maj" hidden>Nouvelles informations disponibles — <a href="">actualiser</a></div>
<script src="/static/app.js?v=${VERSION}" defer></script>
</body></html>`;
}

function contenuPrincipal(large, alerte, corps) {
  return html`<main class="${large ? 'large' : ''}">
${alerte ? html`<div class="message ${alerte.type || 'info'}">${alerte.texte}</div>` : ''}
${corps}
</main>`;
}

// Change à chaque démarrage : le navigateur recharge toujours la mise en forme à jour.
const VERSION = Date.now().toString(36);

// Base de données, pour les compteurs du menu (renseignée au démarrage de l'application).
let base = null;
const definirBase = (db) => { base = db; };

function compteursMenu(d) {
  if (!base) return {};
  const n = (sql, ...p) => base.get(sql, ...p).n;
  return {
    presents: n("SELECT COUNT(*) n FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND statut IN ('enregistre','present')", d.id),
    sortis: n("SELECT COUNT(*) n FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND statut = 'sorti_temporairement'", d.id),
    alertes: n("SELECT COUNT(*) n FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND (statut = 'non_retrouve' OR mineur_non_accompagne = 1 OR (statut = 'sorti_temporairement' AND alerte_retour_le IS NOT NULL))", d.id),
    aFaire: n("SELECT COUNT(*) n FROM requetes WHERE demande_id = ? AND statut != 'fait'", d.id),
    urgentes: n("SELECT COUNT(*) n FROM requetes WHERE demande_id = ? AND statut != 'fait' AND urgent = 1", d.id),
    attente: n("SELECT COUNT(*) n FROM mobilisations WHERE demande_id = ? AND reponse = 'en_attente'", d.id),
    pointage: n('SELECT COUNT(*) n FROM pointages WHERE demande_id = ? AND clos_le IS NULL', d.id),
    ps: n("SELECT COUNT(*) n FROM impliques WHERE demande_id = ? AND fusionne_dans IS NULL AND au_poste_secours IS NOT NULL AND statut NOT IN ('parti','oriente')", d.id),
    fiches: base.all('SELECT code, titre FROM fiches_reflexes ORDER BY id'),
  };
}

// Menu de gestion du CARE, à gauche : rubriques et sous-menus, selon le profil.
function navDispositif(d, u, actif) {
  const b = `/pc/${d.id}`;
  const c = compteursMenu(d);
  const pastille = (v, alerte) => (v ? html` <span class="pastille ${alerte ? 'alerte' : ''}">${v}</span>` : '');
  const accesSeul = aRole(u, 'controle_acces') && !aRole(u, 'chef_dispositif', 'resp_accueil', 'benevole_accueil', 'admin', 'cadre_astreinte') && d.chef_dispositif_id !== u.id;
  const psSeul = aRole(u, 'poste_secours') && !aRole(u, 'chef_dispositif', 'resp_accueil', 'benevole_accueil', 'admin', 'cadre_astreinte') && d.chef_dispositif_id !== u.id;
  const nominatif = aRole(u, 'chef_dispositif', 'resp_accueil', 'benevole_accueil', 'admin', 'cadre_astreinte') || d.chef_dispositif_id === u.id;
  const rubriques = [
    { titre: 'Pilotage', onglets: ['', '/centre'], liens: [[b, 'Synthèse'], [`${b}/centre`, 'Tableau de bord du CARE'], [`${b}/centre#plan`, 'Plan d’occupation'], [`${b}/points`, 'Points de situation'], ['/postes', 'Postes connectés']] },
    { titre: 'Équipe et moyens', onglets: ['/mobilisation', '/lot'], liens: [[`${b}/mobilisation`, 'Mobilisation', pastille(c.attente)], [`${b}/lot`, 'Lot : départ, consommation, retour'], ['/lot', 'Inventaire du lot']] },
    nominatif && { titre: 'Impliqués', onglets: ['/impliques', '/enregistrer'], liens: [[`${b}/impliques`, 'Liste des impliqués', pastille(c.presents)], [`${b}/enregistrer`, 'Enregistrer une arrivée'], [`/hors-ligne/${d.id}`, 'Enregistrement hors connexion'], [`${b}/depart`, 'Départs et solutions de sortie']] },
    { titre: 'Poste de secours', onglets: ['/poste-secours'], liens: [[`${b}/poste-secours`, 'Personnes au poste de secours', pastille(c.ps)]] },
    { titre: 'Sécurité', onglets: ['/acces', '/pointage'], liens: [[`${b}/acces`, 'Contrôle des accès', pastille(c.sortis)], [`${b}/pointage`, c.pointage ? 'Pointage général (en cours)' : 'Pointage général', pastille(c.alertes, true)], [`${b}/evacuation`, 'Liste d’évacuation']] },
    nominatif && { titre: 'Accompagnement', onglets: ['/demandes', '/proches'], liens: [[`${b}/demandes`, 'Demandes des impliqués', pastille(c.aFaire, c.urgentes)], [`${b}/proches`, 'Renseignements aux proches']] },
    { titre: 'Communication', onglets: ['/messagerie', '/main-courante'], liens: [[`${b}/messagerie`, 'Messagerie avec la mairie'], [`${b}/main-courante`, 'Main courante']] },
    { titre: 'Fiches réflexes', onglets: ['/fiches'], liens: (c.fiches || []).map((f) => [`${b}/fiches#${f.code}`, f.titre]) },
    { titre: 'Fin de dispositif', onglets: ['/cloture'], liens: [[`${b}/cloture`, 'Levée et clôture'], [`${b}/bilan`, 'Bilan']] },
  ].filter(Boolean).filter((g) => (!accesSeul || g.titre === 'Sécurité') && (!psSeul || g.titre === 'Poste de secours'));
  return html`<aside class="menu-care"><details class="menu-repli" open><summary>☰ Menu du CARE</summary>
    <div class="care-tete"><span class="care-titre">CARE</span><span class="ref">${d.reference}</span>${badgeDemande(d.statut)}
      <p>${d.nature} — ${d.nb_personnes} pers. estimées</p>${c.alertes ? html`<a class="care-alerte" href="${b}/centre">⚠ ${c.alertes} alerte(s) en cours</a>` : ''}</div>
    ${rubriques.map((g) => html`<details class="rubrique"${g.onglets.includes(actif) || !actif && g.titre === 'Pilotage' ? brut(' open') : ''}><summary>${g.titre}</summary>
      <ul>${g.liens.map(([h, l, p]) => html`<li><a href="${h}">${l}${p || ''}</a></li>`)}</ul></details>`)}
  </details></aside>`;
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

module.exports = { page, navDispositif, definirBase, badgeDemande, badgeImplique, chiffre, mainCouranteListe, chronologieDemande };
