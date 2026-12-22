# ASSDCA — Plateforme du lot hébergement d’urgence

Application de déclenchement et de gestion du lot « hébergement d’urgence » de l’ASSDCA (agrément de sécurité civile de type B), réalisée d’après le **cahier des charges v0.2 du 15 novembre 2026**.

Une mairie conventionnée sollicite l’association **depuis son espace, par un bouton unique**. Les équipes de l’ASSDCA disposent d’un outil commun pour mobiliser les bénévoles, engager le lot, ouvrir le centre, enregistrer et suivre les impliqués, et rendre compte à l’autorité.

> **État : socle V1 fonctionnel, à valider.** Les arbitrages de la section 14 du cahier des charges (convention, habilitations, responsabilité des données, articulation avec Zeus, hébergement) restent à rendre avant toute mise en service réelle.

---

## Essayer en 2 minutes (données fictives)

Le plus simple : télécharger le dépôt (bouton « Code » > « Download ZIP »), le décompresser puis double-cliquer sur `DEMARRER.bat` (Windows) ou `DEMARRER.command` (Mac) et choisir « 2 – Démonstration ». Node.js se télécharge tout seul au premier lancement. Voir `LISEZ-MOI.txt`.

Pour les développeurs : `npm install`, `npm run demo:scenario`, puis `npm run demo` (http://localhost:8091).

Mot de passe de tous les comptes de démonstration : `Demo-2026!`. En mode démonstration, le code à deux facteurs et le code SMS de confirmation sont affichés à l’écran.

| Compte | Profil |
|---|---|
| `elu@demo.mairie` | Élu d’astreinte — déclencheur |
| `maire@demo.mairie` | Maire — déclencheur et gestionnaire (sites, habilitations) |
| `agent@demo.mairie` | Agent dont l’habilitation n’est pas validée (déclenchement refusé) |
| `maire@val.demo` | Commune dont la convention a expiré (déclenchement refusé) |
| `astreinte@demo.assdca` | Cadre d’astreinte (titulaire) |
| `suppleant@demo.assdca` | Cadre d’astreinte (suppléant) |
| `chef@demo.assdca` | Chef de dispositif |
| `logistique@demo.assdca` | Responsable logistique |
| `accueil@demo.assdca` | Responsable accueil |
| `acces@demo.assdca` | Contrôle des accès |
| `benevole3@demo.assdca` | Bénévole |
| `admin@demo.assdca` | Administrateur |
| `prefecture@demo.gouv` | Lecture autorité (SIDPC) |

Toutes les communes, personnes et adresses sont fictives.

## Terrain : plusieurs postes sans internet

Une clé USB par PC, toutes identiques ; le rôle est fixé à la première utilisation (`DEMARRER`) : poste de commandement (serveur), poste du CARE (accueil, poste de secours…) ou poste de commandement de secours. Sur le Wi-Fi du routeur 4G, les postes retrouvent le poste de commandement sans internet (question en diffusion UDP sur le port 41234, puis balayage du réseau local). Chaque clé est enrôlée par un code à usage unique (menu « Postes du CARE ») et peut être révoquée. Le poste de commandement de secours copie la base toutes les 15 s (`/api/replication`, réservé à sa clé) et reprend la main sur la commande `REPRISE`. Voir `LISEZ-MOI.txt`, section 5.

## Adresse fixe

La page `index.html`, publiée par GitHub Pages à l’adresse `https://assdca-76.github.io/hebergement/`, retrouve le PC serveur (adresse annoncée et signée sur ntfy.sh, accès par cloudflared) et y redirige, sur le modèle de la régulation des DPS.

## Mise en production sur un serveur (option)

```bash
cp .env.exemple .env            # adapter l’adresse publique
docker compose up -d --build
docker compose exec hebergement node scripts/init.js --admin direction@assdca.fr "Nom Prénom"
```

Le mot de passe temporaire de l’administrateur s’affiche une seule fois ; la double authentification (application TOTP : Google Authenticator, Microsoft Authenticator, FreeOTP…) est configurée à la première connexion de chaque compte.

À prévoir autour du conteneur :

- un **proxy HTTPS** (Caddy, Traefik ou nginx) — le cookie de session est marqué `Secure` (`COOKIE_SECURE=1`) ;
- une **sauvegarde quotidienne testée** du dossier `data/` (base SQLite unique) ;
- une **supervision** de l’adresse `/connexion` (disponibilité cible 99,5 %) ;
- un hébergement en France ou dans l’UE (voir « Points ouverts »).

Sans Docker : `npm ci --omit=dev && npm run init -- --admin … && npm start`.

## Architecture

- **Node.js 22 + Express 5**, pages rendues côté serveur, sans étape de compilation. Deux dépendances seulement : `express` et `qrcode`.
- **SQLite** intégré à Node (`node:sqlite`) : un seul fichier, rien à installer. Le passage à PostgreSQL reste possible si le volume l’exige.
- **Temps réel** par Server-Sent Events : les écrans de suivi (mairie et ASSDCA) se mettent à jour seuls.
- **Hors connexion** : service worker et IndexedDB pour l’enregistrement des impliqués, la liste d’évacuation et les fiches réflexes. Chaque fiche saisie hors ligne porte un identifiant généré sur l’appareil : un renvoi ne crée jamais de doublon.
- **Lecture des bracelets et des malles** par l’appareil photo (API BarcodeDetector, Chrome et Edge sur Android) ; saisie manuelle partout ailleurs.
- **Tâches de fond** toutes les 20 s : escalade de l’astreinte, relance des bénévoles, retours non constatés, rappels de point de situation, effacement des données à échéance.

```
server.js                 démarrage et tâches de fond
src/db.js                 schéma (main courante et journal d’audit inaltérables par déclencheurs SQL)
src/services/             règles métier — demandes, lot, impliqués, centre
src/routes/               écrans — mairie, pc, centre, impliqués, lot, bénévole, admin, api
src/vues/gabarit.js       gabarit commun (charte 2026)
public/                   styles, scripts, service worker, page hors connexion, mention d’information
scripts/                  création de l’administrateur, base de démonstration
test/                     scénario de référence et parcours HTTP complet
```

## Correspondance avec le cahier des charges

✅ réalisé · ◐ partiel · — non commencé (palier V2/V3)

| Bloc | Exigences V1 | Remarques |
|---|---|---|
| 7.1 Espace mairie | MAI-01 à MAI-10 ✅ · SUI-01 à SUI-06 ✅ | MAI-11 (document de demande écrite, V2) réalisé en avance. MAI-12 (intercommunalités, V3) — |
| 7.2 Mobilisation | MOB-01 à MOB-07 ✅ | Les SMS et appels vocaux sont **journalisés** tant qu’aucun fournisseur n’est branché (voir ci-dessous). MOB-08 à 10 — |
| 7.3 Lot | LOT-01 à LOT-07 ✅ | Contrôle au départ par malle ou par ligne, exclusion automatique des périmés et HS, inventaire contradictoire, liste de nettoyage, bon de réassort. LOT-08/09 — |
| 7.4 Centre | CEN-01 à CEN-06 ✅ | CEN-07/08 — |
| 7.5 Impliqués | ENR-01 à 06, 08 à 10 ✅ · FIC-01 à 07 ✅ · MVT-01 à 05, 07 ✅ · ACC-01 à 04 ✅ · PRO-01 à 04 ✅ · DEP-01 à 04, 07 ✅ · situations particulières V1 ✅ | ENR-07, ENR-11 (animaux : case « animal » seulement), MVT-06, ACC-05/06, DEP-05/06 — |
| 7.6 Clôture | CLO-01 à CLO-04 ✅ | CLO-05/06 — |
| 7.7 Administration | ADM-01 à ADM-04 ✅ | ADM-05 — |
| 8 Non fonctionnel | ◐ | 2FA, cloisonnement par commune, CSRF, en-têtes de sécurité, journal d’audit ✅. Chiffrement au repos et conformité RGAA à vérifier lors de l’audit. |

Règles structurantes vérifiées par les tests :

- le bouton **transmet une demande** ; l’acceptation exige le **contre-appel** de la mairie ;
- double confirmation (attestation + code à usage unique), refus tracés pour une personne non habilitée ou une convention expirée, détection du **double déclenchement** ;
- **escalade** automatique titulaire → suppléant → direction ;
- le **mode exercice** est signalé partout et n’engage pas le lot ;
- la mairie ne voit **jamais l’identité** des impliqués, seulement des effectifs et des états sans nom ;
- sortie d’un **mineur sans adulte de son foyer bloquée** ; mineur non accompagné signalé immédiatement ;
- **pointage général** : les absents sans sortie déclarée passent « non retrouvé » et déclenchent une alerte ;
- renseignement aux proches : présence confirmée **seulement avec l’accord** de la personne, jamais pour une présence confidentielle ;
- clôture impossible tant qu’un impliqué n’est pas régularisé et que la fiche de fermeture n’est pas terminée ;
- **effacement** des besoins particuliers et du registre des proches à la clôture, anonymisation des données nominatives à l’échéance paramétrée.

```bash
npm test     # 7 tests : scénario de référence (38 personnes, de nuit), robustesse, parcours HTTP de chaque profil
```

## Points ouverts avant mise en service

1. **Fournisseur SMS et appels vocaux** : la passerelle est prête (`src/services/socle.js`, fonction `notifier`) mais n’envoie rien en V1. Brancher par exemple l’API SMS d’OVHcloud, puis tester la délivrance en moins de 60 secondes. En attendant, l’astreinte téléphonique reste le canal principal.
2. **Fiches réflexes** : les trames fournies sont génériques ; les aligner mot pour mot sur le *Guide détaillé de gestion d’un hébergement d’urgence* (2025) depuis *Administration > Fiches réflexes*.
3. **Données personnelles** (section 9) : responsable de traitement, durée de conservation (30 jours par défaut, paramétrable), texte de la mention d’information (`public/mention-information.html`), analyse d’impact. La qualification des « besoins particuliers » (traitement, appareillage…) au regard des données de santé peut imposer un **hébergeur certifié HDS** : avis du DPO indispensable.
4. **Zeus** (point 4 de la section 14) : aucune liaison en V1. Les bénévoles, qualifications et disponibilités sont saisis dans l’outil.
5. **Exercice grandeur réelle** avec une commune pilote, mode dégradé compris, avant toute ouverture aux autres communes.

---

ASSDCA — Association de Sauvetage et de Secourisme Dieppe Côte d’Albâtre · 8 rue Léon Rogé, 76200 Dieppe · Agrément n° 76D-2014-03-ADSC · *Secourir · Aider · Protéger*
