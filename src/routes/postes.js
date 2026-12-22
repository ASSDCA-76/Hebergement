// Postes de terrain : API des lanceurs (enrôlement, présence, ticket, réplication) et tableau des postes connectés.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { html, heure, dateHeure, iso } = require('../outils');
const { aRole, auditer } = require('../services/socle');
const postes = require('../services/postes');
const { exiger } = require('./acces');
const { ipLocale } = require('../acces-internet');

function dispositifActif(db) {
  return db.get("SELECT * FROM demandes WHERE statut IN ('acceptee','engagee','operationnelle','levee') ORDER BY exercice, id DESC LIMIT 1");
}
function pageDuPoste(db, type) {
  const d = dispositifActif(db);
  if (!d) return '/pc';
  return { accueil: `/pc/${d.id}/enregistrer`, secours: `/pc/${d.id}/poste-secours`, pc: `/pc/${d.id}/centre` }[type] || `/pc/${d.id}`;
}

// Avant l'authentification : appels des lanceurs, authentifiés par le jeton de la clé.
function avantAuth(app) {
  const db = app.locals.db;
  const essais = new Map();
  const ipDe = (req) => req.socket.remoteAddress && req.socket.remoteAddress.replace('::ffff:', '');
  const repondre = (fn) => (req, res) => {
    try { res.json(fn(req)); } catch (e) { res.status(e.statut || 403).json({ erreur: e.message }); }
  };

  app.post('/api/postes/enrolement', repondre((req) => {
    const ip = ipDe(req);
    const n = (essais.get(ip) || 0) + 1; essais.set(ip, n);
    if (n > 10) { const e = new Error('Trop de tentatives.'); e.statut = 429; throw e; }
    const r = postes.enroler(db, req.body.code, ip);
    essais.delete(ip);
    return r;
  }));
  app.post('/api/postes/presence', repondre((req) => {
    const p = postes.presence(db, req.body.jeton, ipDe(req));
    const d = dispositifActif(db);
    return { ok: true, nom: p.nom, type: p.type, dispositif: d ? d.reference : null };
  }));
  app.post('/api/postes/ticket', repondre((req) => ({ url: `/poste/entree?t=${postes.ticket(db, req.body.jeton, ipDe(req))}` })));

  app.get('/poste/entree', (req, res) => {
    const p = postes.consommerTicket(db, req.query.t);
    if (!p) return res.redirect('/connexion');
    const secure = req.secure ? '; Secure' : '';
    res.set('Set-Cookie', `hu_poste=${postes.signerPoste(db, p.id)}; Path=/; Max-Age=${3600 * 24 * 7}; HttpOnly; SameSite=Lax${secure}`);
    auditer(db, { action: 'poste_ouvert', cible: p.nom, ip: ipDe(req) });
    res.redirect('/connexion?suite=%2Fposte%2Faccueil');
  });

  // Copie de la base pour le poste de commandement de secours (clé de type « pc_secours » seulement).
  app.get('/api/replication', (req, res) => {
    let p;
    try { p = postes.presence(db, req.get('x-jeton-poste'), ipDe(req)); } catch (e) { return res.status(403).json({ erreur: e.message }); }
    if (p.type !== 'pc_secours') return res.status(403).json({ erreur: 'Clé non autorisée à recevoir la copie.' });
    const f = path.join(os.tmpdir(), `hu-replique-${process.pid}-${Date.now()}.db`);
    try {
      db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`);
      res.set('Content-Type', 'application/octet-stream').set('X-Copie-Le', iso());
      res.sendFile(f, () => fs.rm(f, { force: true }, () => {}));
    } catch (e) { fs.rm(f, { force: true }, () => {}); res.status(500).json({ erreur: 'Copie impossible.' }); }
  });
}

// Après l'authentification : arrivée sur la bonne page, tableau des postes connectés.
function apresAuth(app) {
  const db = app.locals.db;
  app.get('/poste/accueil', (req, res) => res.redirect(req.poste ? pageDuPoste(db, req.poste.type) : '/'));

  const cadres = exiger('admin', 'cadre_astreinte', 'chef_dispositif');
  app.get('/postes', cadres, (req, res) => {
    const liste = postes.liste(db);
    const code = req.query.code;
    const port = process.env.PORT || 8091;
    res.rendre({ titre: 'Postes connectés', u: req.u, actif: '/postes', corps: html`<h1>Postes du CARE</h1>
      <div class="message info">Adresse de ce poste de commandement sur le réseau local : <strong>http://${ipLocale()}:${port}</strong>. Les clés de poste le retrouvent toutes seules ; les téléphones du Wi-Fi du CARE peuvent utiliser cette adresse.</div>
      ${code ? html`<div class="message succes grand">Code d’enrôlement : <span style="font-size:1.6rem;letter-spacing:.2em">${code}</span><br><span class="petit">À saisir dans la fenêtre noire de la clé à enrôler. Valable 15 minutes, une seule fois.</span></div>` : ''}
      <section class="carte"><h2>Postes enrôlés</h2><table><thead><tr><th>Poste</th><th>Type</th><th>État</th><th>Dernier contact</th><th>Adresse</th><th></th></tr></thead><tbody>
      ${liste.map((p) => html`<tr class="${p.revoque ? 'barre' : ''}"><td><strong>${p.nom}</strong></td><td>${postes.TYPES_POSTE[p.type]}</td>
        <td>${p.revoque ? html`<span class="badge gris">Révoqué</span>` : p.enLigne ? html`<span class="badge vert">Connecté</span>` : html`<span class="badge orange">Hors ligne</span>`}</td>
        <td>${p.dernier_contact_le ? dateHeure(p.dernier_contact_le) : '—'}</td><td class="petit">${p.derniere_ip || ''}</td>
        <td>${!p.revoque ? html`<form method="post" action="/postes/${p.id}/revoquer" class="confirmer" data-confirmer="Révoquer la clé ${p.nom} ? Elle ne pourra plus se connecter."><button class="btn discret">Révoquer</button></form>` : ''}</td></tr>`)}
      </tbody></table>${!liste.length ? html`<p class="muted">Aucun poste enrôlé.</p>` : ''}</section>
      <section class="carte"><h2>Enrôler une nouvelle clé</h2>
        <form method="post" action="/postes/code" class="ligne"><select name="type" aria-label="Type">${Object.entries(postes.TYPES_POSTE).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select>
        <input name="nom" placeholder="Nom affiché (ex. Accueil 1)" aria-label="Nom"><button class="btn principal">Obtenir un code</button></form>
        <p class="petit muted">Sur le poste à enrôler : brancher la clé, lancer DEMARRER, choisir « 2 - Poste du CARE » (ou « 3 » pour le poste de commandement de secours), puis saisir le code.</p></section>` });
  });
  app.post('/postes/code', cadres, (req, res) => {
    const code = postes.creerCodeEnrolement(db, req.u, { type: req.body.type, nom: req.body.nom });
    res.redirect(`/postes?code=${code}`);
  });
  app.post('/postes/:pid/revoquer', cadres, (req, res) => { postes.revoquer(db, req.u, req.params.pid); res.redirect('/postes'); });
}

module.exports = { avantAuth, apresAuth, dispositifActif, pageDuPoste };
