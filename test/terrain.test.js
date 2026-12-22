// Postes de terrain : enrôlement, ticket, révocation, copie pour le poste de commandement de secours, poste de secours.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir } = require('../src/db');
const init = require('../src/donnees-initiales');
const { creerApp } = require('../src/app');
const postes = require('../src/services/postes');
const t = require('../scripts/terrain');
const { codeTotp } = require('../src/outils');

let srv, base, db;
test.before(async () => {
  db = ouvrir(':memory:'); init.initialiser(db); init.demonstration(db);
  srv = creerApp({ db, demo: false }).listen(0);
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => srv.close());
const admin = () => db.get("SELECT * FROM utilisateurs WHERE email = 'admin@demo.assdca'");

test('enrôlement d’une clé, ticket à usage unique, révocation', async () => {
  const code = postes.creerCodeEnrolement(db, admin(), { type: 'accueil', nom: 'Accueil 1' });
  await assert.rejects(t.appel(base, '/api/postes/enrolement', { code: '000000' }), /invalide/);
  const p = await t.appel(base, '/api/postes/enrolement', { code });
  assert.equal(p.type, 'accueil');
  await assert.rejects(t.appel(base, '/api/postes/enrolement', { code }), /invalide/, 'un code ne sert qu’une fois');
  assert.equal((await t.appel(base, '/api/postes/presence', {}, p.jeton)).nom, 'Accueil 1');
  const { url } = await t.appel(base, '/api/postes/ticket', {}, p.jeton);
  const r1 = await fetch(base + url, { redirect: 'manual' });
  assert.match(r1.headers.get('set-cookie'), /hu_poste=/);
  const r2 = await fetch(base + url, { redirect: 'manual' });
  assert.equal(r2.headers.get('set-cookie'), null, 'ticket déjà utilisé');
  assert.equal(await t.joignable(base), base);
  postes.revoquer(db, admin(), p.id);
  await assert.rejects(t.appel(base, '/api/postes/presence', {}, p.jeton), /révoquée/);
});

test('copie de la base réservée au poste de commandement de secours', async () => {
  const pAcc = postes.enroler(db, postes.creerCodeEnrolement(db, admin(), { type: 'accueil' }));
  const pSec = postes.enroler(db, postes.creerCodeEnrolement(db, admin(), { type: 'pc_secours' }));
  assert.equal((await fetch(`${base}/api/replication`, { headers: { 'X-Jeton-Poste': pAcc.jeton } })).status, 403);
  assert.equal((await fetch(`${base}/api/replication`)).status, 403);
  const r = await fetch(`${base}/api/replication`, { headers: { 'X-Jeton-Poste': pSec.jeton } });
  assert.equal(r.status, 200);
  const buf = Buffer.from(await r.arrayBuffer());
  assert.equal(buf.subarray(0, 15).toString(), 'SQLite format 3');
});

test('poste de secours : prise en charge, retour, transfert', async () => {
  const dem = require('../src/services/demandes'); const imp = require('../src/services/impliques');
  const u = (e) => db.get('SELECT * FROM utilisateurs WHERE email = ?', e);
  const c = dem.envoyerCodeConfirmation(db, u('elu@demo.mairie'));
  const d = dem.creerDemande(db, u('elu@demo.mairie'), { nature: 'Inondation', nb_personnes: 5, attestation: '1' }, { code: c });
  const i = imp.enregistrer(db, u('accueil@demo.assdca'), d.id, { bracelet: '900', nom: 'Test' }).implique;
  db.run("UPDATE utilisateurs SET roles = '[\"poste_secours\"]' WHERE email = 'benevole2@demo.assdca'");
  const cookie = await connexion('benevole2@demo.assdca');
  const post = (p, f) => fetch(base + p, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(f), redirect: 'manual' });
  assert.equal((await fetch(`${base}/pc/${d.id}/poste-secours`, { headers: { cookie } })).status, 200);
  assert.equal((await fetch(`${base}/pc/${d.id}/impliques`, { headers: { cookie } })).status, 403, 'le poste de secours ne voit pas la liste complète');
  await post(`/pc/${d.id}/poste-secours/arrivee`, { bracelet: '900' });
  assert.ok(db.get('SELECT au_poste_secours FROM impliques WHERE id = ?', i.id).au_poste_secours);
  await post(`/pc/${d.id}/poste-secours/${i.id}/transfert`, { destination: 'CH Dieppe', vecteur: 'VSAV' });
  const x = db.get('SELECT * FROM impliques WHERE id = ?', i.id);
  assert.equal(x.statut, 'oriente'); assert.match(x.orientation_destination, /CH Dieppe/);
});

async function connexion(email) {
  let cookie = '';
  const r1 = await fetch(`${base}/connexion`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, mot_de_passe: init.MDP_DEMO }), redirect: 'manual' });
  cookie = r1.headers.get('set-cookie').split(';')[0];
  const s = db.get('SELECT totp_secret FROM utilisateurs WHERE email = ?', email).totp_secret;
  await fetch(`${base}/connexion/2fa`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: codeTotp(s) }), redirect: 'manual' });
  return cookie;
}
