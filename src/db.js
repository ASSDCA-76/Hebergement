// Base de données SQLite (module natif node:sqlite, sans dépendance compilée).
'use strict';
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS parametres (cle TEXT PRIMARY KEY, valeur TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS communes (
  id INTEGER PRIMARY KEY,
  nom TEXT NOT NULL,
  code_insee TEXT,
  convention_debut TEXT,
  convention_fin TEXT,
  convention_perimetre TEXT,
  telephone_mairie TEXT,
  actif INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS utilisateurs (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  nom TEXT NOT NULL,
  telephone TEXT,
  roles TEXT NOT NULL DEFAULT '[]',          -- tableau JSON de rôles
  commune_id INTEGER REFERENCES communes(id),
  habilitation_validee INTEGER NOT NULL DEFAULT 0, -- MAI-03 : validée par l'ASSDCA
  qualite TEXT,                               -- maire, adjoint, agent habilité…
  qualifications TEXT NOT NULL DEFAULT '[]',  -- JSON : accueil, logistique, cadre…
  disponibilite TEXT NOT NULL DEFAULT 'disponible', -- disponibilité déclarée
  mot_de_passe TEXT NOT NULL,
  totp_secret TEXT,
  totp_actif INTEGER NOT NULL DEFAULT 0,
  actif INTEGER NOT NULL DEFAULT 1,
  cree_le TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  utilisateur_id INTEGER NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  deux_facteurs_ok INTEGER NOT NULL DEFAULT 0,
  expire_le TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY,
  commune_id INTEGER NOT NULL REFERENCES communes(id),
  nom TEXT NOT NULL,
  adresse TEXT,
  capacite INTEGER,
  acces TEXT, sanitaires TEXT, chauffage TEXT, cuisine TEXT,
  contact_gardien TEXT,
  notes TEXT,
  actif INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS site_fichiers (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  nom TEXT NOT NULL,
  type TEXT NOT NULL,
  donnees BLOB NOT NULL,
  ajoute_le TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS commune_fichiers (
  id INTEGER PRIMARY KEY,
  commune_id INTEGER NOT NULL REFERENCES communes(id) ON DELETE CASCADE,
  nom TEXT NOT NULL,
  type TEXT NOT NULL,
  donnees BLOB NOT NULL,
  ajoute_le TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS demandes_habilitation (
  id INTEGER PRIMARY KEY,
  commune_id INTEGER NOT NULL REFERENCES communes(id),
  propose_par INTEGER REFERENCES utilisateurs(id),
  nom TEXT NOT NULL, email TEXT NOT NULL, telephone TEXT, qualite TEXT,
  statut TEXT NOT NULL DEFAULT 'proposee', -- proposee | validee | refusee
  cree_le TEXT NOT NULL,
  traite_le TEXT
);

CREATE TABLE IF NOT EXISTS actions_commune (
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  code TEXT NOT NULL,
  fait_le TEXT NOT NULL,
  par INTEGER REFERENCES utilisateurs(id),
  PRIMARY KEY (demande_id, code)
);

CREATE TABLE IF NOT EXISTS astreintes (
  id INTEGER PRIMARY KEY,
  utilisateur_id INTEGER NOT NULL REFERENCES utilisateurs(id),
  rang INTEGER NOT NULL,             -- 1 titulaire, 2 suppléant
  debut TEXT NOT NULL,
  fin TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lots (
  id INTEGER PRIMARY KEY,
  nom TEXT NOT NULL,
  capacite INTEGER NOT NULL DEFAULT 50,
  statut TEXT NOT NULL DEFAULT 'disponible' -- disponible | engage | reconditionnement | indisponible
);

CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY,
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  designation TEXT NOT NULL,
  categorie TEXT NOT NULL,           -- couchage, hygiene, restauration, informatique, signaletique, electrique, suivi
  dotation INTEGER NOT NULL,
  quantite INTEGER NOT NULL,
  contenant TEXT,
  emplacement TEXT,
  code_malle TEXT,
  etat TEXT NOT NULL DEFAULT 'ok',   -- ok | hs
  peremption TEXT,
  prochain_controle TEXT
);

CREATE TABLE IF NOT EXISTS demandes (
  id INTEGER PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  commune_id INTEGER NOT NULL REFERENCES communes(id),
  demandeur_id INTEGER NOT NULL REFERENCES utilisateurs(id),
  exercice INTEGER NOT NULL DEFAULT 0,
  statut TEXT NOT NULL DEFAULT 'transmise',
  -- transmise | prise_en_compte | acceptee | reorientee | engagee | operationnelle | levee | cloturee
  nature TEXT NOT NULL,
  nb_personnes INTEGER NOT NULL,
  vulnerabilites TEXT,
  duree_previsible TEXT,
  site_id INTEGER REFERENCES sites(id),
  site_libre TEXT,
  contact_sur_place TEXT,
  services_engages TEXT,
  etat_pcs TEXT,
  attestation_qualite TEXT,
  lot_id INTEGER REFERENCES lots(id),
  chef_dispositif_id INTEGER REFERENCES utilisateurs(id),
  cadre_id INTEGER REFERENCES utilisateurs(id),
  effectif_demande INTEGER,
  niveau_escalade INTEGER NOT NULL DEFAULT 1,
  derniere_escalade_le TEXT,
  motif TEXT,
  transmise_le TEXT NOT NULL,
  accuse_le TEXT,
  rappel_le TEXT,
  acceptee_le TEXT,
  mobilisation_le TEXT,
  depart_le TEXT,
  arrivee_le TEXT,
  operationnelle_le TEXT,
  levee_le TEXT,
  levee_par INTEGER REFERENCES utilisateurs(id),
  cloturee_le TEXT,
  donnees_purgees_le TEXT
);

CREATE TABLE IF NOT EXISTS codes_confirmation (
  id INTEGER PRIMARY KEY,
  utilisateur_id INTEGER NOT NULL REFERENCES utilisateurs(id),
  code_hash TEXT NOT NULL,
  objet TEXT NOT NULL,
  expire_le TEXT NOT NULL,
  utilise INTEGER NOT NULL DEFAULT 0
);

-- Main courante : en ajout seul (CEN-03). Les déclencheurs interdisent toute modification.
CREATE TABLE IF NOT EXISTS main_courante (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  horodatage TEXT NOT NULL,
  auteur_id INTEGER REFERENCES utilisateurs(id),
  source TEXT NOT NULL DEFAULT 'manuel', -- manuel | auto | messagerie
  categorie TEXT,
  texte TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS mc_pas_de_modif BEFORE UPDATE ON main_courante
BEGIN SELECT RAISE(ABORT, 'La main courante ne peut pas être modifiée'); END;
CREATE TRIGGER IF NOT EXISTS mc_pas_de_suppr BEFORE DELETE ON main_courante
BEGIN SELECT RAISE(ABORT, 'La main courante ne peut pas être supprimée'); END;

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  auteur_id INTEGER REFERENCES utilisateurs(id),
  cote TEXT NOT NULL,                -- mairie | pc
  texte TEXT NOT NULL,
  horodatage TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mobilisations (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  utilisateur_id INTEGER NOT NULL REFERENCES utilisateurs(id),
  jeton TEXT NOT NULL UNIQUE,
  reponse TEXT NOT NULL DEFAULT 'en_attente', -- en_attente | disponible | indisponible
  heure_arrivee TEXT,
  relances INTEGER NOT NULL DEFAULT 0,
  alerte_le TEXT NOT NULL,
  derniere_relance_le TEXT,
  repondu_le TEXT,
  sur_site INTEGER NOT NULL DEFAULT 0,
  UNIQUE (demande_id, utilisateur_id)
);

CREATE TABLE IF NOT EXISTS controles (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER REFERENCES demandes(id),
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  type TEXT NOT NULL,                -- depart | retour
  utilisateur_id INTEGER REFERENCES utilisateurs(id),
  ouvert_le TEXT NOT NULL,
  valide_le TEXT
);
CREATE TABLE IF NOT EXISTS controle_lignes (
  id INTEGER PRIMARY KEY,
  controle_id INTEGER NOT NULL REFERENCES controles(id) ON DELETE CASCADE,
  article_id INTEGER NOT NULL REFERENCES articles(id),
  quantite_attendue INTEGER NOT NULL,
  quantite_constatee INTEGER,
  exclu INTEGER NOT NULL DEFAULT 0,  -- périmé ou hors service (LOT-03)
  motif_exclusion TEXT,
  verifie INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS consommations (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  article_id INTEGER NOT NULL REFERENCES articles(id),
  quantite INTEGER NOT NULL,         -- positive = consommé / remis ; négative = rendu
  motif TEXT,
  implique_id INTEGER,
  utilisateur_id INTEGER REFERENCES utilisateurs(id),
  horodatage TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS couchages (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  zone TEXT NOT NULL,                -- familles | adultes | calme
  numero TEXT NOT NULL,
  UNIQUE (demande_id, numero)
);

CREATE TABLE IF NOT EXISTS foyers (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  libelle TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS impliques (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  uid_client TEXT UNIQUE,            -- identifiant généré hors connexion (ENR-10)
  bracelet TEXT,
  foyer_id INTEGER REFERENCES foyers(id),
  nom TEXT, prenom TEXT,
  annee_naissance INTEGER,
  mineur INTEGER NOT NULL DEFAULT 0,
  adulte_referent_id INTEGER REFERENCES impliques(id),
  adresse TEXT, telephone TEXT, personne_a_prevenir TEXT,
  statut TEXT NOT NULL DEFAULT 'enregistre',
  -- attendu | enregistre | present | sorti_temporairement | oriente | parti | non_retrouve
  couchage_id INTEGER REFERENCES couchages(id),
  besoins TEXT NOT NULL DEFAULT '[]',
  incomplet INTEGER NOT NULL DEFAULT 1,
  sans_identite INTEGER NOT NULL DEFAULT 0,
  accord_proches INTEGER NOT NULL DEFAULT 0,
  accord_ccas INTEGER NOT NULL DEFAULT 0,
  accord_suivi INTEGER NOT NULL DEFAULT 0,
  information_remise INTEGER NOT NULL DEFAULT 0,
  presence_confidentielle INTEGER NOT NULL DEFAULT 0,
  mineur_non_accompagne INTEGER NOT NULL DEFAULT 0,
  retour_prevu_le TEXT,
  alerte_retour_le TEXT,
  orientation_destination TEXT,
  solution_sortie TEXT,
  destination TEXT,
  transport TEXT,
  notes TEXT,
  fusionne_dans INTEGER REFERENCES impliques(id),
  cree_le TEXT NOT NULL,
  dernier_contact_le TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS impliques_bracelet ON impliques(demande_id, bracelet) WHERE bracelet IS NOT NULL AND fusionne_dans IS NULL;

CREATE TABLE IF NOT EXISTS mouvements (
  id INTEGER PRIMARY KEY,
  implique_id INTEGER NOT NULL REFERENCES impliques(id),
  type TEXT NOT NULL,
  details TEXT,
  auteur_id INTEGER REFERENCES utilisateurs(id),
  horodatage TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS requetes (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  implique_id INTEGER REFERENCES impliques(id),
  objet TEXT NOT NULL,
  categorie TEXT NOT NULL,           -- materiel | repas | demarche | soutien | message | orientation
  cellule TEXT NOT NULL,             -- accueil | logistique | restauration | soutien | direction
  urgent INTEGER NOT NULL DEFAULT 0,
  statut TEXT NOT NULL DEFAULT 'a_faire', -- a_faire | en_cours | fait
  auteur_id INTEGER REFERENCES utilisateurs(id),
  cree_le TEXT NOT NULL,
  clos_le TEXT
);

CREATE TABLE IF NOT EXISTS registre_proches (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  horodatage TEXT NOT NULL,
  canal TEXT NOT NULL,
  personne_recherchee TEXT NOT NULL,
  lien_declare TEXT,
  demandeur TEXT,
  reponse TEXT NOT NULL,
  auteur_id INTEGER REFERENCES utilisateurs(id)
);

CREATE TABLE IF NOT EXISTS pointages (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  lance_le TEXT NOT NULL,
  clos_le TEXT,
  auteur_id INTEGER REFERENCES utilisateurs(id),
  effectif_theorique INTEGER,
  effectif_pointe INTEGER
);
CREATE TABLE IF NOT EXISTS pointage_lignes (
  pointage_id INTEGER NOT NULL REFERENCES pointages(id),
  implique_id INTEGER NOT NULL REFERENCES impliques(id),
  pointe_le TEXT NOT NULL,
  PRIMARY KEY (pointage_id, implique_id)
);

CREATE TABLE IF NOT EXISTS fiches_reflexes (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  titre TEXT NOT NULL,
  items TEXT NOT NULL                -- JSON : liste de libellés
);
CREATE TABLE IF NOT EXISTS fiches_execution (
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  fiche_id INTEGER NOT NULL REFERENCES fiches_reflexes(id),
  item INTEGER NOT NULL,
  coche_par INTEGER REFERENCES utilisateurs(id),
  coche_le TEXT NOT NULL,
  PRIMARY KEY (demande_id, fiche_id, item)
);

CREATE TABLE IF NOT EXISTS points_situation (
  id INTEGER PRIMARY KEY,
  demande_id INTEGER NOT NULL REFERENCES demandes(id),
  genere_le TEXT NOT NULL,
  auteur_id INTEGER REFERENCES utilisateurs(id),
  contenu TEXT NOT NULL,             -- JSON, sans données nominatives
  transmis_le TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  canal TEXT NOT NULL,               -- sms | vocal | push | courriel
  destinataire_id INTEGER REFERENCES utilisateurs(id),
  destinataire TEXT,
  message TEXT NOT NULL,
  demande_id INTEGER,
  cree_le TEXT NOT NULL,
  statut TEXT NOT NULL DEFAULT 'journalise'
);

-- Postes enrôlés (clés USB) : accueil, poste de secours, poste de commandement de secours…
CREATE TABLE IF NOT EXISTS postes (
  id INTEGER PRIMARY KEY,
  nom TEXT NOT NULL,
  type TEXT NOT NULL,                -- accueil | secours | pc | poste | pc_secours
  jeton_hash TEXT NOT NULL UNIQUE,
  cree_le TEXT NOT NULL,
  cree_par INTEGER REFERENCES utilisateurs(id),
  dernier_contact_le TEXT,
  derniere_ip TEXT,
  revoque INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS codes_enrolement (
  id INTEGER PRIMARY KEY,
  code_hash TEXT NOT NULL,
  type TEXT NOT NULL,
  nom TEXT NOT NULL,
  expire_le TEXT NOT NULL,
  utilise INTEGER NOT NULL DEFAULT 0,
  cree_par INTEGER REFERENCES utilisateurs(id)
);
CREATE TABLE IF NOT EXISTS tickets_poste (
  ticket_hash TEXT PRIMARY KEY,
  poste_id INTEGER NOT NULL REFERENCES postes(id),
  expire_le TEXT NOT NULL,
  utilise INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  horodatage TEXT NOT NULL,
  utilisateur_id INTEGER,
  action TEXT NOT NULL,
  cible TEXT,
  details TEXT,
  ip TEXT
);
CREATE TRIGGER IF NOT EXISTS audit_pas_de_modif BEFORE UPDATE ON audit
BEGIN SELECT RAISE(ABORT, 'Le journal d''audit ne peut pas être modifié'); END;
`;

const PARAMETRES_DEFAUT = {
  delai_escalade_min: '3',          // MOB-02
  delai_relance_benevole_min: '5',  // MOB-06
  marge_retour_min: '30',           // MVT-02
  alerte_peremption_jours: '60',    // LOT-04
  intervalle_point_situation_h: '4',
  intervalle_pointage_general_h: '4', // MVT-04 : rappel à heures fixes
  delai_vulnerable_non_vu_min: '120',
  conservation_jours: '30',         // CLO-04 : proposition, à valider par le DPO
  numero_astreinte: '06 00 00 00 00',
};

function ouvrir(fichier) {
  if (fichier !== ':memory:') fs.mkdirSync(path.dirname(fichier), { recursive: true });
  const db = new DatabaseSync(fichier);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  // Évolutions du schéma sur une base existante.
  const colonnes = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  if (!colonnes('impliques').includes('au_poste_secours')) db.exec('ALTER TABLE impliques ADD COLUMN au_poste_secours TEXT');
  const ins = db.prepare('INSERT OR IGNORE INTO parametres (cle, valeur) VALUES (?, ?)');
  for (const [k, v] of Object.entries(PARAMETRES_DEFAUT)) ins.run(k, v);
  return enrichir(db);
}

// Petites aides pour des requêtes lisibles.
function enrichir(db) {
  const cache = new Map();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) { s = db.prepare(sql); cache.set(sql, s); }
    return s;
  };
  db.get = (sql, ...p) => stmt(sql).get(...p);
  db.all = (sql, ...p) => stmt(sql).all(...p);
  db.run = (sql, ...p) => stmt(sql).run(...p);
  db.param = (cle) => {
    const r = db.get('SELECT valeur FROM parametres WHERE cle = ?', cle);
    return r ? r.valeur : PARAMETRES_DEFAUT[cle];
  };
  db.paramNum = (cle) => Number(db.param(cle));
  db.transaction = (fn) => {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  return db;
}

module.exports = { ouvrir, PARAMETRES_DEFAUT };
