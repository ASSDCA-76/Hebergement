@echo off
title ASSDCA - Hebergement d'urgence
echo.
echo  ASSDCA - HEBERGEMENT D'URGENCE
echo.
echo    1 - Utilisation reelle
echo    2 - Demonstration (donnees fictives)
echo.
choice /c 12 /n /m "  Tapez 1 ou 2 : "
if errorlevel 2 (set MODE=demo) else (set MODE=reel)
title ASSDCA - Hebergement d'urgence
set "DOSSIER=%~dp0"
cd /d "%DOSSIER%"
if not exist "%DOSSIER%outils" mkdir "%DOSSIER%outils"

if exist "%DOSSIER%outils\node.exe" goto cloudflared
echo.
echo  Premiere installation : telechargement de Node.js (environ 30 Mo)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; $ok=$false; foreach($v in @('v22.20.0','v22.14.0')){ try { $z=Join-Path $env:TEMP 'node-hu.zip'; $d=Join-Path $env:TEMP 'node-hu'; Invoke-WebRequest ('https://nodejs.org/dist/'+$v+'/node-'+$v+'-win-x64.zip') -OutFile $z -UseBasicParsing; Expand-Archive $z -DestinationPath $d -Force; Copy-Item (Join-Path $d ('node-'+$v+'-win-x64\node.exe')) (Join-Path $env:DOSSIER 'outils\node.exe'); Remove-Item $z,$d -Recurse -Force; $ok=$true; break } catch {} }; if(-not $ok){ exit 1 }"
if errorlevel 1 goto echecnode

:cloudflared
if "%MODE%"=="demo" goto lancer
if exist "%DOSSIER%outils\cloudflared.exe" goto lancer
echo.
echo  Telechargement de l'outil d'acces internet (cloudflared)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; Invoke-WebRequest 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile (Join-Path $env:DOSSIER 'outils\cloudflared.exe') -UseBasicParsing"
if errorlevel 1 goto echeccf
goto lancer

:echecnode
echo.
echo  Telechargement de Node.js impossible : verifiez la connexion internet puis relancez.
echo.
pause
exit /b 1

:echeccf
del "%DOSSIER%outils\cloudflared.exe" 2>nul
echo.
echo  Telechargement de cloudflared impossible : l'application fonctionnera seulement
echo  sur le reseau local. Relancez ce fichier une fois connecte a internet.
echo.

:lancer
if "%MODE%"=="demo" (
  set PORT=8092
  "%DOSSIER%outils\node.exe" --experimental-sqlite --disable-warning=ExperimentalWarning "%DOSSIER%scripts\scenario-demo.js"
  start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:8092"
  "%DOSSIER%outils\node.exe" --experimental-sqlite --disable-warning=ExperimentalWarning "%DOSSIER%server.js" --demo
) else (
  start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:8091"
  "%DOSSIER%outils\node.exe" --experimental-sqlite --disable-warning=ExperimentalWarning "%DOSSIER%server.js" --internet
)
echo.
echo  Le serveur s'est arrete. Appuyez sur une touche pour fermer.
pause >nul
