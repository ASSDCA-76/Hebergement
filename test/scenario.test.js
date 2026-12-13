// Scénario de référence (section 13) et tests de robustesse, au niveau des règles métier.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir } = require('../src/db');
const init = require('../src/donnees-initiales');
const dem = require('../src/services/demandes');
const lot = require('../src/services/lot');
const imp = require('../src/services/impliques');
const centre = require('../src/services/centre');
const { avancerHorloge, iso, ajouterMinutes, maintenant } = require('../src/outils');

function contexte() {
  const db = ouvrir(':memory:');
  init.initialiser(db);
  init.demonstration(db);
  const u = (email) => db.get('SELECT * FROM utilisateurs WHERE email = ?', email);
  return { db, u };
}
const declencher = (db, user, extra = {}) => {
  const code = dem.envoyerCodeConfirmation(db, user);
  return dem.creerDemande(db, user, {
    nature: 'Incendie d’immeuble', nb_personnes: 38, attestation: '1', duree_previsible: 'Nuit', site_id: 1,
    contact_sur_place: 'Jo Élu 06 00 00 00 32', etat_pcs: 'Déclenché', ...extra,
  }, { code });
};

test('déclenchement : contrôles d’habilitation, de convention et de code', () => {
  const { db, u } = contexte();
  assert.throws(() => declencher(db, u('agent@demo.mairie')), /habilitation/);
  assert.throws(() => declencher(db, u('maire@val.demo')), /convention/);
  assert.throws(() => declencher(db, u('astreinte@demo.assdca')), /habilité/);
  const elu = u('elu@demo.mairie');
  dem.envoyerCodeConfirmation(db, elu);
  assert.throws(() => dem.creerDemande(db, elu, { nature: 'x', nb_personnes: 3, attestation: '1' }, { code: '000000x' }), /code/);
  assert.throws(() => dem.creerDemande(db, elu, { nature: 'x', nb_personnes: 3 }, { code: '1' }), /attester/);
  const refus = db.all("SELECT * FROM audit WHERE action LIKE 'declenchement_%'");
  assert.ok(refus.length >= 3, 'les tentatives refusées sont journalisées');
});

test('double déclenchement détecté', () => {
  const { db, u } = contexte();
  declencher(db, u('elu@demo.mairie'));
  assert.throws(() => declencher(db, u('maire@demo.mairie')), /déjà en cours/);
  // Un exercice reste possible en parallèle.
  const ex = declencher(db, u('maire@demo.mairie'), { exercice: '1' });
  assert.match(ex.reference, /^EX-/);
});

test('cadre d’astreinte injoignable : escalade au suppléant puis à la direction', () => {
  const { db, u } = contexte();
  const d = declencher(db, u('elu@demo.mairie'));
  const sms = () => db.all("SELECT * FROM notifications WHERE canal = 'vocal'").map((n) => n.destinataire_id);
  assert.deepEqual(sms(), [u('astreinte@demo.assdca').id]);
  avancerHorloge(4 * 60000);
  dem.escalader(db, dem.charger(db, d.id));
  assert.ok(sms().includes(u('suppleant@demo.assdca').id));
  avancerHorloge(4 * 60000);
  dem.escalader(db, dem.charger(db, d.id));
  assert.ok(sms().includes(u('admin@demo.assdca').id));
  assert.equal(dem.charger(db, d.id).niveau_escalade, 3);
});

test('scénario de référence : incendie, 38 personnes, de nuit — jusqu’au bilan', () => {
  const { db, u } = contexte();
  const elu = u('elu@demo.mairie'), cadre = u('astreinte@demo.assdca'), logi = u('logistique@demo.assdca'), acc = u('accueil@demo.assdca');
  const d = declencher(db, elu);
  assert.equal(dem.disponibilite(db).lot, 'disponible');

  // Prise en compte : l'acceptation exige le rappel de la mairie (MOB-04).
  dem.accuserReception(db, cadre, d.id);
  assert.throws(() => dem.accepter(db, cadre, d.id, {}), /rappel/);
  dem.enregistrerRappel(db, cadre, d.id, 'Demandeur authentifié.');
  dem.accepter(db, cadre, d.id, { effectif: 6 });

  // Mobilisation ciblée et réponses en un geste.
  const n = dem.mobiliser(db, cadre, d.id, { qualifications: ['accueil', 'logistique', 'securite'] });
  assert.ok(n >= 5);
  for (const m of db.all('SELECT * FROM mobilisations WHERE demande_id = ?', d.id)) dem.repondreMobilisation(db, m.jeton, 'disponible', '23:30');
  assert.equal(dem.effectifs(db, d.id).disponibles, n);
  dem.designerChef(db, cadre, d.id, u('chef@demo.assdca').id);

  // Contrôle au départ : biscuits périmés et imprimante HS exclus (LOT-03).
  const c = lot.ouvrirControle(db, logi, { demandeId: d.id, lotId: 1, type: 'depart' });
  const ls = lot.lignes(db, c.id);
  assert.equal(ls.filter((l) => l.exclu).length, 2);
  assert.throws(() => lot.validerDepart(db, logi, c.id), /restent à contrôler/);
  for (const code of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'INF', 'P1']) lot.scannerMalle(db, c.id, code);
  lot.validerDepart(db, logi, c.id);
  assert.equal(dem.charger(db, d.id).statut, 'engagee');
  assert.equal(dem.disponibilite(db).lot, 'engage');

  // Installation et ouverture.
  const chef = u('chef@demo.assdca');
  imp.ouvrirCentre(db, chef, d.id, { familles: 24, adultes: 16, calme: 10 });
  imp.declarerOperationnel(db, chef, d.id);

  // Afflux : 38 personnes dont des familles, enregistrement rapide.
  const ids = [];
  for (let k = 1; k <= 38; k++) {
    const famille = k <= 24 ? Math.ceil(k / 3) : null; // 8 familles de 3 (1 adulte en tête), puis 14 adultes seuls
    const tete = famille && (k - 1) % 3 === 0;
    const data = { bracelet: String(1000 + k), nom: `Nom${famille || k}`, prenom: `P${k}`, rapide: 1,
      mineur: famille && !tete ? '1' : '0', foyer_bracelet: famille && !tete ? String(1000 + (famille - 1) * 3 + 1) : undefined };
    if (k === 25) data.besoins = ['pmr'];
    ids.push(imp.enregistrer(db, acc, d.id, data).implique.id);
  }
  let cpt = imp.compteurs(db, d.id);
  assert.equal(cpt.presents, 38);
  assert.equal(cpt.mineurs, 16);
  assert.equal(cpt.foyers, 22);
  assert.equal(db.get('SELECT COUNT(*) n FROM impliques WHERE mineur_non_accompagne = 1').n, 0);

  // Couchages par foyer ; la personne à mobilité réduite va en zone calme.
  for (const f of db.all('SELECT DISTINCT foyer_id FROM impliques WHERE demande_id = ?', d.id)) imp.attribuerCouchageFoyer(db, acc, f.foyer_id);
  const pmr = imp.chargerImplique(db, ids[24]);
  assert.equal(db.get('SELECT zone FROM couchages WHERE id = ?', pmr.couchage_id).zone, 'calme');
  assert.equal(imp.compteurs(db, d.id).parStatut.present, 38);

  // Kits remis : la consommation est suivie.
  for (const id of ids.slice(0, 10)) imp.remettreKit(db, acc, id);
  assert.equal(lot.bilanConsommation(db, d.id).find((x) => /Kit/.test(x.designation)).quantite, 10);

  // Mineur seul au contrôle des accès : sortie bloquée.
  const acces = u('acces@demo.assdca');
  const retour = iso(ajouterMinutes(maintenant(), 60));
  assert.throws(() => imp.pointerAcces(db, acces, d.id, '1002', 'sortie', { retourPrevu: retour }), /BLOQUÉE/);
  // Avec un adulte de son foyer : les deux sortent.
  imp.pointerAcces(db, acces, d.id, '1002', 'sortie', { retourPrevu: retour, accompagnant: '1001' });
  assert.equal(imp.parBracelet(db, d.id, '1001').statut, 'sorti_temporairement');
  imp.pointerAcces(db, acces, d.id, '1002', 'entree');
  imp.pointerAcces(db, acces, d.id, '1001', 'entree');

  // Sortie temporaire sans retour : alerte après l'heure prévue + marge.
  imp.pointerAcces(db, acces, d.id, '1030', 'sortie', { retourPrevu: retour });
  avancerHorloge(95 * 60000);
  imp.verifierRetours(db);
  assert.ok(imp.parBracelet(db, d.id, '1030').alerte_retour_le);

  // Pointage général avec écart : une personne absente sans sortie déclarée.
  const p = imp.lancerPointage(db, chef, d.id);
  for (let k = 1; k <= 38; k++) if (k !== 30 && k !== 31) imp.pointer(db, chef, p.id, String(1000 + k));
  const e = imp.clorePointage(db, chef, p.id);
  assert.deepEqual(e.absents.map((i) => i.bracelet), ['1031']);
  assert.equal(imp.parBracelet(db, d.id, '1031').statut, 'non_retrouve');
  assert.equal(imp.parBracelet(db, d.id, '1030').statut, 'sorti_temporairement');
  imp.pointerAcces(db, acces, d.id, '1031', 'entree');
  imp.pointerAcces(db, acces, d.id, '1030', 'entree');

  // Proches : sans accord, la présence n'est pas confirmée.
  assert.equal(imp.rechercherProche(db, acc, d.id, { personne: 'Nom26' }).resultat, 'message');
  imp.completer(db, acc, ids[25], { accord_proches: '1', accord_proches_soumis: 1 });
  assert.equal(imp.rechercherProche(db, acc, d.id, { personne: 'Nom26' }).resultat, 'confirme');
  assert.equal(imp.rechercherProche(db, acc, d.id, { personne: 'Inconnu' }).resultat, 'non_trouve');

  // Point de situation sans données nominatives.
  const psId = centre.genererPointSituation(db, chef, d.id);
  const ps = db.get('SELECT contenu FROM points_situation WHERE id = ?', psId).contenu;
  assert.ok(!/Nom1|P1"/.test(ps), 'aucun nom dans le point de situation');

  // Levée par la mairie, départs, clôture.
  dem.deciderLevee(db, elu, d.id);
  assert.throws(() => centre.cloturer(db, chef, d.id), /régularisez/);
  const tous = ['demandes', 'effets', 'materiel', 'mineurs'];
  const foyers = db.all("SELECT DISTINCT foyer_id FROM impliques WHERE demande_id = ? AND statut = 'present'", d.id);
  for (const [k, f] of foyers.entries()) {
    const membres = imp.membresFoyer(db, f.foyer_id).map((m) => m.id);
    if (k === 0) imp.enregistrerDepart(db, acc, membres, { sansFormalite: true });
    else imp.enregistrerDepart(db, acc, membres, { solution: k % 2 ? 'Hébergement famille' : 'Relogement mairie', verifications: tous });
  }
  assert.throws(() => centre.cloturer(db, chef, d.id), /fermeture/);
  const ferm = db.get("SELECT * FROM fiches_reflexes WHERE code = 'fermeture'");
  JSON.parse(ferm.items).forEach((_, k) => centre.cocher(db, chef, d.id, ferm.id, k, true));
  centre.cloturer(db, chef, d.id, { etatDesLieux: 'Conforme' });
  assert.equal(dem.charger(db, d.id).statut, 'cloturee');

  // Retour du lot : inventaire contradictoire et réassort.
  const r = lot.ouvrirControle(db, logi, { demandeId: d.id, lotId: 1, type: 'retour' });
  for (const l of lot.lignes(db, r.id).filter((x) => !x.exclu)) lot.verifierLigne(db, r.id, l.id, l.quantite_attendue);
  const docs = lot.validerRetour(db, logi, r.id);
  assert.ok(docs.reassort.some((a) => /Kit hygiène adulte/.test(a.designation)));
  assert.equal(db.get("SELECT quantite FROM articles WHERE designation = 'Kit hygiène adulte'").quantite, 30);
  lot.reassortEffectue(db, logi, 1);
  assert.equal(dem.disponibilite(db).lot, 'disponible');

  const b = centre.bilan(db, d.id);
  assert.equal(b.compteurs.partis, 38);
  assert.ok(b.heuresBenevolat > 0);

  // La main courante est inaltérable.
  assert.throws(() => db.run("UPDATE main_courante SET texte = 'x'"), /ne peut pas être modifiée/);

  // Effacement à l'échéance de conservation.
  avancerHorloge(31 * 1440 * 60000);
  assert.equal(centre.purgerDonnees(db), 1);
  assert.equal(db.get('SELECT COUNT(*) n FROM impliques WHERE demande_id = ? AND nom IS NOT NULL', d.id).n, 0);
});

test('afflux, doublons, mineur non accompagné, foyer séparé puis regroupé', () => {
  const { db, u } = contexte();
  const cadre = u('astreinte@demo.assdca'), acc = u('accueil@demo.assdca');
  const d = declencher(db, u('elu@demo.mairie'));
  dem.enregistrerRappel(db, cadre, d.id); dem.accepter(db, cadre, d.id, {});
  dem.designerChef(db, cadre, d.id, u('chef@demo.assdca').id);
  // Enfant arrivé seul : mineur non accompagné, alerte immédiate.
  const enfant = imp.enregistrer(db, acc, d.id, { bracelet: '2001', nom: 'Martin', prenom: 'Léo', annee_naissance: maintenant().getFullYear() - 9 }).implique;
  assert.equal(enfant.mineur, 1);
  assert.equal(enfant.mineur_non_accompagne, 1);
  assert.ok(db.all("SELECT * FROM notifications WHERE message LIKE '%Mineur non accompagné%'").length);
  // Le parent arrive ensuite par un autre accès : regroupement.
  const parent = imp.enregistrer(db, acc, d.id, { bracelet: '2002', nom: 'Martin', prenom: 'Anne', annee_naissance: 1985 }).implique;
  imp.rattacherFoyer(db, acc, enfant.id, '2002');
  const e2 = imp.chargerImplique(db, enfant.id);
  assert.equal(e2.mineur_non_accompagne, 0);
  assert.equal(e2.adulte_referent_id, parent.id);
  // Doublon probable signalé puis fusionné.
  const r = imp.enregistrer(db, acc, d.id, { bracelet: '2003', nom: 'MARTIN', prenom: 'anne', annee_naissance: 1985 });
  assert.equal(r.doublons.length, 1);
  imp.fusionner(db, acc, parent.id, r.implique.id);
  assert.equal(imp.compteurs(db, d.id).presents, 2);
  // Personne sans identité : enregistrée sous son seul bracelet.
  const anonyme = imp.enregistrer(db, acc, d.id, { bracelet: '2004' }).implique;
  assert.equal(anonyme.sans_identite, 1);
  assert.equal(imp.nomAffiche(anonyme), 'Bracelet 2004');
  // Synchronisation hors connexion idempotente.
  const a = imp.enregistrer(db, acc, d.id, { bracelet: '2005', uid_client: 'abc-123', nom: 'Durand' });
  const b = imp.enregistrer(db, acc, d.id, { bracelet: '2005', uid_client: 'abc-123', nom: 'Durand' });
  assert.equal(a.implique.id, b.implique.id);
  assert.ok(b.dejaSynchronise);
  // Besoins : seules les cases prévues sont acceptées.
  const x = imp.enregistrer(db, acc, d.id, { bracelet: '2006', besoins: ['pmr', 'diagnostic libre'] }).implique;
  assert.deepEqual(JSON.parse(x.besoins), ['pmr']);
  // Présence à ne pas communiquer : exclue de la recherche des proches.
  imp.completer(db, acc, parent.id, { presence_confidentielle: '1', presence_confidentielle_soumis: 1, accord_proches: '1', accord_proches_soumis: 1 });
  assert.equal(imp.rechercherProche(db, acc, d.id, { personne: 'Martin Anne' }).resultat, 'non_trouve');
});

test('réorientation tracée et mode exercice sans engagement du lot', () => {
  const { db, u } = contexte();
  const cadre = u('astreinte@demo.assdca'), logi = u('logistique@demo.assdca');
  const d = declencher(db, u('elu@demo.mairie'));
  assert.throws(() => dem.reorienter(db, cadre, d.id, ''), /motif/);
  dem.reorienter(db, cadre, d.id, 'Lot déjà engagé sur une autre commune');
  assert.equal(dem.charger(db, d.id).statut, 'reorientee');
  const ex = declencher(db, u('maire@demo.mairie'), { exercice: '1' });
  dem.enregistrerRappel(db, cadre, ex.id); dem.accepter(db, cadre, ex.id, {});
  const c = lot.ouvrirControle(db, logi, { demandeId: ex.id, lotId: 1, type: 'depart' });
  for (const code of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'INF', 'P1']) lot.scannerMalle(db, c.id, code);
  lot.validerDepart(db, logi, c.id);
  assert.equal(dem.disponibilite(db).lot, 'disponible');
  assert.ok(db.all("SELECT message FROM notifications WHERE demande_id = ?", ex.id).every((n) => n.message.startsWith('[EXERCICE]')));
});
