"""Local loopback HTTP bridge for connecting the NetWatch web dashboard directly to LAN MikroTik & User Manager routers."""

from __future__ import annotations

import json
import logging
import secrets
import ssl
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

logger = logging.getLogger("netwatch.bridge")

SESSION_TTL_SEC = 1800
_MK_SESSIONS: Dict[str, Tuple[Dict[str, Any], float]] = {}
_UM_SESSIONS: Dict[str, Tuple[Dict[str, Any], float]] = {}


def _connect_ros(cfg: Dict[str, Any]) -> Any:
    import librouteros  # type: ignore

    kwargs: Dict[str, Any] = {
        "host": cfg["host"],
        "port": int(cfg.get("port", 8728)),
        "username": cfg["username"],
        "password": cfg.get("password", ""),
        "timeout": 8,
    }
    if cfg.get("protocol") == "api-ssl" or cfg.get("useApiTls"):
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        kwargs["ssl_wrapper"] = ctx.wrap_socket
    return librouteros.connect(**kwargs)


def _safe_rows(api: Any, *path_parts: str) -> List[Dict[str, Any]]:
    try:
        return [dict(r) for r in api.path(*path_parts)]
    except Exception:
        return []


def _to_bool(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    return str(val).lower() in ("true", "yes", "1")


def _to_int(val: Any, default: int = 0) -> int:
    try:
        return int(float(str(val).split()[0]))
    except Exception:
        return default


def fetch_lan_mikrotik_snapshot(cfg: Dict[str, Any]) -> Dict[str, Any]:
    api = _connect_ros(cfg)
    try:
        id_rows = _safe_rows(api, "system", "identity")
        res_rows = _safe_rows(api, "system", "resource")
        health_rows = _safe_rows(api, "system", "health")
        rb_rows = _safe_rows(api, "system", "routerboard")
        led_rows = _safe_rows(api, "system", "leds")
        if_rows = _safe_rows(api, "interface")
        ip_rows = _safe_rows(api, "ip", "address")
        ppp_act = _safe_rows(api, "ppp", "active")
        ppp_sec = _safe_rows(api, "ppp", "secret")
        ppp_prof = _safe_rows(api, "ppp", "profile")
        hs_act = _safe_rows(api, "ip", "hotspot", "active")
        hs_usr = _safe_rows(api, "ip", "hotspot", "user")
        hs_prof = _safe_rows(api, "ip", "hotspot", "user", "profile")
        wl_rows = _safe_rows(api, "interface", "wireless", "registration-table") or _safe_rows(
            api, "interface", "wifi", "registration-table"
        )
        leases = _safe_rows(api, "ip", "dhcp-server", "lease")
        queues = _safe_rows(api, "queue", "simple")
        logs = _safe_rows(api, "log")[-100:][::-1]

        res0 = res_rows[0] if res_rows else {}
        rb0 = rb_rows[0] if rb_rows else {}
        tot_mem = _to_int(res0.get("total-memory", 0))
        free_mem = _to_int(res0.get("free-memory", 0))
        mem_pct = round(((tot_mem - free_mem) / tot_mem) * 100.0, 1) if tot_mem > 0 else 0.0

        health = []
        for h in health_rows:
            if "name" in h and "value" in h:
                health.append({"name": str(h["name"]), "value": str(h["value"]), "type": str(h.get("type", ""))})
            else:
                for k, v in h.items():
                    if k != ".id":
                        health.append({"name": str(k), "value": str(v), "type": ""})

        return {
            "fetchedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "protocol": cfg.get("protocol", "api"),
            "host": cfg["host"],
            "identity": str(id_rows[0].get("name", cfg["host"])) if id_rows else cfg["host"],
            "resource": {
                "version": str(res0.get("version", "")),
                "boardName": str(res0.get("board-name", "MikroTik")),
                "architecture": str(res0.get("architecture-name", "")),
                "cpu": str(res0.get("cpu", "")),
                "cpuCount": _to_int(res0.get("cpu-count", 1), 1),
                "cpuLoad": _to_int(res0.get("cpu-load", 0)),
                "freeMemory": free_mem,
                "totalMemory": tot_mem,
                "memPct": mem_pct,
                "freeHddSpace": _to_int(res0.get("free-hdd-space", 0)),
                "totalHddSpace": _to_int(res0.get("total-hdd-space", 0)),
                "uptime": str(res0.get("uptime", "0s")),
            },
            "routerboard": {
                "model": str(rb0.get("model", res0.get("board-name", ""))),
                "serialNumber": str(rb0.get("serial-number", "")),
                "firmwareType": str(rb0.get("firmware-type", "")),
                "currentFirmware": str(rb0.get("current-firmware", "")),
            },
            "health": health,
            "leds": [
                {
                    "id": str(r.get(".id", idx)),
                    "leds": str(r.get("leds", "")),
                    "type": str(r.get("type", "")),
                    "interfaceName": str(r.get("interface", "")),
                    "disabled": _to_bool(r.get("disabled", False)),
                }
                for idx, r in enumerate(led_rows)
            ],
            "interfaces": [
                {
                    "id": str(r.get(".id", idx)),
                    "name": str(r.get("name", "")),
                    "type": str(r.get("type", "")),
                    "macAddress": str(r.get("mac-address", "")).upper(),
                    "running": _to_bool(r.get("running", False)),
                    "disabled": _to_bool(r.get("disabled", False)),
                    "rxBytes": _to_int(r.get("rx-byte", 0)),
                    "txBytes": _to_int(r.get("tx-byte", 0)),
                    "rxBps": _to_int(r.get("rx-bits-per-second", 0)),
                    "txBps": _to_int(r.get("tx-bits-per-second", 0)),
                    "linkDowns": _to_int(r.get("link-downs", 0)),
                    "comment": str(r.get("comment", "")),
                }
                for idx, r in enumerate(if_rows)
            ],
            "ipAddresses": [
                {
                    "id": str(r.get(".id", idx)),
                    "address": str(r.get("address", "")),
                    "network": str(r.get("network", "")),
                    "interfaceName": str(r.get("interface", "")),
                    "disabled": _to_bool(r.get("disabled", False)),
                    "comment": str(r.get("comment", "")),
                }
                for idx, r in enumerate(ip_rows)
            ],
            "pppActive": [
                {
                    "id": str(r.get(".id", idx)),
                    "name": str(r.get("name", "")),
                    "service": str(r.get("service", "pppoe")),
                    "callerId": str(r.get("caller-id", "")).upper(),
                    "address": str(r.get("address", "")),
                    "uptime": str(r.get("uptime", "0s")),
                    "encoding": str(r.get("encoding", "")),
                }
                for idx, r in enumerate(ppp_act)
            ],
            "pppSecrets": [
                {
                    "id": str(r.get(".id", idx)),
                    "name": str(r.get("name", "")),
                    "service": str(r.get("service", "any")),
                    "profile": str(r.get("profile", "default")),
                    "localAddress": str(r.get("local-address", "")),
                    "remoteAddress": str(r.get("remote-address", "")),
                    "disabled": _to_bool(r.get("disabled", False)),
                    "comment": str(r.get("comment", "")),
                    "lastLoggedOut": str(r.get("last-logged-out", "")),
                }
                for idx, r in enumerate(ppp_sec)
            ],
            "pppProfiles": [str(r.get("name", "")) for r in ppp_prof if r.get("name")],
            "hotspotActive": [
                {
                    "id": str(r.get(".id", idx)),
                    "user": str(r.get("user", "")),
                    "address": str(r.get("address", "")),
                    "macAddress": str(r.get("mac-address", "")).upper(),
                    "server": str(r.get("server", "")),
                    "uptime": str(r.get("uptime", "0s")),
                    "bytesIn": _to_int(r.get("bytes-in", 0)),
                    "bytesOut": _to_int(r.get("bytes-out", 0)),
                }
                for idx, r in enumerate(hs_act)
            ],
            "hotspotUsers": [
                {
                    "id": str(r.get(".id", idx)),
                    "name": str(r.get("name", "")),
                    "profile": str(r.get("profile", "default")),
                    "server": str(r.get("server", "all")),
                    "uptime": str(r.get("uptime", "0s")),
                    "bytesIn": _to_int(r.get("bytes-in", 0)),
                    "bytesOut": _to_int(r.get("bytes-out", 0)),
                    "disabled": _to_bool(r.get("disabled", False)),
                    "comment": str(r.get("comment", "")),
                }
                for idx, r in enumerate(hs_usr)
            ],
            "hotspotProfiles": [str(r.get("name", "")) for r in hs_prof if r.get("name")],
            "wireless": [
                {
                    "id": str(r.get(".id", idx)),
                    "interfaceName": str(r.get("interface", "")),
                    "macAddress": str(r.get("mac-address", "")).upper(),
                    "signalDbm": _to_int(str(r.get("signal-strength", r.get("signal", ""))).split("@")[0], -70),
                    "txRate": str(r.get("tx-rate", "")),
                    "rxRate": str(r.get("rx-rate", "")),
                    "ccq": _to_int(r.get("tx-ccq", r.get("ccq", 0))),
                    "uptime": str(r.get("uptime", "0s")),
                    "comment": str(r.get("comment", "")),
                }
                for idx, r in enumerate(wl_rows)
            ],
            "dhcpLeases": [
                {
                    "id": str(r.get(".id", idx)),
                    "address": str(r.get("address", "")),
                    "macAddress": str(r.get("mac-address", "")).upper(),
                    "hostName": str(r.get("host-name", "")),
                    "server": str(r.get("server", "")),
                    "status": str(r.get("status", "")),
                    "dynamic": _to_bool(r.get("dynamic", False)),
                    "disabled": _to_bool(r.get("disabled", False)),
                    "expiresAfter": str(r.get("expires-after", "")),
                    "comment": str(r.get("comment", "")),
                }
                for idx, r in enumerate(leases)
            ],
            "queues": [
                {
                    "id": str(r.get(".id", idx)),
                    "name": str(r.get("name", "")),
                    "target": str(r.get("target", "")),
                    "maxLimit": str(r.get("max-limit", "")),
                    "bytes": str(r.get("bytes", "")),
                    "rate": str(r.get("rate", "")),
                    "disabled": _to_bool(r.get("disabled", False)),
                    "comment": str(r.get("comment", "")),
                }
                for idx, r in enumerate(queues)
            ],
            "logs": [
                {
                    "id": str(r.get(".id", idx)),
                    "time": str(r.get("time", "")),
                    "topics": str(r.get("topics", "")),
                    "message": str(r.get("message", "")),
                }
                for idx, r in enumerate(logs)
            ],
        }
    finally:
        api.close()


def fetch_lan_userman_snapshot(cfg: Dict[str, Any]) -> Dict[str, Any]:
    api = _connect_ros(cfg)
    try:
        v7_users = _safe_rows(api, "user-manager", "user")
        version = "v7" if v7_users or cfg.get("version") == "v7" else "v6"
        if version == "v7":
            users = v7_users
            profiles = _safe_rows(api, "user-manager", "profile")
            sessions = _safe_rows(api, "user-manager", "session")
            routers = _safe_rows(api, "user-manager", "router")
        else:
            users = _safe_rows(api, "tool", "user-manager", "user")
            profiles = _safe_rows(api, "tool", "user-manager", "profile")
            sessions = _safe_rows(api, "tool", "user-manager", "session")
            routers = _safe_rows(api, "tool", "user-manager", "router")

        return {
            "fetchedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "url": cfg.get("url", ""),
            "version": version,
            "webReachable": True,
            "users": [
                {
                    "id": str(u.get(".id", idx)),
                    "name": str(u.get("name", u.get("username", ""))),
                    "password": "••••••",
                    "group": str(u.get("group", u.get("customer", "default"))),
                    "profile": str(u.get("actual-profile", u.get("profile", "default"))),
                    "sharedUsers": _to_int(u.get("shared-users", 1), 1),
                    "disabled": _to_bool(u.get("disabled", False)),
                    "uptimeUsed": str(u.get("uptime-used", "0s")),
                    "downloadUsed": _to_int(u.get("download-used", 0)),
                    "uploadUsed": _to_int(u.get("upload-used", 0)),
                    "comment": str(u.get("comment", "")),
                    "state": "disabled" if _to_bool(u.get("disabled", False)) else "active",
                }
                for idx, u in enumerate(users)
            ],
            "profiles": [
                {
                    "id": str(p.get(".id", idx)),
                    "name": str(p.get("name", "")),
                    "nameForUsers": str(p.get("name-for-users", p.get("name", ""))),
                    "validity": str(p.get("validity", "unlimited")),
                    "price": _to_int(p.get("price", 0)),
                    "startsWhen": str(p.get("starts-when", "assigned")),
                    "rateLimit": str(p.get("rate-limit", "")),
                    "overrideSharedUsers": str(p.get("override-shared-users", "off")),
                }
                for idx, p in enumerate(profiles)
            ],
            "sessions": [
                {
                    "id": str(s.get(".id", idx)),
                    "user": str(s.get("user", "")),
                    "nasIp": str(s.get("nas-ip-address", "")),
                    "callingStationId": str(s.get("calling-station-id", "")).upper(),
                    "framedIp": str(s.get("user-ip", s.get("framed-ip-address", ""))),
                    "uptime": str(s.get("uptime", "0s")),
                    "download": _to_int(s.get("download", 0)),
                    "upload": _to_int(s.get("upload", 0)),
                    "started": str(s.get("started", s.get("from-time", ""))),
                    "ended": str(s.get("ended", s.get("till-time", ""))),
                    "active": _to_bool(s.get("active", not s.get("ended"))),
                }
                for idx, s in enumerate(sessions[-150:][::-1])
            ],
            "routers": [
                {
                    "id": str(r.get(".id", idx)),
                    "name": str(r.get("name", "")),
                    "address": str(r.get("address", r.get("ip-address", ""))),
                    "coaPort": _to_int(r.get("coa-port", 3799), 3799),
                    "disabled": _to_bool(r.get("disabled", False)),
                }
                for idx, r in enumerate(routers)
            ],
        }
    finally:
        api.close()


MAX_SESSIONS = 100


def _prune_sessions(store: Dict[str, Tuple[Dict[str, Any], float]]) -> None:
    now = time.time()
    expired = [k for k, (_, exp) in store.items() if now > exp]
    for k in expired:
        store.pop(k, None)
    while len(store) >= MAX_SESSIONS:
        oldest = next(iter(store))
        store.pop(oldest, None)


def _store_session(store: Dict[str, Tuple[Dict[str, Any], float]], cfg: Dict[str, Any]) -> str:
    _prune_sessions(store)
    tok = secrets.token_hex(32)
    store[tok] = (cfg, time.time() + SESSION_TTL_SEC)
    return tok


def _get_session(store: Dict[str, Tuple[Dict[str, Any], float]], token: Optional[str]) -> Optional[Dict[str, Any]]:
    if not token or token not in store:
        return None
    cfg, exp = store[token]
    if time.time() > exp:
        store.pop(token, None)
        return None
    store[token] = (cfg, time.time() + SESSION_TTL_SEC)
    return cfg


def create_bridge_handler(allowed_origins: List[str]):
    class LocalBridgeHandler(BaseHTTPRequestHandler):
        def _send_cors(self) -> None:
            origin = self.headers.get("Origin", "")
            if origin and (
                origin in allowed_origins
                or origin in ("https://localhost", "http://localhost", "capacitor://localhost")
                or origin.startswith("http://localhost:")
                or origin.startswith("http://127.0.0.1:")
            ):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With, X-Firebase-Token")
                self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")

        def _json(self, code: int, payload: Dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self._send_cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(204)
            self._send_cors()
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/api/health":
                self._json(200, {"ok": True, "bridge": "netwatch-local-agent", "allowPrivateLan": True})
            else:
                self._json(404, {"error": "Not found"})

        def do_POST(self) -> None:  # noqa: N802
            if self.headers.get("X-Requested-With") != "NetWatch":
                self._json(403, {"error": "Missing X-Requested-With header"})
                return
            length = min(524288, int(self.headers.get("Content-Length", "0") or "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                body = json.loads(raw.decode("utf-8"))
            except Exception:
                self._json(400, {"error": "Invalid JSON"})
                return

            auth_header = self.headers.get("Authorization", "")
            token = auth_header[7:].strip() if auth_header.startswith("Bearer ") else None

            try:
                if self.path == "/api/mikrotik/connect":
                    host = str(body.get("host", "")).strip()
                    port = int(body.get("port", 8728))
                    if not host or port < 1 or port > 65535:
                        self._json(400, {"error": "عنوان الميكروتيك أو رقم المنفذ غير صالح."})
                        return
                    cfg = {
                        "host": host,
                        "port": port,
                        "username": str(body.get("username", "")).strip(),
                        "password": str(body.get("password", "")),
                        "protocol": str(body.get("protocol", "api")),
                    }
                    snap = fetch_lan_mikrotik_snapshot(cfg)
                    tok = _store_session(_MK_SESSIONS, cfg)
                    self._json(200, {"ok": True, "sessionToken": tok, "snapshot": snap})
                    return

                if self.path == "/api/mikrotik/snapshot":
                    cfg = _get_session(_MK_SESSIONS, token)
                    if not cfg:
                        self._json(401, {"error": "انتهت جلسة الجسر المحلي."})
                        return
                    self._json(200, {"ok": True, "snapshot": fetch_lan_mikrotik_snapshot(cfg)})
                    return

                if self.path == "/api/mikrotik/disconnect":
                    if token:
                        _MK_SESSIONS.pop(token, None)
                    self._json(200, {"ok": True})
                    return

                if self.path == "/api/userman/connect":
                    parsed = urlparse(str(body.get("url", "")))
                    host = parsed.hostname or str(body.get("url", "")).strip()
                    port = int(body.get("apiPort", 8728))
                    if not host or port < 1 or port > 65535:
                        self._json(400, {"error": "رابط اليوزر مانجر أو رقم المنفذ غير صالح."})
                        return
                    cfg = {
                        "url": str(body.get("url", "")).strip(),
                        "host": host,
                        "port": port,
                        "username": str(body.get("username", "")).strip(),
                        "password": str(body.get("password", "")),
                        "version": str(body.get("version", "auto")),
                        "useApiTls": bool(body.get("useApiTls", False)),
                    }
                    snap = fetch_lan_userman_snapshot(cfg)
                    tok = _store_session(_UM_SESSIONS, cfg)
                    self._json(200, {"ok": True, "sessionToken": tok, "version": snap["version"], "snapshot": snap})
                    return

                if self.path == "/api/userman/data":
                    cfg = _get_session(_UM_SESSIONS, token)
                    if not cfg:
                        self._json(401, {"error": "انتهت جلسة اليوزر مانجر في الجسر المحلي."})
                        return
                    self._json(200, {"ok": True, "snapshot": fetch_lan_userman_snapshot(cfg)})
                    return

                if self.path == "/api/userman/disconnect":
                    if token:
                        _UM_SESSIONS.pop(token, None)
                    self._json(200, {"ok": True})
                    return

                self._json(404, {"error": "Endpoint not found"})
            except Exception as exc:
                self._json(502, {"error": str(exc)})

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            logger.debug("bridge: " + format, *args)

    return LocalBridgeHandler


def run_local_bridge(
    port: int = 8787,
    dashboard_url: str = "http://localhost:3000",
    bind_lan: bool = False,
) -> None:
    allowed = [dashboard_url.rstrip("/")]
    bind_host = "0.0.0.0" if bind_lan else "127.0.0.1"
    server = ThreadingHTTPServer((bind_host, port), create_bridge_handler(allowed))
    logger.info("Mousaad Network Local Bridge listening on http://%s:%d", bind_host, port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
