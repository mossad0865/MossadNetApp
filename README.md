# Mossad Net — MikroTik, User Manager & WISP Network Management

**Mossad Net** is a complete network monitoring and MikroTik management platform tailored for Wireless ISPs (50–300 devices), available as a **Web Dashboard (PWA)**, an **Android APK** and **Windows Desktop EXE** built automatically via GitHub Actions, and a **Windows Local Agent / LAN Bridge**.

## Core Capabilities

1. **Direct MikroTik Live Explorer (`اتصال الميكروتيك`)**:
   - Connects directly to RouterOS **v6** (including legacy pre-6.43 MD5 challenge login) and **v7** over Binary API (`8728` / `8729` TLS) and RouterOS REST API (`http`/`https`).
   - Reads system resources, health sensors, **all hardware LEDs** (`/system/leds`, `/system/leds/settings`, trigger/interface/type), interfaces with live RX/TX traffic rates (`bps`), PPPoE active sessions & secrets, Hotspot active users, Wireless registration table, DHCP leases, IP addresses, queues, firewall summary, and recent logs.
   - Live actions: disconnect PPPoE/Hotspot sessions, enable/disable/create PPPoE secrets, toggle interfaces, export JSON/CSV reports.
2. **MikroTik User Manager (`اليوزر مانجر`)**:
   - Connects using your User Manager URL + username + password (supports RouterOS v7 `/user-manager` REST & Binary API, plus RouterOS v6 `/tool/user-manager` Binary API with automatic detection).
   - Full CRUD: view & manage subscribers, profiles & rate limits, routers, active sessions, add/edit/enable/disable/delete users, and batch-generate printable voucher cards (with CSV export).
3. **WISP Fleet Monitoring & Local Agent (`/agent`)**:
   - Real-time Firebase Firestore dashboard (Arabic RTL, light/dark theme) with topology map, latency/traffic charts, alerts, audit trail, backups, and a Python Local Agent + LAN Bridge (`--bridge --lan`) for managing private-LAN routers (`192.168.x.x`) directly from your phone or PC.

> **Security Notes:**
> - Admin roles in `firestore.rules` strictly require verified email addresses (`email_verified == true`), and new accounts default to `pending` until explicitly approved by an admin.
> - Subscriber MikroTik passwords (`umPassword`) are **never** written to publicly readable `portalProfiles` documents in Firestore.
> - Hosted cloud backend endpoints enforce Firebase ID Token verification (`X-Firebase-Token`), per-IP rate limiting, and strict SSRF / private-subnet validation.
> - **Production Android Signing:** Do **not** rely on the public fallback keystore in `android-signing/mossad-net.p12` for public repositories. Generate a private keystore (`npm run android:keystore`) and store it in GitHub Repository Secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`), then delete `android-signing/mossad-net.p12` from the repository.

---

## 1. Automated Android APK & Windows EXE Builds (GitHub Actions)

This repository includes a GitHub Actions workflow (`.github/workflows/build-android-apk.yml`) that automatically builds **`Mossad-Net.apk`**, **`Mossad-Net-Win7-32bit-Setup.exe`**, and **`Mossad-Net-Win7-32bit-Portable.exe`**, and publishes them to **GitHub Releases** on every push to `main`.

> **Optional Custom Server URL for APK:** By default, the Android APK connects directly to LAN routers via its native TCP plugin. You can optionally set `VITE_API_BASE_URL` in GitHub **Settings -> Secrets and variables -> Actions -> Variables**.

---

## 2. Connecting to Private-LAN MikroTik Routers (`192.168.x.x`) from Your Browser

Cloud servers cannot reach private local IP addresses like `192.168.88.1` unless you expose the MikroTik API over a public IP/VPN **or** use the Android APK / Windows Desktop EXE / Local LAN Bridge on a PC connected to your router's network:

```bash
cd agent
python -m venv .venv
# Windows: .venv\Scripts\activate  |  Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt

# Allow your PC or Android phone on the same WiFi to manage local MikroTik routers:
python -m netwatch_agent.main --bridge --lan
```

---

## 3. Running Locally & Testing

```bash
# Install dependencies
npm install --legacy-peer-deps

# Run full development server (Express API + Vite frontend on http://localhost:3000)
npm run dev

# Run TypeScript typecheck, Firestore rules lint, and all unit & integration tests
npm run lint
npm run lint:rules
npm test

# Run Python Local Agent tests
PYTHONPATH=agent python3 -m unittest discover -s agent/tests -v

# Build production web bundle
npm run build
```

---

## 4. Repository Structure

```text
/
├── .github/workflows/
│   └── build-android-apk.yml   # Automated Android APK & Windows EXE build & GitHub Release publisher
├── server/
│   ├── mikrotikProtocol.ts     # Pure RouterOS Binary API encoder/decoder (v6 MD5 & v7)
│   ├── mikrotikClient.ts       # Full MikroTik snapshot (LEDs, live rates, PPPoE, Hotspot, DHCP)
│   ├── usermanClient.ts        # User Manager v6 & v7 REST + Binary API CRUD & voucher engine
│   ├── security.ts             # SSRF guard, Firebase JWT verifier, rate limiter, ephemeral sessions
│   └── mikrotikIntegration.test.ts # Real TCP mock RouterOS v6/v7 integration test suite
├── server.ts                   # Express full-stack server + scoped Capacitor CORS + Vite
├── src/                        # Arabic RTL React + TypeScript + Tailwind PWA & Capacitor UI
├── desktop/                    # Electron Windows 7/8/10/11 (32-bit/64-bit) desktop wrapper
├── scripts/
│   ├── configure-android.mjs   # Patches AndroidManifest, app name, launcher icons & versions
│   └── android-native/         # Native Android TCP RouterOS/UserMan plugin & background service
├── agent/                      # Python Local Agent + LAN Bridge (--bridge --lan) + PyInstaller spec
├── capacitor.config.ts         # Capacitor Android wrapper config (com.mousaad.networkapp)
└── firestore.rules             # Hardened Firestore security rules (single source of truth)
```

---

## 5. Quick Demo Mode

Open `/?demo=1` or click **"معاينة الشبكة بالوضع التجريبي (Demo)"** on the login screen to test all dashboards, MikroTik Explorer, and User Manager without live hardware.
