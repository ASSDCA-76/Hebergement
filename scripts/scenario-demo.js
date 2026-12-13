// Prépare une base de démonstration avec un dispositif en cours (données fictives) :
//   npm run demo:scenario   puis   npm run demo
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { ouvrir } = require('../src/db');
const init = require('../src/donnees-initiales');
const dem = require('../src/services/demandes');
const lot = require('../src/services/lot');
const imp = require('../src/services/impliques');
const centre = require('../src/services/centre');
const { iso, ajouterMinutes, maintenant } = require('../src/outils');

const fichier = process.env.BASE_DONNEES || path.join(__dirname, '..', 'data', 'demo.db');
for (const ext of ['', '-wal', '-shm']) fs.rmSync(fichier + ext, { force: true });
const db = ouvrir(fichier);
init.initialiser(db); init.demonstration(db);
const u = (e) => db.get('SELECT * FROM utilisateurs WHERE email = ?', e);
const elu = u('elu@demo.mairie'), cadre = u('astreinte@demo.assdca'), chef = u('chef@demo.assdca'), logi = u('logistique@demo.assdca'), acc = u('accueil@demo.assdca');

const code = dem.envoyerCodeConfirmation(db, elu);
const d = dem.creerDemande(db, elu, { nature: 'Incendie d’immeuble', nb_personnes: 38, attestation: 1, site_id: 1, duree_previsible: 'Une nuit',
  contact_sur_place: 'Jo Élu — 06 00 00 00 32', services_engages: 'Sapeurs-pompiers, police municipale', etat_pcs: 'Déclenché', vulnerabilites: 'Familles avec enfants, une personne en fauteuil' }, { code });
dem.accuserReception(db, cadre, d.id);
dem.enregistrerRappel(db, cadre, d.id, 'Élu joint, demande confirmée.');
dem.accepter(db, cadre, d.id, { effectif: 7 });
dem.mobiliser(db, cadre, d.id, { qualifications: ['accueil', 'logistique', 'securite', 'cadre'] });
const ms = db.all('SELECT * FROM mobilisations WHERE demande_id = ?', d.id);
ms.forEach((m, k) => { if (k < ms.length - 2) dem.repondreMobilisation(db, m.jeton, k === 1 ? 'indisponible' : 'disponible', '23:30'); });
dem.designerChef(db, cadre, d.id, chef.id);
const c = lot.ouvrirControle(db, logi, { demandeId: d.id, lotId: 1, type: 'depart' });
for (const k of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'INF', 'P1']) lot.scannerMalle(db, c.id, k);
lot.validerDepart(db, logi, c.id);
imp.ouvrirCentre(db, chef, d.id, { familles: 24, adultes: 16, calme: 10 });
const ouv = db.get("SELECT * FROM fiches_reflexes WHERE code = 'ouverture'");
JSON.parse(ouv.items).forEach((_, k) => centre.cocher(db, chef, d.id, ouv.id, k, true));
imp.declarerOperationnel(db, chef, d.id);

const familles = [['MARTIN', ['Sophie', 1984], ['Lucas', 2015], ['Emma', 2019]], ['BERNARD', ['Karim', 1979], ['Nadia', 1981], ['Yanis', 2012], ['Inès', 2016]],
  ['PETIT', ['Gérard', 1948]], ['ROUX', ['Claire', 1990], ['Noé', 2023]], ['LEROY', ['Jean', 1966], ['Monique', 1968]], ['FAURE', ['Paul', 1995]], ['GIRARD', ['Aïcha', 1987], ['Sami', 2014]]];
let b = 100;
for (const [nom, ...pers] of familles) {
  const tete = String(++b);
  pers.forEach(([prenom, an], k) => {
    const bes = nom === 'PETIT' ? ['fauteuil', 'pmr'] : nom === 'ROUX' && k === 1 ? ['bebe'] : nom === 'GIRARD' ? ['sans_porc'] : [];
    imp.enregistrer(db, acc, d.id, { bracelet: k === 0 ? tete : String(++b), nom, prenom, annee_naissance: an, foyer_bracelet: k === 0 ? undefined : tete,
      besoins: bes, information_remise: 1, accord_proches: nom !== 'FAURE' ? 1 : 0, adresse: '12 rue de l’Exemple, Bellevue-sur-Mer' });
  });
}
imp.enregistrer(db, acc, d.id, { bracelet: String(++b), rapide: 1 });
for (const f of db.all('SELECT DISTINCT foyer_id FROM impliques WHERE demande_id = ? AND nom IS NOT NULL', d.id)) imp.attribuerCouchageFoyer(db, acc, f.foyer_id);
for (const i of db.all('SELECT id FROM impliques WHERE demande_id = ? AND nom IS NOT NULL', d.id)) imp.remettreKit(db, acc, i.id);
const paul = imp.parBracelet(db, d.id, String(db.get("SELECT bracelet FROM impliques WHERE nom = 'FAURE'").bracelet));
imp.pointerAcces(db, u('acces@demo.assdca'), d.id, paul.bracelet, 'sortie', { retourPrevu: iso(ajouterMinutes(maintenant(), 90)) });
const sophie = db.get("SELECT id FROM impliques WHERE prenom = 'Sophie'").id;
imp.creerRequete(db, acc, d.id, { implique_id: sophie, objet: 'Lait infantile 2e âge', categorie: 'materiel', urgent: 1 });
imp.creerRequete(db, acc, d.id, { implique_id: db.get("SELECT id FROM impliques WHERE prenom = 'Karim'").id, objet: 'Aide à la déclaration de sinistre', categorie: 'demarche' });
imp.creerRequete(db, acc, d.id, { objet: 'Réapprovisionner le café', categorie: 'repas' });
imp.rechercherProche(db, acc, d.id, { personne: 'Martin Sophie', demandeur: 'Mme Martin', lien: 'mère', canal: 'Téléphone' });
dem.envoyerMessage(db, elu, d.id, 'La navette communale amène un second groupe vers 0 h 30.', 'mairie');
dem.envoyerMessage(db, chef, d.id, 'Bien reçu, 16 couchages restent disponibles.', 'pc');
centre.genererPointSituation(db, chef, d.id, { commentaire: 'Accueil en cours, ambiance calme.' });
console.log(`Base de démonstration prête : ${fichier}\nDispositif ${d.reference} en cours. Lancez « npm run demo ».`);
