// Parcours complet par HTTP : chaque profil, chaque page, contrôles d'accès et cloisonnement.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir } = require('../src/db');
const init = require('../src/donnees-initiales');
const { creerApp } = require('../src/app');
const { codeTotp } = require('../src/outils');

let serveur, base, db;
test.before(async () => {
  db = ouvrir(':memory:');
  init.initialiser(db); init.demonstration(db);
  serveur = creerApp({ db, demo: true }).listen(0);
  await new Promise((r) => serveur.once('listening', r));
  base = `http://127.0.0.1:${serveur.address().port}`;
});
test.after(() => serveur.close());

function client() {
  let cookie = '';
  const req = async (chemin, { method = 'GET', form, json } = {}) => {
    const headers = { cookie };
    let body;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(Object.entries(form).flatMap(([k, v]) => [].concat(v).map((x) => [k, x]))).toString(); }
    if (json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
    const r = await fetch(base + chemin, { method, headers, body, redirect: 'manual' });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { statut: r.status, lieu: r.headers.get('location'), texte: await r.text() };
  };
  return {
    req,
    get: (c) => req(c),
    post: (c, form = {}) => req(c, { method: 'POST', form }),
    async connexion(email) {
      const r1 = await req('/connexion', { method: 'POST', form: { email, mot_de_passe: init.MDP_DEMO } });
      assert.equal(r1.lieu, '/connexion/2fa', `connexion ${email}`);
      const u = db.get('SELECT totp_secret FROM utilisateurs WHERE email = ?', email);
      const r2 = await req('/connexion/2fa', { method: 'POST', form: { code: codeTotp(u.totp_secret) } });
      assert.equal(r2.statut, 302);
      return this;
    },
  };
}
const ok = (r, motif) => { assert.equal(r.statut, 200, `${motif} : statut ${r.statut} ${r.texte.slice(0, 200)}`); assert.ok(!/Erreur inattendue/.test(r.texte), motif); return r; };

test('parcours complet d’un déclenchement réel par les interfaces', async () => {
  // Accès anonyme refusé.
  const anon = client();
  assert.equal((await anon.get('/pc')).statut, 302);
  assert.equal((await anon.post('/connexion', { email: 'elu@demo.mairie', mot_de_passe: 'faux' })).statut, 401);

  // ---- Mairie : déclenchement ----
  const elu = await client().connexion('elu@demo.mairie');
  const tb = ok(await elu.get('/mairie'), 'tableau mairie');
  assert.match(tb.texte, /Déclencher l’ASSDCA/);
  assert.match(tb.texte, /18, le 15 ou le 112/);
  ok(await elu.get('/mairie/declencher'), 'formulaire');
  const recap = ok(await elu.post('/mairie/declencher', { etape: 'recapitulatif', exercice: '0', nature: 'Incendie d’immeuble', nb_personnes: '38', site_id: '1', contact_sur_place: 'Jo 06', duree_previsible: 'Une nuit', etat_pcs: 'Déclenché' }), 'récapitulatif');
  const code = /code envoyé : <strong>(\d{6})<\/strong>/.exec(recap.texte)[1];
  const mauvais = await elu.post('/mairie/declencher', { etape: 'confirmer', exercice: '0', nature: 'Incendie d’immeuble', nb_personnes: '38', attestation: '1', code: '000000' });
  assert.match(mauvais.texte, /invalide ou expiré/);
  const code2 = /code envoyé : <strong>(\d{6})<\/strong>/.exec(mauvais.texte)[1];
  assert.notEqual(code, code2);
  const env = await elu.post('/mairie/declencher', { etape: 'confirmer', exercice: '0', nature: 'Incendie d’immeuble', nb_personnes: '38', site_id: '1', contact_sur_place: 'Jo 06', attestation: '1', code: code2 });
  assert.equal(env.statut, 302);
  const id = /\/mairie\/demandes\/(\d+)/.exec(env.lieu)[1];
  ok(await elu.get(`/mairie/demandes/${id}`), 'suivi');
  ok(await elu.get(`/mairie/demandes/${id}/document`), 'document');

  // Cloisonnement : la mairie n'accède pas au poste de commandement.
  assert.equal((await elu.get(`/pc/${id}`)).statut, 403);
  assert.equal((await elu.get(`/pc/${id}/impliques`)).statut, 403);
  const autre = await client().connexion('maire@val.demo');
  assert.equal((await autre.get(`/mairie/demandes/${id}`)).statut, 403);

  // ---- Cadre d'astreinte ----
  const cadre = await client().connexion('astreinte@demo.assdca');
  ok(await cadre.get('/pc'), 'liste PC');
  ok(await cadre.get(`/pc/${id}`), 'synthèse');
  await cadre.post(`/pc/${id}/accuser`);
  await cadre.post(`/pc/${id}/accepter`, { effectif: '6' }); // refusé : pas de rappel
  assert.equal(db.get('SELECT statut FROM demandes WHERE id = ?', id).statut, 'prise_en_compte');
  await cadre.post(`/pc/${id}/rappel`, { compte_rendu: 'OK' });
  await cadre.post(`/pc/${id}/accepter`, { effectif: '6' });
  assert.equal(db.get('SELECT statut FROM demandes WHERE id = ?', id).statut, 'acceptee');
  await cadre.post(`/pc/${id}/mobiliser`, { qualifications: 'accueil' });
  ok(await cadre.get(`/pc/${id}/mobilisation`), 'mobilisation');
  const chef = db.get("SELECT id FROM utilisateurs WHERE email = 'chef@demo.assdca'").id;
  await cadre.post(`/pc/${id}/chef`, { chef_id: String(chef) });

  // Réponse d'un bénévole par lien SMS, sans connexion.
  for (const m of db.all('SELECT jeton FROM mobilisations WHERE demande_id = ?', id)) {
    ok(await anon.get(`/r/${m.jeton}`), 'page alerte');
    ok(await anon.post(`/r/${m.jeton}`, { reponse: 'disponible', heure_arrivee: '23:40' }), 'réponse');
  }
  assert.ok(db.get("SELECT COUNT(*) n FROM mobilisations WHERE reponse = 'disponible'").n >= 3);
  assert.equal((await anon.get('/r/jeton-inexistant')).statut, 404);

  // ---- Logistique : contrôle au départ ----
  const logi = await client().connexion('logistique@demo.assdca');
  ok(await logi.get('/lot'), 'inventaire');
  await logi.post(`/pc/${id}/lot/controle`, { type: 'depart' });
  const c = db.get("SELECT id FROM controles WHERE demande_id = ? AND type = 'depart'", id).id;
  ok(await logi.get(`/pc/${id}/lot`), 'contrôle');
  for (const code3 of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'INF', 'P1']) await logi.post(`/pc/${id}/lot/controle/${c}/malle`, { code: code3 });
  await logi.post(`/pc/${id}/lot/controle/${c}/valider`);
  assert.equal(db.get('SELECT statut FROM demandes WHERE id = ?', id).statut, 'engagee');
  assert.match((await elu.get('/mairie')).texte, /Engagé/);

  // ---- Chef : ouverture du centre ----
  const cd = await client().connexion('chef@demo.assdca');
  await cd.post(`/pc/${id}/centre/ouvrir`, { familles: '20', adultes: '20', calme: '10' });
  await cd.post(`/pc/${id}/centre/operationnel`);
  ok(await cd.get(`/pc/${id}/centre`), 'centre');
  ok(await cd.get(`/pc/${id}/fiches`), 'fiches');

  // ---- Accueil : enregistrements ----
  const acc = await client().connexion('accueil@demo.assdca');
  ok(await acc.get(`/pc/${id}/enregistrer`), 'enregistrer');
  ok(await acc.get(`/pc/${id}/enregistrer?mode=complet`), 'enregistrer complet');
  await acc.post(`/pc/${id}/enregistrer`, { bracelet: '501', nom: 'Dupont', prenom: '<script>alert(1)</script>', annee_naissance: '1980', information_remise: '1' });
  await acc.post(`/pc/${id}/enregistrer`, { bracelet: '502', nom: 'Dupont', prenom: 'Léa', annee_naissance: '2017', foyer_bracelet: '501', besoins: 'sans_porc' });
  await acc.post(`/pc/${id}/enregistrer`, { bracelet: '503', rapide: '1' });
  const liste = ok(await acc.get(`/pc/${id}/impliques`), 'liste');
  assert.ok(!liste.texte.includes('<script>alert(1)</script>'), 'les saisies sont échappées');
  assert.match(liste.texte, /Bracelet 503/);
  const i1 = db.get("SELECT id, foyer_id FROM impliques WHERE bracelet = '501'");
  ok(await acc.get(`/pc/${id}/impliques/${i1.id}`), 'fiche');
  assert.ok(db.get("SELECT COUNT(*) n FROM audit WHERE action = 'consultation_fiche'").n >= 1, 'consultation journalisée');
  await acc.post(`/pc/${id}/foyers/${i1.foyer_id}/couchages`);
  await acc.post(`/pc/${id}/impliques/${i1.id}/kit`);
  await acc.post(`/pc/${id}/requetes`, { objet: 'Chargeur de téléphone', bracelet: '501', categorie: 'materiel', urgent: '1' });
  ok(await acc.get(`/pc/${id}/demandes`), 'demandes');
  await acc.post(`/pc/${id}/proches`, { personne: 'Dupont Léa', demandeur: 'Tante', lien: 'tante', canal: 'Téléphone' });
  ok(await acc.get(`/pc/${id}/proches?resultat=message`), 'proches');
  ok(await acc.get(`/pc/${id}/evacuation`), 'évacuation');

  // ---- Contrôle des accès : mineur seul bloqué, données minimales ----
  const acces = await client().connexion('acces@demo.assdca');
  ok(await acces.get(`/pc/${id}/acces`), 'accès');
  await acces.post(`/pc/${id}/acces`, { bracelet: '502', sens: 'sortie', retour: '23:59' });
  assert.equal(db.get("SELECT statut FROM impliques WHERE bracelet = '502'").statut, 'present');
  assert.equal((await acces.get(`/pc/${id}/impliques/${i1.id}`)).statut, 403, 'le contrôle des accès ne voit pas les fiches');
  await acces.post(`/pc/${id}/pointage/lancer`);
  ok(await acces.get(`/pc/${id}/pointage`), 'pointage');

  // ---- Synchronisation hors connexion ----
  const s = await acc.req(`/api/sync/${id}`, { method: 'POST', json: { enregistrements: [{ uid_client: 'u-1', bracelet: '601', nom: 'Hors', prenom: 'Ligne' }, { uid_client: 'u-1', bracelet: '601' }, { uid_client: 'u-2', bracelet: '501' }] } });
  const rs = JSON.parse(s.texte).resultats;
  assert.equal(rs[0].ok, true); assert.equal(rs[1].deja, true); assert.equal(rs[2].ok, false);

  // ---- La mairie ne voit que des effectifs ----
  await cd.post(`/pc/${id}/point-situation`, { commentaire: 'RAS' });
  const vueMairie = ok(await elu.get(`/mairie/demandes/${id}`), 'suivi mairie');
  const pts = ok(await elu.get(`/mairie/demandes/${id}/points`), 'points mairie');
  for (const t of [vueMairie.texte, pts.texte]) assert.ok(!/Dupont|Léa|Hors/.test(t), 'aucun nom côté mairie');

  // ---- Messagerie et levée ----
  await elu.post(`/mairie/demandes/${id}/message`, { texte: 'Le gymnase ferme à 8 h' });
  ok(await cd.get(`/pc/${id}/messagerie`), 'messagerie');
  ok(await cd.get(`/pc/${id}/main-courante`), 'main courante');
  assert.equal((await cd.get(`/pc/${id}/main-courante/export`)).statut, 200);
  await elu.post(`/mairie/demandes/${id}/levee`);
  assert.equal(db.get('SELECT statut FROM demandes WHERE id = ?', id).statut, 'levee');
  ok(await cd.get(`/pc/${id}/cloture`), 'clôture');
  ok(await acc.get(`/pc/${id}/depart`), 'départs');
  const ids = db.all("SELECT id FROM impliques WHERE demande_id = ? AND statut IN ('present','enregistre','non_retrouve','sorti_temporairement') AND fusionne_dans IS NULL", id).map((x) => x.id).join(',');
  ok(await acc.get(`/pc/${id}/depart?ids=${ids}`), 'préparation départ');
  await acc.post(`/pc/${id}/depart`, { ids, solution: 'Retour au domicile', verifications: ['demandes', 'effets', 'materiel', 'mineurs'] });
  assert.equal(db.get("SELECT COUNT(*) n FROM impliques WHERE demande_id = ? AND statut = 'parti'", id).n, 4);
  ok(await cd.get(`/pc/${id}/bilan`), 'bilan');

  // ---- Autres espaces ----
  const benev = await client().connexion('benevole3@demo.assdca');
  ok(await benev.get('/benevole'), 'espace bénévole');
  assert.equal((await benev.get('/admin')).statut, 403);
  assert.equal((await benev.get(`/pc/${id}/impliques`)).statut, 403, 'un bénévole simple ne voit pas les impliqués');
  const admin = await client().connexion('admin@demo.assdca');
  for (const p of ['', '/acces', '/communes', '/utilisateurs', '/habilitations', '/astreinte', '/parametres', '/fiches', '/audit', '/envois']) ok(await admin.get(`/admin${p}`), `admin${p}`);
  const pref = await client().connexion('prefecture@demo.gouv');
  ok(await pref.get('/autorite'), 'autorité');
  const dgs = await client().connexion('maire@demo.mairie');
  ok(await dgs.get('/mairie/sites'), 'sites');
  ok(await dgs.get('/mairie/habilitations'), 'habilitations');
  ok(await dgs.get('/mairie/historique'), 'historique');
  await dgs.post('/mairie/habilitations', { nom: 'Nouvel Agent', qualite: 'Agent', email: 'nouvel@demo.mairie', telephone: '0600' });
  const hid = db.get("SELECT id FROM demandes_habilitation WHERE email = 'nouvel@demo.mairie'").id;
  const val = await admin.post(`/admin/habilitations/${hid}`, { decision: 'valider' });
  assert.match(val.lieu, /mdp=/);
  assert.equal(db.get("SELECT habilitation_validee FROM utilisateurs WHERE email = 'nouvel@demo.mairie'").habilitation_validee, 1);

  // Requête d'une autre origine refusée (CSRF).
  const csrf = await fetch(`${base}/mairie/demandes/${id}/message`, { method: 'POST', headers: { origin: 'https://exemple.org', 'content-type': 'application/x-www-form-urlencoded' }, body: 'texte=x', redirect: 'manual' });
  assert.equal(csrf.status, 403);
});
