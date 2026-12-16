# MikroTik RouterOS Setup Guide for NetWatch

This guide provides the exact RouterOS v6 and RouterOS v7 commands to configure your MikroTik routers for NetWatch monitoring and automated SSH backups with least-privilege security.

Replace `10.10.0.50` below with the **static LAN IP address of the Windows PC running the NetWatch Local Agent**.

---

## 1. Create a Read-Only Monitoring User (Recommended Default)

Use this account on towers, APs, and routers where you only need telemetry, interface rates, PPPoE/Hotspot/wireless client visibility, and `/export` backups.

```rsc
/user group add name=netwatch-ro policy=read,api,ssh,sensitive,!write,!policy,!reboot,!password,!ftp,!winbox,!web,!test,!sniff,!romon,!rest-api

/user add name=netwatch_ro group=netwatch-ro address=10.10.0.50/32 password="REPLACE_WITH_STRONG_PASSWORD" comment="NetWatch Read-Only Monitoring Agent"
```

> **Note for RouterOS v7**: If you do not want `/export show-sensitive` to include router passwords in local backups, omit `sensitive` from the group policy.

---

## 2. Create a Control User (Optional — Core PPPoE / Admin Actions Only)

If you want to execute dashboard admin commands (`disconnect_client`, `disable_client`, `enable_client`, `change_profile`, `reboot_device`) from NetWatch on your Core router, create a dedicated restricted control group limited strictly to the Agent PC's IP:

```rsc
/user group add name=netwatch-ctrl policy=read,write,api,ssh,reboot,sensitive,!policy,!password,!ftp,!winbox,!web,!test,!sniff,!romon

/user add name=netwatch_ctrl group=netwatch-ctrl address=10.10.0.50/32 password="REPLACE_WITH_STRONG_PASSWORD" comment="NetWatch Control Agent (Core Only)"
```

---

## 3. Enable RouterOS API and Restrict to Agent IP

### Standard API (Port 8728) — LAN / Management VLAN Only
```rsc
/ip service set api disabled=no port=8728 address=10.10.0.50/32
```

### Encrypted API-SSL (Port 8729 TLS) — Recommended
First generate or import a certificate on the router, then bind it to `api-ssl`:

```rsc
/certificate add name=netwatch-ca common-name=netwatch-ca key-usage=key-cert-sign,crl-sign
/certificate sign netwatch-ca

/certificate add name=netwatch-api common-name=router.local key-usage=tls-server
/certificate sign netwatch-api ca=netwatch-ca

/ip service set api-ssl disabled=no port=8729 certificate=netwatch-api address=10.10.0.50/32
```

In `agent/config.json` (stored locally and encrypted by the Agent), set `"api_port": 8729` and `"use_tls": true` for routers using `api-ssl`.

---

## 4. Enable SSH (Restricted to Agent IP) for Automated Daily Backups

```rsc
/ip service set ssh disabled=no port=22 address=10.10.0.50/32
```

---

## 5. Firewall Input Rule Check

Ensure your `/ip firewall filter` `input` chain allows TCP `8728`/`8729` (API), TCP `22` (SSH), and ICMP (Ping) from the Agent PC IP (`10.10.0.50`), and drops API/SSH from WAN/client interfaces:

```rsc
/ip firewall filter add chain=input action=accept protocol=tcp dst-port=8728,8729,22 src-address=10.10.0.50 comment="Allow NetWatch Agent API/SSH" place-before=0
/ip firewall filter add chain=input action=accept protocol=icmp src-address=10.10.0.50 comment="Allow NetWatch Agent ICMP" place-before=1
```

---

## 6. RouterOS v7 WiFi Package Note

The NetWatch Agent automatically queries `/interface/wireless/registration-table` on RouterOS v6/legacy wireless and falls back to `/interface/wifi/registration-table` on RouterOS v7 `wifi-qcom` / `wifiwave2` packages. No extra configuration is required.
