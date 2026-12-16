# Mousaad Network App — MikroTik, User Manager & WISP Network Management

**Mousaad Network App** is a complete network monitoring and MikroTik management platform tailored for Wireless ISPs (50–300 devices), available as a **Web Dashboard (PWA)**, an **Android APK** built automatically via GitHub Actions, and a **Windows Local Agent / LAN Bridge**.

## Core Capabilities

1. **Direct MikroTik Live Explorer (`الميكروتيك المباشر`)**:
   - Connects directly to RouterOS **v6** (including legacy pre-6.43 MD5 challenge login) and **v7** over Binary API (`8728` / `8729` TLS).
   - Reads system resources, health sensors, **all hardware LEDs** (`/system/leds`, `/system/leds/settings`, trigger/interface/type), interfaces with live RX/TX traffic rates (`bps`), PPPoE active sessions & secrets, Hotspot active users, Wireless registration table, DHCP leases, IP addresses, queues, firewall summary, and recent logs.
   - Live actions: disconnect PPPoE/Hotspot sessions, enable/disable/create PPPoE secrets, toggle interfaces, export JSON/CSV reports.
2. **MikroTik User Manager (`يوزر مانجر`)**:
   - Connects using your User Manager URL + username + password (supports RouterOS v7 `/user-manager` REST & Binary API, plus RouterOS v6 `/tool/user-manager` Binary API with automatic detection).
   - Full CRUD: view & manage subscribers, profiles & rate limits, routers, active sessions, add/edit/enable/disable/delete users, and batch-generate printable voucher cards (with CSV export).
3. **WISP Fleet Monitoring & Local Agent (`/agent`)**:
   - Real-time Firebase Firestore dashboard (Arabic RTL, light/dark theme) with topology map, latency/traffic charts, alerts, audit trail, backups, and a Python Local Agent + LAN Bridge (`--bridge --lan`) for managing private-LAN routers (`192.168.x.x`) directly from your phone or PC.

> **Security Invariant:** Router passwords, User Manager credentials, SNMP communities, and Telegram tokens are **never** written to Firestore. Live sessions use short-lived in-memory tokens (auto-expired after 30 minutes) and never store passwords in the database.

---

## 1. Push to GitHub & Build Android APK Automatically (1 Step)

This repository includes a ready-to-run GitHub Actions workflow (`.github/workflows/build-android-apk.yml`) that automatically builds **`Mousaad-Network-App.apk`** and publishes it directly to **GitHub Releases** on every push to `main`.

### Step A — Create an empty repository on GitHub
1. Go to [https://github.com/new](https://github.com/new) (create a free GitHub account first if you don't have one).
2. Name the repository `mousaad-network-app` and click **Create repository** (leave it empty—do not initialize with README).
3. Copy the repository URL (e.g., `https://github.com/YOUR_USERNAME/mousaad-network-app.git`).

### Step B — Push using the 1-click script
- **Windows:** Double-click `scripts/push-to-github.bat` and paste your GitHub repository URL.
- **Linux / macOS:**
  ```bash
  bash scripts/push-to-github.sh https://github.com/YOUR_USERNAME/mousaad-network-app.git
  ```

### Step C — Download & Install the APK on Your Android Phone
1. Open your GitHub repository and wait ~3 minutes for the **Actions** tab (`Build Mousaad Network App Android APK`) to turn green.
2. Open the **Releases** section on the right side of your GitHub repository.
3. Download **`Mousaad-Network-App.apk`** directly on your Android phone and tap it to install.

> **Optional Custom Server URL for APK:** By default, the Android APK connects to the hosted cloud backend or your Local LAN Bridge. You can override the default backend URL in GitHub **Settings -> Secrets and variables -> Actions -> Variables** by adding `VITE_API_BASE_URL`.

---

## 2. Connecting to Private-LAN MikroTik Routers (`192.168.x.x`) from Your Phone or Browser

Cloud servers cannot reach private local IP addresses like `192.168.88.1` unless you expose the MikroTik API over a public IP/VPN **or** run the included **Local LAN Bridge** on a PC connected to your router's network:

```bash
cd agent
python -m venv .venv
# Windows: .venv\Scripts\activate  |  Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt

# Allow both your PC and your Android phone (on the same WiFi) to manage local MikroTik routers:
python -m netwatch_agent.main --bridge --lan
```

Then in **Mousaad Network App** (on your phone or browser):
1. Open **الميكروتيك المباشر** or **يوزر مانجر**.
2. Toggle **استخدام الجسر المحلي (Local Bridge)** and enter your PC's local IP, e.g. `http://192.168.88.10:8787`.
3. Enter your MikroTik / User Manager credentials and connect directly to `192.168.88.1`.

---

## 3. Running Locally & Testing

```bash
# Install dependencies
npm install

# Run full development server (Express API + Vite frontend on http://localhost:3000)
npm run dev

# Run TypeScript type check + all unit & TCP RouterOS v6/v7 integration tests
npm run lint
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
│   └── build-android-apk.yml   # Automated Android APK build & GitHub Release publisher
├── server/
│   ├── mikrotikProtocol.ts     # Pure RouterOS Binary API encoder/decoder (v6 MD5 & v7)
│   ├── mikrotikClient.ts       # Full MikroTik snapshot (LEDs, live rates, PPPoE, Hotspot, DHCP)
│   ├── usermanClient.ts        # User Manager v6 & v7 REST + Binary API CRUD & voucher engine
│   ├── security.ts             # SSRF guard, ephemeral in-memory sessions, strict validation
│   └── mikrotikIntegration.test.ts # Real TCP mock RouterOS v6/v7 integration test suite
├── server.ts                   # Express full-stack server + scoped Capacitor CORS + Vite
├── src/                        # Arabic RTL React + TypeScript + Tailwind PWA & Capacitor UI
├── scripts/
│   ├── configure-android.mjs   # Patches AndroidManifest, app name, launcher icons & versions
│   ├── push-to-github.bat      # Windows one-step GitHub push helper
│   └── push-to-github.sh       # Linux/macOS one-step GitHub push helper
├── agent/                      # Python Local Agent + LAN Bridge (--bridge --lan) + PyInstaller spec
├── capacitor.config.ts         # Capacitor Android wrapper config (com.mousaad.networkapp)
└── firestore.rules             # Hardened Firestore security rules (deployed)
```

---

## 5. Firebase & Local Agent Packaging (Optional Fleet Mode)

- **Firebase Auth & Firestore**: Admin and viewer roles are stored in `users/{uid}` and enforced by `firestore.rules`.
- **Windows Agent `.exe` Packaging**:
  ```bash
  cd agent
  python -m netwatch_agent.main --setup
  pyinstaller netwatch_agent.spec
  ```
- **Quick Demo Mode**: Open `/?demo=1` or click **"معاينة الشبكة بالوضع التجريبي (Demo)"** on the login screen to test all dashboards, MikroTik Explorer, and User Manager without live hardware.
