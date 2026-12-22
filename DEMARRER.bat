@echo off
title ASSDCA - Hebergement d'urgence
set "DOSSIER=%~dp0"
cd /d "%DOSSIER%"
if not exist "%DOSSIER%outils" mkdir "%DOSSIER%outils"

rem Role de la cle : reconnu automatiquement apres la premiere utilisation.
set MODE=
if exist "%DOSSIER%data\poste.json" set MODE=poste
if exist "%DOSSIER%data\secours.json" set MODE=secours
if not defined MODE if exist "%DOSSIER%data\hebergement.db" set MODE=reel
if "%MODE%"=="reel" (
  choice /c RD /t 4 /d R /n /m "  Poste de commandement dans 4 s (tapez D pour la demonstration) "
  if errorlevel 2 set MODE=demo
)
if defined MODE goto installation

echo.
echo  ASSDCA - HEBERGEMENT D'URGENCE
echo.
echo    1 - Poste de commandement (serveur du CARE)
echo    2 - Poste du CARE (accueil, poste de secours, autre poste)
echo    3 - Poste de commandement de secours
echo    4 - Demonstration (donnees fictives)
echo.
choice /c 1234 /n /m "  Tapez 1, 2, 3 ou 4 : "
if errorlevel 4 (set MODE=demo) else if errorlevel 3 (set MODE=secours) else if errorlevel 2 (set MODE=poste) else (set MODE=reel)

:installation
if exist "%DOSSIER%outils\node.exe" goto cloudflared
echo.
echo  Premiere installation : telechargement de Node.js (environ 30 Mo)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; $ok=$false; foreach($v in @('v22.20.0','v22.14.0')){ try { $z=Join-Path $env:TEMP 'node-hu.zip'; $d=Join-Path $env:TEMP 'node-hu'; Invoke-WebRequest ('https://nodejs.org/dist/'+$v+'/node-'+$v+'-win-x64.zip') -OutFile $z -UseBasicParsing; Expand-Archive $z -DestinationPath $d -Force; Copy-Item (Join-Path $d ('node-'+$v+'-win-x64\node.exe')) (Join-Path $env:DOSSIER 'outils\node.exe'); Remove-Item $z,$d -Recurse -Force; $ok=$true; break } catch {} }; if(-not $ok){ exit 1 }"
if errorlevel 1 goto echecnode

:cloudflared
if "%MODE%"=="demo" goto lancer
if "%MODE%"=="poste" goto lancer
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
set NODE="%DOSSIER%outils\node.exe" --experimental-sqlite --disable-warning=ExperimentalWarning
if "%MODE%"=="poste" goto poste
if "%MODE%"=="secours" goto secours
if "%MODE%"=="demo" goto demo
start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:8091"
%NODE% "%DOSSIER%server.js" --internet
goto fin

:poste
title ASSDCA - Poste du CARE
%NODE% "%DOSSIER%scripts\poste.js"
goto fin

:secours
title ASSDCA - Poste de commandement de SECOURS
%NODE% "%DOSSIER%scripts\secours.js"
goto fin

:demo
set PORT=8092
%NODE% "%DOSSIER%scripts\scenario-demo.js"
start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:8092"
%NODE% "%DOSSIER%server.js" --demo

:fin
echo.
echo  Arret. Appuyez sur une touche pour fermer.
pause >nul
