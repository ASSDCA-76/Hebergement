// Enregistrement hors connexion (ENR-10) : file locale IndexedDB, synchronisation automatique au retour du réseau.
(function () {
  'use strict';
  var dispositif = new URLSearchParams(location.search).get('d');
  var BESOINS_DEFAUT = { pmr: 'Mobilité réduite', fauteuil: 'Fauteuil roulant', bebe: 'Nourrisson', sans_porc: 'Repas sans porc', vegetarien: 'Repas végétarien', interprete: 'Besoin d’interprète', animal: 'Animal de compagnie' };
  var base;

  function ouvrirBase() {
    return new Promise(function (ok, ko) {
      var r = indexedDB.open('assdca-hebergement', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('file', { keyPath: 'uid_client' }); };
      r.onsuccess = function () { ok(r.result); }; r.onerror = function () { ko(r.error); };
    });
  }
  function tx(mode) { return base.transaction('file', mode).objectStore('file'); }
  function tout() { return new Promise(function (ok) { var r = tx('readonly').getAll(); r.onsuccess = function () { ok(r.result.filter(function (x) { return x.dispositif === dispositif; })); }; }); }
  function mettre(o) { return new Promise(function (ok) { var r = tx('readwrite').put(o); r.onsuccess = ok; }); }
  function retirer(uid) { return new Promise(function (ok) { var r = tx('readwrite').delete(uid); r.onsuccess = ok; }); }
  function uid() { return (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)); }

  function reseau() {
    var el = document.getElementById('etat-reseau');
    el.textContent = navigator.onLine ? 'En ligne' : 'Hors connexion';
    el.className = 'badge ' + (navigator.onLine ? 'vert' : 'orange');
  }

  async function afficher() {
    var liste = await tout();
    document.getElementById('nb').textContent = liste.length;
    var ul = document.getElementById('file'); ul.innerHTML = '';
    liste.forEach(function (e) {
      var li = document.createElement('li');
      li.textContent = 'Bracelet ' + e.bracelet + ' — ' + ([e.nom, e.prenom].filter(Boolean).join(' ') || 'sans identité') + (e.erreur ? ' — ⚠ ' + e.erreur : '');
      if (e.erreur) li.className = 'alerte-texte';
      ul.appendChild(li);
    });
  }

  async function contexte() {
    var el = document.getElementById('contexte');
    try {
      var r = await fetch('/api/dispositif/' + dispositif + '/contexte', { credentials: 'same-origin' });
      if (!r.ok) throw new Error(r.status === 401 ? 'session' : 'erreur');
      var c = await r.json();
      localStorage.setItem('hu-contexte-' + dispositif, JSON.stringify(c));
      return c;
    } catch (e) {
      var c2 = localStorage.getItem('hu-contexte-' + dispositif);
      if (e.message === 'session') el.innerHTML = 'Session expirée : <a href="/connexion">reconnectez-vous</a> pour synchroniser. Vous pouvez continuer à enregistrer.';
      return c2 ? JSON.parse(c2) : { reference: 'Dispositif ' + dispositif, besoins: BESOINS_DEFAUT };
    }
  }

  async function synchroniser() {
    if (!navigator.onLine) return;
    var liste = await tout();
    if (!liste.length) return;
    try {
      var r = await fetch('/api/sync/' + dispositif, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enregistrements: liste }) });
      if (r.status === 401) { document.getElementById('contexte').innerHTML = 'Session expirée : <a href="/connexion">reconnectez-vous</a> pour synchroniser.'; return; }
      var j = await r.json();
      for (var k = 0; k < j.resultats.length; k++) {
        var x = j.resultats[k];
        if (x.ok) await retirer(x.uid_client);
        else { var e = liste.find(function (y) { return y.uid_client === x.uid_client; }); e.erreur = x.erreur; await mettre(e); }
      }
    } catch (e) { /* réseau instable : nouvel essai plus tard */ }
    afficher();
  }

  document.addEventListener('DOMContentLoaded', async function () {
    base = await ouvrirBase();
    reseau(); window.addEventListener('online', function () { reseau(); synchroniser(); }); window.addEventListener('offline', reseau);
    var c = await contexte();
    document.getElementById('contexte').textContent = (c.exercice ? '[EXERCICE] ' : '') + c.reference + ' — les fiches sont enregistrées sur cet appareil puis envoyées dès que le réseau revient.';
    var zone = document.getElementById('besoins');
    Object.keys(c.besoins).forEach(function (k) {
      var l = document.createElement('label'); l.className = 'case';
      l.innerHTML = '<input type="checkbox" name="besoins" value="' + k + '"> '; l.appendChild(document.createTextNode(c.besoins[k]));
      zone.appendChild(l);
    });
    document.getElementById('form').addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var f = ev.target; var d = new FormData(f);
      var e = { uid_client: uid(), dispositif: dispositif, horodatage_client: new Date().toISOString(), rapide: 1, besoins: d.getAll('besoins') };
      ['bracelet', 'nom', 'prenom', 'annee_naissance', 'mineur', 'foyer_bracelet', 'information_remise', 'accord_proches', 'presence_confidentielle'].forEach(function (k) { if (d.get(k)) e[k] = d.get(k); });
      var foyer = e.bracelet;
      await mettre(e); f.reset(); f.foyer_bracelet.placeholder = 'même foyer que la fiche précédente : ' + (e.foyer_bracelet || foyer); f.bracelet.focus();
      afficher(); synchroniser();
    });
    document.getElementById('synchroniser').onclick = synchroniser;
    afficher(); synchroniser(); setInterval(synchroniser, 30000);
  });
})();
