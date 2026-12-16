@echo off
setlocal
cd /d "%~dp0\.."
echo ======================================================
echo   Mousaad Network App - Push to GitHub ^& Build APK
echo ======================================================
echo.
set /p REPO_URL=Paste your GitHub repo URL (e.g. https://github.com/USERNAME/mousaad-network-app.git): 
if "%REPO_URL%"=="" (
  echo No repository URL entered. Exiting.
  exit /b 1
)
if not exist ".git" (
  git init -b main
)
git add -A
git diff --cached --quiet || git commit -m "Update Mousaad Network App and Android APK CI"
git branch -M main
git remote remove origin 2>nul
git remote add origin "%REPO_URL%"
git push -u origin main
if errorlevel 1 (
  echo.
  echo Push failed. Make sure you are signed in to GitHub (Git Credential Manager or GitHub CLI).
  echo If your GitHub repo already had initial commits, run: git push -u origin main --force
  pause
  exit /b 1
)
echo.
echo Done! GitHub Actions is now building Mousaad-Network-App.apk automatically.
echo Open your repo -^> Actions / Releases tab in ~3 minutes to download and install the APK on Android!
pause
