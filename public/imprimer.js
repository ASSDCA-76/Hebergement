// Ajoute un bouton « Imprimer » aux documents imprimables (CSP : pas de script en ligne).
(function () {
  var b = document.createElement('button');
  b.className = 'btn principal'; b.textContent = 'Imprimer';
  b.style.cssText = 'position:fixed;top:1rem;right:1rem';
  b.onclick = function () { window.print(); };
  document.body.appendChild(b);
})();
