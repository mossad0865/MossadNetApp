@echo off
setlocal
echo ======================================================
echo   Mousaad Network App - Push to GitHub ^& Build APK
echo ======================================================
echo.
set /p REPO_URL=Paste your empty GitHub repo URL (e.g. https://github.com/USERNAME/mousaad-network-app.git): 
if "%REPO_URL%"=="" (
  echo No repository URL entered. Exiting.
  exit /b 1
)
git branch -M main
git remote remove origin 2>nul
git remote add origin "%REPO_URL%"
git push -u origin main
if errorlevel 1 (
  echo.
  echo Push failed. Make sure you are signed in to GitHub (git credential manager or GitHub CLI).
  exit /b 1
)
echo.
echo Done! GitHub Actions is now building Mousaad-Network-App.apk automatically.
echo Open your repo -^> Releases tab in ~3 minutes to download and install the APK on Android!
pause
