// Accès depuis internet, sur le modèle de « regul » :
// - cloudflared ouvre une adresse https temporaire vers ce PC (aucun réglage de box) ;
// - l'adresse est annoncée, signée, sur ntfy.sh ;
// - la page fixe https://assdca-76.github.io/regul/hebergement.html?k=… retrouve le PC et y redirige.
// Maintien d'éveil du PC tant que le serveur tourne (Windows ; sur Mac : caffeinate dans le lanceur).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const PAGE_RELAIS = 'https://assdca-76.github.io/Hebergement/';
const ETAT = { etat: 'inactif', url: null, message: '', annonce: null };

function cles(db) {
  let sujet = db.param('relais_sujet'), secret = db.param('relais_secret');
  if (!sujet || !secret) {
    sujet = `assdca-hu-${crypto.randomBytes(9).toString('hex')}`;
    secret = crypto.randomBytes(18).toString('base64url');
    db.run('INSERT OR REPLACE INTO parametres (cle, valeur) VALUES (?,?)', 'relais_sujet', sujet);
    db.run('INSERT OR REPLACE INTO parametres (cle, valeur) VALUES (?,?)', 'relais_secret', secret);
  }
  return { sujet, secret };
}

function adresseFixe(db, chemin = '') {
  const { sujet, secret } = cles(db);
  return `${PAGE_RELAIS}?k=${sujet}.${secret}${chemin ? `&p=${encodeURIComponent(chemin)}` : ''}`;
}

function ipLocale() {
  for (const l of Object.values(os.networkInterfaces())) for (const i of l || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  return '127.0.0.1';
}

// Adresse à mettre dans les SMS et messages : l'adresse fixe si l'accès internet est actif.
function lienPublic(db, chemin) {
  if (process.env.URL_PUBLIQUE) return process.env.URL_PUBLIQUE.replace(/\/$/, '') + chemin;
  if (ETAT.url) return adresseFixe(db, chemin);
  return `http://${ipLocale()}:${process.env.PORT || 8091}${chemin}`;
}

async function annoncer(db) {
  if (!ETAT.url) return;
  const { sujet, secret } = cles(db);
  const sig = crypto.createHmac('sha256', secret).update(ETAT.url).digest('hex').slice(0, 16);
  try {
    const r = await fetch(`https://ntfy.sh/${encodeURIComponent(sujet)}`, { method: 'POST', body: `${ETAT.url}#${sig}`, signal: AbortSignal.timeout(10000) });
    ETAT.annonce = r.ok ? new Date().toISOString() : null;
  } catch { ETAT.annonce = null; }
}

function trouverCloudflared(base) {
  return [path.join(base, 'outils', 'cloudflared.exe'), path.join(base, 'outils', 'cloudflared')].find((f) => fs.existsSync(f));
}

function demarrer(db, { base, port }) {
  const exe = trouverCloudflared(base);
  if (!exe) { Object.assign(ETAT, { etat: 'absent', message: 'Outil d’accès internet absent : relancez le lanceur avec une connexion internet. Accès limité au réseau local.' }); return; }
  let proc = null;
  const lancer = () => {
    Object.assign(ETAT, { etat: 'connexion', url: null, message: 'Connexion en cours…' });
    proc = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { windowsHide: true });
    const lire = (buf) => {
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(buf.toString());
      if (m && ETAT.url !== m[0]) {
        Object.assign(ETAT, { etat: 'actif', url: m[0], message: '' });
        console.log(`\n  ACCES INTERNET ACTIF.\n  Adresse fixe a donner aux mairies et aux benevoles :\n  ${adresseFixe(db)}\n`);
        annoncer(db);
      }
    };
    proc.stdout.on('data', lire); proc.stderr.on('data', lire);
    proc.on('error', () => Object.assign(ETAT, { etat: 'absent', message: 'Impossible de lancer l’accès internet.' }));
    proc.on('exit', () => {
      proc = null;
      Object.assign(ETAT, { etat: 'coupe', url: null, message: 'Accès internet interrompu, nouvelle tentative…' });
      setTimeout(lancer, 8000);
    });
  };
  lancer();
  // L'annonce est renouvelée régulièrement (la page fixe lit les 72 dernières heures).
  setInterval(() => annoncer(db), 30 * 60000).unref();
  const arreter = () => { if (proc) { proc.removeAllListeners('exit'); proc.kill(); } };
  process.on('exit', arreter);
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { arreter(); process.exit(0); });
}

// Windows : empêche la mise en veille tant que le serveur tourne.
function maintenirEveil() {
  if (process.platform !== 'win32') return;
  const ps = spawn('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
    "$s='[DllImport(\"kernel32.dll\")]public static extern uint SetThreadExecutionState(uint e);';"
    + "$t=Add-Type -MemberDefinition $s -Name E -Namespace W -PassThru;"
    + 'while($true){[void]$t::SetThreadExecutionState(2147483649);Start-Sleep 50}'], { windowsHide: true, stdio: 'ignore' });
  ps.on('error', () => {});
  process.on('exit', () => ps.kill());
}

module.exports = { ETAT, PAGE_RELAIS, cles, adresseFixe, lienPublic, ipLocale, demarrer, maintenirEveil, annoncer };
