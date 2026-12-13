// Comportements d'interface : temps réel, confirmations, chronomètres, lecture de bracelets, téléversements.
(function () {
  'use strict';

  // Temps réel : actualisation dès qu'un événement concerne le dispositif affiché, sauf saisie en cours.
  var live = document.body.getAttribute('data-live');
  if (live !== null && window.EventSource) {
    var saisie = false;
    document.addEventListener('input', function () { saisie = true; });
    var es = new EventSource('/evenements/' + live);
    var attente = null;
    es.onmessage = function () {
      if (attente) return;
      attente = setTimeout(function () {
        attente = null;
        var actif = document.activeElement;
        var occupe = saisie || (actif && /INPUT|TEXTAREA|SELECT/.test(actif.tagName) && actif.value);
        if (occupe) document.getElementById('maj').hidden = false;
        else location.reload();
      }, 800);
    };
  }

  // Confirmations avant les actions lourdes (levée, clôture de pointage…).
  document.querySelectorAll('form.confirmer').forEach(function (f) {
    f.addEventListener('submit', function (e) { if (!window.confirm(f.getAttribute('data-confirmer') || 'Confirmer ?')) e.preventDefault(); });
  });

  // Chronomètres depuis la transmission d'une demande.
  function chrono() {
    document.querySelectorAll('[data-depuis]').forEach(function (el) {
      var s = Math.max(0, Math.floor((Date.now() - new Date(el.getAttribute('data-depuis'))) / 1000));
      el.textContent = Math.floor(s / 60) + ' min ' + String(s % 60).padStart(2, '0') + ' s';
    });
  }
  chrono(); setInterval(chrono, 1000);

  // Lecture d'un bracelet ou d'un code de malle avec l'appareil photo (BarcodeDetector), sinon saisie manuelle.
  document.querySelectorAll('[data-scanner]').forEach(function (b) {
    var champ = b.parentElement.querySelector('[data-scan]') || b.closest('form').querySelector('[data-scan]');
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices) { b.title = 'Lecture non disponible sur cet appareil : saisir le numéro'; b.disabled = true; return; }
    b.addEventListener('click', async function () {
      var cadre = document.createElement('div'); cadre.className = 'scanner';
      cadre.innerHTML = '<video playsinline muted></video><button type="button" class="btn">Annuler</button>';
      document.body.appendChild(cadre);
      var video = cadre.querySelector('video'); var flux; var fini = false;
      function fermer() { fini = true; if (flux) flux.getTracks().forEach(function (t) { t.stop(); }); cadre.remove(); }
      cadre.querySelector('button').onclick = fermer;
      try {
        flux = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        video.srcObject = flux; await video.play();
        var det = new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'data_matrix'] });
        (async function boucle() {
          if (fini) return;
          var codes = await det.detect(video).catch(function () { return []; });
          if (codes.length) { champ.value = codes[0].rawValue; fermer(); champ.focus(); if (navigator.vibrate) navigator.vibrate(80); return; }
          requestAnimationFrame(boucle);
        })();
      } catch (e) { fermer(); alert('Caméra indisponible : saisissez le numéro.'); }
    });
  });

  // Téléversement de plans, photos et conventions (envoyés en base64, 5 Mo au plus).
  document.querySelectorAll('.televersement').forEach(function (z) {
    var input = z.querySelector('input[type=file]');
    var url = z.getAttribute('data-url') || '/mairie/sites/' + z.getAttribute('data-site') + '/fichier';
    input.addEventListener('change', function () {
      var f = input.files[0]; if (!f) return;
      if (f.size > 5 * 1024 * 1024) { alert('Fichier trop volumineux (5 Mo au plus).'); return; }
      var lecteur = new FileReader();
      lecteur.onload = function () {
        fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ nom: f.name, type: f.type, donnees: String(lecteur.result).split(',')[1] }) })
          .then(function (r) { return r.json(); }).then(function (j) { if (j.ok) location.reload(); else alert(j.erreur || 'Échec'); });
      };
      lecteur.readAsDataURL(f);
    });
  });

  // Menu du CARE : lien de la page affichée en surbrillance ; menu replié sur téléphone.
  var menu = document.querySelector('.menu-care');
  if (menu) {
    var ici = location.pathname + location.hash, meilleur = null;
    menu.querySelectorAll('.rubrique a').forEach(function (a) {
      var h = a.getAttribute('href');
      if (h === ici || (!meilleur && h === location.pathname)) meilleur = a;
    });
    if (meilleur) { meilleur.classList.add('actif'); meilleur.closest('details').open = true; }
    if (window.innerWidth <= 640) menu.querySelector('.menu-repli').open = false;
  }

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});
})();
