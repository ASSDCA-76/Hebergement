#!/bin/bash
# ASSDCA - Hebergement d'urgence (Mac). Double-clic ; la premiere fois : clic droit > Ouvrir.
DOSSIER="$(cd "$(dirname "$0")" && pwd)"
cd "$DOSSIER" || exit 1
# Role de la cle : reconnu automatiquement apres la premiere utilisation.
MODE=""
[ -f "$DOSSIER/data/poste.json" ] && MODE=poste
[ -f "$DOSSIER/data/secours.json" ] && MODE=secours
[ -z "$MODE" ] && [ -f "$DOSSIER/data/hebergement.db" ] && MODE=reel
if [ "$MODE" = "reel" ]; then read -r -t 4 -n 1 -p "  Poste de commandement dans 4 s (tapez D pour la demonstration) " T; [ "$T" = "D" ] || [ "$T" = "d" ] && MODE=demo; echo; fi
if [ -z "$MODE" ]; then
  echo; echo " ASSDCA - HEBERGEMENT D'URGENCE"; echo
  echo "   1 - Poste de commandement (serveur du CARE)"
  echo "   2 - Poste du CARE (accueil, poste de secours, autre poste)"
  echo "   3 - Poste de commandement de secours"
  echo "   4 - Demonstration (donnees fictives)"; echo
  read -r -p "  Tapez 1, 2, 3 ou 4 puis Entree : " CHOIX
  case "$CHOIX" in 2) MODE=poste ;; 3) MODE=secours ;; 4) MODE=demo ;; *) MODE=reel ;; esac
fi
mkdir -p "$DOSSIER/outils"
xattr -dr com.apple.quarantine "$DOSSIER" 2>/dev/null
ARCH=$(uname -m); [ "$ARCH" = "arm64" ] || ARCH=x64

if [ ! -x "$DOSSIER/outils/node" ]; then
  echo; echo " Premiere installation : telechargement de Node.js (environ 40 Mo)..."
  OK=0
  for V in v22.20.0 v22.14.0; do
    if curl -fL --progress-bar -o /tmp/node-hu.tar.gz "https://nodejs.org/dist/$V/node-$V-darwin-$ARCH.tar.gz"; then
      tar -xzf /tmp/node-hu.tar.gz -C /tmp && cp "/tmp/node-$V-darwin-$ARCH/bin/node" "$DOSSIER/outils/node" && chmod +x "$DOSSIER/outils/node" && OK=1
      rm -rf /tmp/node-hu.tar.gz "/tmp/node-$V-darwin-$ARCH"; [ $OK = 1 ] && break
    fi
  done
  if [ $OK != 1 ]; then echo; echo " Telechargement de Node.js impossible : verifiez la connexion internet."; read -r -p " Entree pour fermer"; exit 1; fi
fi

if [ "$MODE" != "demo" ] && [ "$MODE" != "poste" ] && [ ! -x "$DOSSIER/outils/cloudflared" ]; then
  echo; echo " Telechargement de l'outil d'acces internet (cloudflared)..."
  for A in arm64 amd64; do [ "$ARCH" = "x64" ] && [ $A = arm64 ] && continue
    if curl -fsL -o /tmp/cf-hu.tgz "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-$A.tgz"; then
      tar -xzf /tmp/cf-hu.tgz -C "$DOSSIER/outils" && chmod +x "$DOSSIER/outils/cloudflared"; rm -f /tmp/cf-hu.tgz; break
    fi
  done
  [ -x "$DOSSIER/outils/cloudflared" ] || echo " cloudflared indisponible : acces limite au reseau local."
fi

NODE=("$DOSSIER/outils/node" --experimental-sqlite --disable-warning=ExperimentalWarning)
case "$MODE" in
  demo)
    export PORT=8092
    "${NODE[@]}" "$DOSSIER/scripts/scenario-demo.js"
    (sleep 3; open "http://localhost:8092") &
    "${NODE[@]}" "$DOSSIER/server.js" --demo ;;
  poste)
    "${NODE[@]}" "$DOSSIER/scripts/poste.js" ;;
  secours)
    caffeinate -dims -w $$ &
    "${NODE[@]}" "$DOSSIER/scripts/secours.js" ;;
  *)
    (sleep 3; open "http://localhost:8091") &
    caffeinate -dims -w $$ &
    "${NODE[@]}" "$DOSSIER/server.js" --internet ;;
esac
echo; read -r -p " Arret. Entree pour fermer."
