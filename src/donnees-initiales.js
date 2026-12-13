// Données initiales : fiches réflexes et composition du lot (toujours) ; jeu de démonstration fictif (option).
'use strict';
const { hacherMotDePasse, iso, maintenant, ajouterMinutes, nouveauSecretTotp } = require('./outils');

// Trames de fiches réflexes. À aligner mot pour mot sur le « Guide détaillé de gestion d'un
// hébergement d'urgence » (2025) — modifiables par l'administrateur (ADM-03).
const FICHES = [
  ['ouverture', 'Ouverture du centre', [
    'Prendre contact avec le référent mairie et le gardien du site', 'Reconnaître le site : issues de secours, sanitaires, chauffage, électricité',
    'Délimiter les zones : accueil, couchage familles, couchage adultes, zone calme et accessible, restauration, poste de commandement',
    'Installer la signalétique', 'Installer le poste informatique et tester la connexion (routeur 4G/5G)',
    'Installer les couchages et noter leur nombre par zone', 'Briefer les bénévoles et attribuer les cellules', 'Déclarer le centre opérationnel à la mairie']],
  ['accueil', 'Accueil des impliqués', [
    'Ouvrir le guichet d’accueil avec bracelets et fiches papier de secours', 'Poser le bracelet et créer la fiche (enregistrement rapide si afflux)',
    'Remettre la mention d’information et recueillir les accords', 'Repérer les besoins particuliers et les mineurs non accompagnés',
    'Attribuer un couchage par foyer', 'Remettre les kits d’hygiène']],
  ['conflit', 'Gestion d’un conflit', [
    'Isoler les personnes concernées dans le calme', 'Prévenir le chef de dispositif', 'Faire appel aux forces de l’ordre si la sécurité est menacée (17 / 112)',
    'Consigner les faits dans la main courante, sans jugement']],
  ['evacuation', 'Évacuation du centre', [
    'Donner l’alerte et appeler les secours (18 / 112) si nécessaire', 'Imprimer ou ouvrir la liste d’évacuation par zone',
    'Évacuer en priorité les personnes à mobilité réduite', 'Regrouper au point de rassemblement', 'Effectuer un pointage général au point de rassemblement',
    'Reconstituer l’effectif sur le site de repli']],
  ['incident_medical', 'Incident médical', [
    'Alerter le poste de secours ou le 15', 'Effectuer les gestes de premiers secours par un secouriste qualifié',
    'Noter l’orientation dans l’outil (statut « orienté »), sans détail médical', 'Informer le foyer et le chef de dispositif']],
  ['fermeture', 'Fermeture du centre', [
    'Vérifier que tous les impliqués sont partis ou orientés', 'Récupérer le matériel prêté', 'Démonter les couchages et conditionner le lot',
    'Nettoyer les locaux', 'Réaliser l’état des lieux de sortie avec le gardien (photographies)', 'Restituer les clés à la mairie']],
];

// Lot dimensionné pour 50 personnes (projet « Soutien à la population », 2024).
const LOT = [
  ['Unité familiale (cloisonnement)', 'couchage', 10, 'Malle M1', 'M1', null],
  ['Lit picot', 'couchage', 50, 'Malle M1', 'M1', null],
  ['Duvet', 'couchage', 50, 'Malle M2', 'M2', null],
  ['Couverture de survie', 'couchage', 50, 'Malle M2', 'M2', 365 * 3],
  ['Kit hygiène adulte', 'hygiene', 40, 'Malle M3', 'M3', 400],
  ['Kit hygiène enfant', 'hygiene', 15, 'Malle M3', 'M3', 400],
  ['Couches bébé (paquet)', 'hygiene', 6, 'Malle M3', 'M3', 45],
  ['Percolateur', 'restauration', 2, 'Malle M4', 'M4', null],
  ['Café (kg)', 'restauration', 4, 'Malle M4', 'M4', 30],
  ['Sucre (kg)', 'restauration', 3, 'Malle M4', 'M4', 500],
  ['Biscuits (paquet)', 'restauration', 60, 'Malle M4', 'M4', 20],
  ['Eau (pack 6 × 1,5 L)', 'restauration', 20, 'Palette', 'P1', 300],
  ['Gobelets (lot de 50)', 'restauration', 6, 'Malle M4', 'M4', null],
  ['Ordinateur portable', 'informatique', 2, 'Malle informatique', 'INF', null],
  ['Routeur 4G/5G', 'informatique', 1, 'Malle informatique', 'INF', null],
  ['Batterie externe', 'informatique', 4, 'Malle informatique', 'INF', null],
  ['Imprimante portable', 'informatique', 1, 'Malle informatique', 'INF', null],
  ['Bracelet numéroté', 'suivi', 200, 'Malle informatique', 'INF', null],
  ['Fiche papier numérotée', 'suivi', 100, 'Malle informatique', 'INF', null],
  ['Fiche de procédure dégradée', 'suivi', 2, 'Malle informatique', 'INF', null],
  ['Panneau de signalétique', 'signaletique', 12, 'Malle M5', 'M5', null],
  ['Rubalise (rouleau)', 'signaletique', 4, 'Malle M5', 'M5', null],
  ['Enrouleur électrique 25 m', 'electrique', 4, 'Malle M6', 'M6', null],
  ['Multiprise', 'electrique', 8, 'Malle M6', 'M6', null],
  ['Projecteur LED', 'electrique', 4, 'Malle M6', 'M6', null],
];

function joursPlus(n) { return iso(ajouterMinutes(maintenant(), n * 1440)).slice(0, 10); }

function initialiser(db) {
  if (!db.get('SELECT COUNT(*) n FROM fiches_reflexes').n) {
    for (const [code, titre, items] of FICHES) db.run('INSERT INTO fiches_reflexes (code, titre, items) VALUES (?,?,?)', code, titre, JSON.stringify(items));
  }
  if (!db.get('SELECT COUNT(*) n FROM lots').n) {
    const lot = Number(db.run("INSERT INTO lots (nom, capacite) VALUES ('Lot hébergement n° 1', 50)").lastInsertRowid);
    for (const [designation, categorie, dotation, contenant, code, perJ] of LOT) {
      db.run(`INSERT INTO articles (lot_id, designation, categorie, dotation, quantite, contenant, emplacement, code_malle, peremption, prochain_controle)
              VALUES (?,?,?,?,?,?,?,?,?,?)`, lot, designation, categorie, dotation, dotation, contenant, 'Local logistique', code,
        perJ ? joursPlus(perJ) : null, categorie === 'electrique' ? joursPlus(120) : null);
    }
  }
}

function creerAdministrateur(db, email, nom, motDePasse) {
  return Number(db.run('INSERT INTO utilisateurs (email, nom, roles, mot_de_passe, qualifications) VALUES (?,?,?,?,?)',
    email, nom, JSON.stringify(['admin']), hacherMotDePasse(motDePasse), JSON.stringify(['cadre'])).lastInsertRowid);
}

// Jeu de démonstration : toutes les personnes et communes sont fictives.
const MDP_DEMO = 'Demo-2026!';
function demonstration(db) {
  if (db.get('SELECT COUNT(*) n FROM communes').n) return;
  const h = hacherMotDePasse(MDP_DEMO);
  const debut = joursPlus(-200), fin = joursPlus(500);
  const c1 = Number(db.run(`INSERT INTO communes (nom, code_insee, convention_debut, convention_fin, convention_perimetre, telephone_mairie)
     VALUES ('Bellevue-sur-Mer (fictive)', '76999', ?, ?, 'Hébergement d’urgence — 50 personnes', '02 00 00 00 01')`, debut, fin).lastInsertRowid);
  const c2 = Number(db.run(`INSERT INTO communes (nom, code_insee, convention_debut, convention_fin, convention_perimetre)
     VALUES ('Val-d’Albâtre (fictive)', '76998', ?, ?, 'Hébergement d’urgence')`, joursPlus(-800), joursPlus(-10)).lastInsertRowid);
  db.run(`INSERT INTO sites (commune_id, nom, adresse, capacite, acces, sanitaires, chauffage, cuisine, contact_gardien)
     VALUES (?, 'Salle polyvalente Jean-Moulin', '1 rue de l’Exemple', 80, 'Plain-pied, parking 30 places', '4 WC dont 1 PMR, 2 douches', 'Oui, gaz', 'Office équipé', 'M. Gardien — 06 00 00 00 11')`, c1);
  db.run(`INSERT INTO sites (commune_id, nom, adresse, capacite, acces, sanitaires, chauffage, cuisine, contact_gardien)
     VALUES (?, 'Gymnase des Falaises', '12 avenue de la Mer', 120, 'Rampe PMR côté nord', 'Vestiaires, 6 douches', 'Oui', 'Non', 'Mme Gardienne — 06 00 00 00 12')`, c1);

  const u = (email, nom, roles, extra = {}) => Number(db.run(`INSERT INTO utilisateurs (email, nom, telephone, roles, commune_id, habilitation_validee, qualite, qualifications, mot_de_passe, totp_secret, totp_actif)
      VALUES (?,?,?,?,?,?,?,?,?,?,1)`, email, nom, extra.tel || '06 00 00 00 00', JSON.stringify(roles), extra.commune || null,
    extra.valide ? 1 : 0, extra.qualite || null, JSON.stringify(extra.q || []), h, nouveauSecretTotp()).lastInsertRowid);

  u('admin@demo.assdca', 'Direction ASSDCA (démo)', ['admin'], { q: ['cadre'], tel: '06 00 00 00 99' });
  const cadre = u('astreinte@demo.assdca', 'Camille Astreinte', ['cadre_astreinte', 'chef_dispositif'], { q: ['cadre'], tel: '06 00 00 00 21' });
  const suppl = u('suppleant@demo.assdca', 'Dominique Suppléant', ['cadre_astreinte', 'chef_dispositif'], { q: ['cadre'], tel: '06 00 00 00 22' });
  u('chef@demo.assdca', 'Alex Chef', ['chef_dispositif'], { q: ['cadre', 'accueil'], tel: '06 00 00 00 23' });
  u('logistique@demo.assdca', 'Sam Logistique', ['logistique', 'benevole'], { q: ['logistique', 'conducteur'] });
  u('accueil@demo.assdca', 'Lou Accueil', ['resp_accueil', 'benevole_accueil', 'benevole'], { q: ['accueil'] });
  u('benevole1@demo.assdca', 'Noa Bénévole', ['benevole_accueil', 'benevole'], { q: ['accueil'] });
  u('benevole2@demo.assdca', 'Eden Bénévole', ['benevole_accueil', 'benevole'], { q: ['accueil', 'secouriste'] });
  u('acces@demo.assdca', 'Charlie Accès', ['controle_acces', 'benevole'], { q: ['securite'] });
  u('benevole3@demo.assdca', 'Sacha Bénévole', ['benevole'], { q: ['logistique', 'secouriste'] });
  u('maire@demo.mairie', 'Claude Maire', ['declencheur_mairie', 'gestionnaire_mairie'], { commune: c1, valide: 1, qualite: 'Maire', tel: '06 00 00 00 31' });
  u('elu@demo.mairie', 'Jo Élu', ['declencheur_mairie'], { commune: c1, valide: 1, qualite: 'Adjoint, élu d’astreinte', tel: '06 00 00 00 32' });
  u('agent@demo.mairie', 'Agent non validé', ['declencheur_mairie'], { commune: c1, valide: 0, qualite: 'Agent' });
  u('dgs@demo.mairie', 'Directeur des services', ['gestionnaire_mairie'], { commune: c1, qualite: 'DGS' });
  u('maire@val.demo', 'Maire Val-d’Albâtre', ['declencheur_mairie'], { commune: c2, valide: 1, qualite: 'Maire' });
  u('prefecture@demo.gouv', 'SIDPC (démo)', ['autorite']);

  db.run('INSERT INTO astreintes (utilisateur_id, rang, debut, fin) VALUES (?,1,?,?)', cadre, iso(ajouterMinutes(maintenant(), -1440)), iso(ajouterMinutes(maintenant(), 1440 * 60)));
  db.run('INSERT INTO astreintes (utilisateur_id, rang, debut, fin) VALUES (?,2,?,?)', suppl, iso(ajouterMinutes(maintenant(), -1440)), iso(ajouterMinutes(maintenant(), 1440 * 60)));
  // Un article périmé et un bientôt périmé pour illustrer LOT-03 / LOT-04.
  db.run("UPDATE articles SET peremption = ? WHERE designation = 'Biscuits (paquet)'", joursPlus(-3));
  db.run("UPDATE articles SET peremption = ? WHERE designation = 'Café (kg)'", joursPlus(25));
  db.run("UPDATE articles SET etat = 'hs', quantite = 1 WHERE designation = 'Imprimante portable'");
}

module.exports = { initialiser, creerAdministrateur, demonstration, MDP_DEMO, FICHES };
