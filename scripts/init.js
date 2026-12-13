// Création du premier compte administrateur : npm run init -- --admin adresse@exemple.fr "Nom Prénom"
'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { ouvrir } = require('../src/db');
const init = require('../src/donnees-initiales');

const args = process.argv.slice(2);
const i = args.indexOf('--admin');
if (i < 0 || !args[i + 1]) { console.error('Usage : npm run init -- --admin adresse@exemple.fr "Nom Prénom"'); process.exit(1); }
const db = ouvrir(process.env.BASE_DONNEES || path.join(__dirname, '..', 'data', 'hebergement.db'));
init.initialiser(db);
if (db.get('SELECT id FROM utilisateurs WHERE email = ?', args[i + 1])) { console.error('Ce compte existe déjà.'); process.exit(1); }
const mdp = `${crypto.randomBytes(12).toString('base64url')}-${crypto.randomInt(10, 99)}`;
init.creerAdministrateur(db, args[i + 1], args[i + 2] || 'Administrateur', mdp);
console.log(`Administrateur créé : ${args[i + 1]}\nMot de passe temporaire (affiché une seule fois) : ${mdp}\nLa double authentification sera configurée à la première connexion.`);
