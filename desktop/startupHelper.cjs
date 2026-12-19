'use strict';

const fs = require('node:fs');
const path = require('node:path');

const STARTUP_SCRIPT_FILENAME = 'MossadNet-AutoStart.vbs';
const DESKTOP_PORT_CANDIDATES = [17845, 17846, 17847, 17848, 0];

/**
 * Resolves the permanent Windows executable path for auto-start registration.
 * For electron-builder Portable builds, process.execPath points to a temporary
 * extraction folder that is deleted on reboot; PORTABLE_EXECUTABLE_FILE holds
 * the actual permanent .exe location chosen by the user.
 */
function resolveStartupExecutablePath(env, execPath) {
  const portablePath =
    env && typeof env.PORTABLE_EXECUTABLE_FILE === 'string'
      ? env.PORTABLE_EXECUTABLE_FILE.trim()
      : '';
  if (portablePath) {
    return portablePath;
  }
  return typeof execPath === 'string' ? execPath.trim() : '';
}

/**
 * Computes the Windows per-user Startup folder script path
 * (%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\MossadNet-AutoStart.vbs).
 * Works on Windows 7, 8, 10, and 11 with zero UAC admin prompt.
 */
function getWindowsStartupScriptPath(appDataDir) {
  if (!appDataDir || typeof appDataDir !== 'string') return '';
  return path.join(
    appDataDir,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup',
    STARTUP_SCRIPT_FILENAME
  );
}

/**
 * Generates a silent Windows VBScript launcher that starts Mossad Net in
 * background tray mode on Windows sign-in without flashing a black CMD window.
 */
function buildWindowsStartupVbs(exePath) {
  const safePath = String(exePath || '').replace(/"/g, '""').trim();
  if (!safePath) return '';
  return [
    "' Mossad Net — Automatic Windows Startup Launcher (Silent Background Mode)",
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.Run """${safePath}"" --background", 0, False`,
    '',
  ].join('\r\n');
}

/**
 * Creates or removes the Windows Startup folder VBScript launcher safely.
 */
function syncWindowsStartupScript(options) {
  const enabled = Boolean(options && options.enabled);
  const scriptPath = getWindowsStartupScriptPath(options && options.appDataDir);
  if (!scriptPath) {
    return { ok: false, path: '' };
  }
  try {
    if (enabled) {
      const content = buildWindowsStartupVbs(options.exePath);
      if (!content) return { ok: false, path: scriptPath };
      fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
      fs.writeFileSync(scriptPath, content, 'utf8');
      return { ok: true, path: scriptPath };
    }
    if (fs.existsSync(scriptPath)) {
      fs.unlinkSync(scriptPath);
    }
    return { ok: true, path: scriptPath };
  } catch {
    return { ok: false, path: scriptPath };
  }
}

module.exports = {
  STARTUP_SCRIPT_FILENAME,
  DESKTOP_PORT_CANDIDATES,
  resolveStartupExecutablePath,
  getWindowsStartupScriptPath,
  buildWindowsStartupVbs,
  syncWindowsStartupScript,
};
