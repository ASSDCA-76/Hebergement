#!/bin/bash
echo; echo " ASSDCA - HEBERGEMENT D'URGENCE"; echo; echo "   1 - Utilisation reelle"; echo "   2 - Demonstration (donnees fictives)"; echo
read -r -p "  Tapez 1 ou 2 puis Entree : " CHOIX
[ "$CHOIX" = "2" ] && MODE=demo || MODE=reel
# ASSDCA - Hebergement d'urgence (Mac). Double-clic ; la premiere fois : clic droit > Ouvrir.
DOSSIER="$(cd "$(dirname "$0")" && pwd)"
cd "$DOSSIER" || exit 1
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

if [ "$MODE" != "demo" ] && [ ! -x "$DOSSIER/outils/cloudflared" ]; then
  echo; echo " Telechargement de l'outil d'acces internet (cloudflared)..."
  for A in arm64 amd64; do [ "$ARCH" = "x64" ] && [ $A = arm64 ] && continue
    if curl -fsL -o /tmp/cf-hu.tgz "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-$A.tgz"; then
      tar -xzf /tmp/cf-hu.tgz -C "$DOSSIER/outils" && chmod +x "$DOSSIER/outils/cloudflared"; rm -f /tmp/cf-hu.tgz; break
    fi
  done
  [ -x "$DOSSIER/outils/cloudflared" ] || echo " cloudflared indisponible : acces limite au reseau local."
fi

NODE=("$DOSSIER/outils/node" --experimental-sqlite --disable-warning=ExperimentalWarning)
if [ "$MODE" = "demo" ]; then
  export PORT=8092
  "${NODE[@]}" "$DOSSIER/scripts/scenario-demo.js"
  (sleep 3; open "http://localhost:8092") &
  "${NODE[@]}" "$DOSSIER/server.js" --demo
else
  (sleep 3; open "http://localhost:8091") &
  caffeinate -dims -w $$ &
  "${NODE[@]}" "$DOSSIER/server.js" --internet
fi
echo; read -r -p " Le serveur s'est arrete. Entree pour fermer."
