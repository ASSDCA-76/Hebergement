// Outils transverses : horodatage, sécurité, journalisation, notifications, temps réel.
'use strict';
const crypto = require('node:crypto');

// ---------- Temps ----------
// L'horloge est injectable pour les tests (scénarios sur plusieurs heures).
let decalageMs = 0;
const maintenant = () => new Date(Date.now() + decalageMs);
const iso = (d = maintenant()) => d.toISOString();
const avancerHorloge = (ms) => { decalageMs += ms; };
const ajouterMinutes = (date, min) => new Date(new Date(date).getTime() + min * 60000);
const minutesDepuis = (dateIso) => (maintenant() - new Date(dateIso)) / 60000;

function heure(isoTxt) {
  if (!isoTxt) return '—';
  return new Date(isoTxt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
}
function dateHeure(isoTxt) {
  if (!isoTxt) return '—';
  return new Date(isoTxt).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
}
function date(isoTxt) {
  if (!isoTxt) return '—';
  return new Date(isoTxt).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
}

// ---------- Mots de passe (scrypt) ----------
function hacherMotDePasse(mdp) {
  const sel = crypto.randomBytes(16);
  const h = crypto.scryptSync(mdp, sel, 64);
  return `scrypt$${sel.toString('hex')}$${h.toString('hex')}`;
}
function verifierMotDePasse(mdp, stocke) {
  const [algo, selHex, hHex] = String(stocke).split('$');
  if (algo !== 'scrypt') return false;
  const h = crypto.scryptSync(mdp, Buffer.from(selHex, 'hex'), 64);
  return crypto.timingSafeEqual(h, Buffer.from(hHex, 'hex'));
}

// ---------- TOTP (RFC 6238) pour l'authentification à deux facteurs ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encoder(buf) {
  let bits = 0, val = 0, out = '';
  for (const o of buf) {
    val = (val << 8) | o; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function base32Decoder(txt) {
  let bits = 0, val = 0; const out = [];
  for (const c of txt.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(c); if (i < 0) continue;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
const nouveauSecretTotp = () => base32Encoder(crypto.randomBytes(20));
function codeTotp(secret, t = maintenant().getTime()) {
  const compteur = Math.floor(t / 1000 / 30);
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(compteur));
  const hmac = crypto.createHmac('sha1', base32Decoder(secret)).update(buf).digest();
  const o = hmac[hmac.length - 1] & 15;
  const n = (hmac.readUInt32BE(o) & 0x7fffffff) % 1e6;
  return String(n).padStart(6, '0');
}
function verifierTotp(secret, code) {
  const c = String(code || '').replace(/\s/g, '');
  const t = maintenant().getTime();
  return [-30000, 0, 30000].some((d) => codeTotp(secret, t + d) === c);
}

const jeton = (octets = 24) => crypto.randomBytes(octets).toString('base64url');
const codeNumerique = (n = 6) => String(crypto.randomInt(0, 10 ** n)).padStart(n, '0');
const hacherCode = (c) => crypto.createHash('sha256').update(String(c)).digest('hex');

// ---------- HTML ----------
const ECH = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const echapper = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ECH[c]);
class Brut { constructor(s) { this.s = s; } toString() { return this.s; } }
const brut = (s) => new Brut(s);
function valeur(v) {
  if (v instanceof Brut) return v.s;
  if (Array.isArray(v)) return v.map(valeur).join('');
  if (v === null || v === undefined || v === false) return '';
  return echapper(v);
}
// Gabarit HTML : toute interpolation est échappée, sauf brut(...) ou un autre html``.
function html(chaines, ...vals) {
  let out = chaines[0];
  vals.forEach((v, i) => { out += valeur(v) + chaines[i + 1]; });
  return new Brut(out);
}

const json = (txt, defaut = []) => { try { return JSON.parse(txt); } catch { return defaut; } };

module.exports = {
  maintenant, iso, avancerHorloge, ajouterMinutes, minutesDepuis, heure, dateHeure, date,
  hacherMotDePasse, verifierMotDePasse, nouveauSecretTotp, codeTotp, verifierTotp,
  jeton, codeNumerique, hacherCode, echapper, brut, html, json,
};
