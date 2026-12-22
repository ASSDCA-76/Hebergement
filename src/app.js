// Application web : sécurité, sessions, authentification à deux facteurs, routage.
'use strict';
const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const { iso, ajouterMinutes, maintenant, jeton, verifierMotDePasse, verifierTotp, codeTotp, nouveauSecretTotp, html, json } = require('./outils');
const { aRole, auditer, bus, ROLES_MAIRIE } = require('./services/socle');
const { ErreurMetier } = require('./services/demandes');
const { page, definirBase } = require('./vues/gabarit');

const DUREE_SESSION_H = 12;

function creerApp({ db, demo = false }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.locals.db = db;
  app.locals.demo = demo;
  definirBase(db);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(self), geolocation=()',
    });
    next();
  });
  app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
  app.get('/sw.js', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'sw.js'), { headers: { 'Service-Worker-Allowed': '/' } }));
  app.get('/manifest.webmanifest', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'manifest.webmanifest')));
  app.use(express.urlencoded({ extended: true, limit: '200kb' }));
  app.use(express.json({ limit: '8mb' }));

  // Protection CSRF : tout envoi doit provenir de la même origine.
  app.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    const origine = req.get('origin') || req.get('referer');
    if (origine) {
      try { const h = new URL(origine).host; if (h !== req.get('host') && h !== req.get('x-forwarded-host')) return res.status(403).send('Origine refusée'); }
      catch { return res.status(403).send('Origine refusée'); }
    }
    next();
  });

  // Sessions stockées en base, cookie HttpOnly.
  const flashs = new Map();
  app.use((req, res, next) => {
    const sid = lireCookie(req, 'hu_session');
    req.session = null; req.u = null;
    if (sid) {
      const s = db.get('SELECT * FROM sessions WHERE id = ? AND expire_le > ?', sid, iso());
      if (s) {
        req.session = s;
        const u = db.get('SELECT * FROM utilisateurs WHERE id = ? AND actif = 1', s.utilisateur_id);
        if (u && s.deux_facteurs_ok) req.u = u;
        req.uPartiel = u;
      }
    }
    req.poste = require('./services/postes').lirePoste(db, lireCookie(req, 'hu_poste'));
    req.flash = (texte, type = 'erreur') => { if (req.session) flashs.set(req.session.id, { texte, type }); };
    res.locals.alerte = req.session ? flashs.get(req.session.id) : null;
    if (req.session) flashs.delete(req.session.id);
    res.rendre = (opts) => res.send(String(page({ u: req.u, alerte: res.locals.alerte, poste: req.poste, ...opts })));
    req.ip2 = req.ip;
    next();
  });

  // ---------- Authentification ----------
  const tentatives = new Map();
  const suite = (req) => (req.query.suite && /^\/(?![\/\\])/.test(String(req.query.suite)) ? `?suite=${encodeURIComponent(String(req.query.suite))}` : '');
  app.get('/connexion', (req, res) => (aucunCompte() ? res.redirect('/installation') : res.rendre({ titre: 'Connexion', corps: formConnexion(demo, null, suite(req)) })));
  app.post('/connexion', (req, res) => {
    const cle = `${req.ip}|${String(req.body.email).toLowerCase()}`;
    const t = tentatives.get(cle) || { n: 0, jusqua: 0 };
    if (t.jusqua > Date.now()) return res.status(429).send(String(page({ titre: 'Connexion', corps: formConnexion(demo, 'Trop de tentatives. Réessayez dans quelques minutes.') })));
    const u = db.get('SELECT * FROM utilisateurs WHERE email = ? AND actif = 1', String(req.body.email || '').trim());
    if (!u || !verifierMotDePasse(String(req.body.mot_de_passe || ''), u.mot_de_passe)) {
      t.n++; if (t.n >= 5) { t.jusqua = Date.now() + 5 * 60000; t.n = 0; }
      tentatives.set(cle, t);
      auditer(db, { action: 'connexion_echec', details: { email: req.body.email }, ip: req.ip });
      return res.status(401).send(String(page({ titre: 'Connexion', corps: formConnexion(demo, 'Identifiants incorrects.') })));
    }
    tentatives.delete(cle);
    const sid = jeton(32);
    db.run('INSERT INTO sessions (id, utilisateur_id, expire_le) VALUES (?,?,?)', sid, u.id, iso(ajouterMinutes(maintenant(), DUREE_SESSION_H * 60)));
    poserCookie(req, res, sid);
    res.redirect(`/connexion/2fa${suite(req)}`);
  });

  app.get('/connexion/2fa', async (req, res) => {
    const u = req.uPartiel;
    if (!u) return res.redirect('/connexion');
    if (!u.totp_secret) { db.run('UPDATE utilisateurs SET totp_secret = ? WHERE id = ?', nouveauSecretTotp(), u.id); u.totp_secret = db.get('SELECT totp_secret FROM utilisateurs WHERE id = ?', u.id).totp_secret; }
    let enrolement = null;
    if (!u.totp_actif) {
      const uri = `otpauth://totp/ASSDCA%20H%C3%A9bergement:${encodeURIComponent(u.email)}?secret=${u.totp_secret}&issuer=ASSDCA`;
      enrolement = { qr: await QRCode.toDataURL(uri, { margin: 1, width: 200 }), secret: u.totp_secret };
    }
    res.rendre({ titre: 'Vérification en deux étapes', corps: form2fa(enrolement, demo ? codeTotp(u.totp_secret) : null) });
  });
  app.post('/connexion/2fa', (req, res) => {
    const u = req.uPartiel;
    if (!u) return res.redirect('/connexion');
    if (!verifierTotp(u.totp_secret, req.body.code)) {
      auditer(db, { utilisateurId: u.id, action: '2fa_echec', ip: req.ip });
      req.flash('Code incorrect.');
      return res.redirect(`/connexion/2fa${suite(req)}`);
    }
    db.run('UPDATE sessions SET deux_facteurs_ok = 1 WHERE id = ?', req.session.id);
    if (!u.totp_actif) db.run('UPDATE utilisateurs SET totp_actif = 1 WHERE id = ?', u.id);
    auditer(db, { utilisateurId: u.id, action: 'connexion', ip: req.ip });
    res.redirect(req.query.suite && /^\/(?![\/\\])/.test(String(req.query.suite)) ? String(req.query.suite) : '/');
  });
  app.post('/deconnexion', (req, res) => {
    if (req.session) db.run('DELETE FROM sessions WHERE id = ?', req.session.id);
    res.set('Set-Cookie', 'hu_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
    res.redirect('/connexion');
  });

  // Joignabilité pour la page à adresse fixe (GitHub) qui retrouve ce PC.
  app.get('/api/statut', (req, res) => { res.set('Access-Control-Allow-Origin', '*').json({ actif: true, application: 'assdca-hebergement' }); });

  // Première utilisation : création du compte administrateur, uniquement depuis ce PC.
  const depuisCePC = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && !req.get('cf-connecting-ip') && !req.get('x-forwarded-for') && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.get('host') || '');
  const aucunCompte = () => !db.get('SELECT COUNT(*) n FROM utilisateurs').n;
  app.get('/installation', (req, res) => {
    if (!aucunCompte()) return res.redirect('/connexion');
    if (!depuisCePC(req)) return res.status(403).send(String(page({ titre: 'Installation', corps: html`<section class="carte etroite"><h1>Installation</h1><p>La création du premier compte se fait sur le PC serveur, à l’adresse http://localhost.</p></section>` })));
    res.rendre({ titre: 'Installation', corps: html`<section class="carte etroite"><h1>Première utilisation</h1>
      <p>Créez le compte administrateur de l’ASSDCA. Vous pourrez ensuite créer les autres comptes (cadres, bénévoles, mairies) dans Administration.</p>
      <form method="post" class="pile"><label>Nom et prénom<input name="nom" required></label><label>Adresse électronique<input type="email" name="email" required></label>
      <label>Téléphone mobile<input name="telephone"></label>
      <label>Mot de passe (10 caractères au moins)<input type="password" name="mdp" minlength="10" required></label>
      <button class="btn principal">Créer le compte</button></form></section>` });
  });
  app.post('/installation', (req, res) => {
    if (!aucunCompte() || !depuisCePC(req)) return res.redirect('/connexion');
    const b = req.body;
    if (!b.nom || !b.email || String(b.mdp || '').length < 10) return res.redirect('/installation');
    const id = require('./donnees-initiales').creerAdministrateur(db, b.email.trim(), b.nom.trim(), b.mdp);
    if (b.telephone) db.run('UPDATE utilisateurs SET telephone = ? WHERE id = ?', b.telephone, id);
    auditer(db, { utilisateurId: id, action: 'installation', ip: req.ip });
    res.redirect('/connexion');
  });

  // Réponse d'un bénévole à l'alerte depuis le lien SMS : un geste, sans connexion (MOB-06).
  require('./routes/reponse')(app);
  require('./routes/postes').avantAuth(app);

  // Tout le reste exige une session authentifiée à deux facteurs.
  app.use((req, res, next) => {
    if (req.u) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ erreur: 'Session expirée' });
    res.redirect(`/connexion${req.originalUrl && req.originalUrl !== '/' ? `?suite=${encodeURIComponent(req.originalUrl)}` : ''}`);
  });

  app.get('/', (req, res) => {
    const u = req.u;
    if (aRole(u, ...ROLES_MAIRIE)) return res.redirect('/mairie');
    if (aRole(u, 'autorite')) return res.redirect('/autorite');
    if (aRole(u, 'cadre_astreinte', 'chef_dispositif', 'admin', 'resp_accueil', 'benevole_accueil', 'controle_acces', 'logistique')) return res.redirect('/pc');
    res.redirect('/benevole');
  });

  // Flux temps réel (Server-Sent Events).
  app.get('/evenements/:id', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const id = Number(req.params.id);
    const f = (e) => { if (!id || e.demandeId === id) res.write(`data: ${JSON.stringify(e)}\n\n`); };
    bus.on('evenement', f);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { bus.off('evenement', f); clearInterval(ping); });
  });

  require('./routes/postes').apresAuth(app);
  require('./routes/mairie')(app);
  require('./routes/pc')(app);
  require('./routes/centre')(app);
  require('./routes/impliques')(app);
  require('./routes/lot')(app);
  require('./routes/poste-secours')(app);
  require('./routes/benevole')(app);
  require('./routes/admin')(app);
  require('./routes/api')(app);

  app.use((req, res) => res.status(404).rendre({ titre: 'Page introuvable', corps: html`<h1>Page introuvable</h1><p><a href="/">Retour à l’accueil</a></p>` }));
  // Erreurs métier : message à l'utilisateur et retour au formulaire.
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err instanceof ErreurMetier || err.statut === 403) {
      if (req.path.startsWith('/api/')) return res.status(err.statut || 400).json({ erreur: err.message });
      if (req.method === 'POST') { req.flash(err.message); return res.redirect(req.get('referer') || '/'); }
      return res.status(err.statut || 400).rendre({ titre: 'Action impossible', corps: html`<h1>Action impossible</h1><p>${err.message}</p><p><a href="/">Retour</a></p>` });
    }
    console.error(err);
    res.status(500).rendre({ titre: 'Erreur', corps: html`<h1>Erreur inattendue</h1><p>L’incident a été journalisé. En cas d’urgence, utilisez le numéro d’astreinte.</p>` });
  });
  return app;
}

function lireCookie(req, nom) {
  const c = req.get('cookie'); if (!c) return null;
  for (const part of c.split(';')) { const [k, ...v] = part.trim().split('='); if (k === nom) return decodeURIComponent(v.join('=')); }
  return null;
}
function poserCookie(req, res, sid) {
  const secure = process.env.COOKIE_SECURE === '1' || req.secure ? '; Secure' : '';
  res.set('Set-Cookie', `hu_session=${sid}; Path=/; Max-Age=${DUREE_SESSION_H * 3600}; HttpOnly; SameSite=Lax${secure}`);
}

function formConnexion(demo, erreur, suite = '') {
  return html`<section class="carte etroite"><h1>Connexion</h1>
  ${erreur ? html`<div class="message erreur">${erreur}</div>` : ''}
  <form method="post" action="/connexion${suite}" class="pile">
    <label>Adresse électronique<input type="email" name="email" required autocomplete="username" autofocus></label>
    <label>Mot de passe<input type="password" name="mot_de_passe" required autocomplete="current-password"></label>
    <button class="btn principal">Se connecter</button>
  </form>
  <p class="muted petit">Accès réservé aux communes conventionnées et aux membres de l’ASSDCA. En cas d’urgence vitale : 18, 15 ou 112.</p>
  ${demo ? html`<details class="demo"><summary>Comptes de démonstration (données fictives)</summary>
    <p>Mot de passe commun : <code>Demo-2026!</code> — le code à deux facteurs est affiché à l’écran en mode démonstration.</p>
    <ul><li><code>elu@demo.mairie</code> — élu d’astreinte (déclencheur)</li><li><code>maire@demo.mairie</code> — maire (déclencheur et gestionnaire)</li>
    <li><code>astreinte@demo.assdca</code> — cadre d’astreinte</li><li><code>chef@demo.assdca</code> — chef de dispositif</li>
    <li><code>logistique@demo.assdca</code> — responsable logistique</li><li><code>accueil@demo.assdca</code> — responsable accueil</li>
    <li><code>acces@demo.assdca</code> — contrôle des accès</li><li><code>benevole3@demo.assdca</code> — bénévole</li>
    <li><code>admin@demo.assdca</code> — administrateur</li><li><code>prefecture@demo.gouv</code> — lecture autorité</li></ul></details>` : ''}
  </section>`;
}

function form2fa(enrolement, codeDemo) {
  return html`<section class="carte etroite"><h1>Vérification en deux étapes</h1>
  ${enrolement ? html`<p>Première connexion : scannez ce code avec une application d’authentification (Google Authenticator, Microsoft Authenticator, FreeOTP…).</p>
    <p class="centre"><img src="${enrolement.qr}" alt="QR code d’enrôlement" width="200" height="200"></p>
    <p class="petit muted">Clé manuelle : <code>${enrolement.secret}</code></p>` : html`<p>Saisissez le code à 6 chiffres affiché par votre application d’authentification.</p>`}
  ${codeDemo ? html`<div class="message info">Mode démonstration — code actuel : <strong>${codeDemo}</strong></div>` : ''}
  <form method="post" class="pile"><label>Code<input name="code" inputmode="numeric" pattern="[0-9 ]{6,7}" maxlength="7" required autofocus autocomplete="one-time-code"></label>
  <button class="btn principal">Valider</button></form></section>`;
}

module.exports = { creerApp };
