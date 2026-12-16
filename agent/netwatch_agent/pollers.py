"""Device pollers: ICMP ping, MikroTik RouterOS API (connection reuse + per-router lock), and SNMP v2c."""

from __future__ import annotations

import json
import logging
import random
import ssl
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from .parsers import (
    compute_snmp_rate_bps,
    parse_routeros_resource,
    parse_routeros_wireless_clients,
)

logger = logging.getLogger("netwatch.pollers")


class RouterOSPool:
    """Reuses RouterOS API connections and guarantees at most 1 active query per router."""

    def __init__(self) -> None:
        self._locks: Dict[str, threading.Lock] = {}
        self._conns: Dict[str, Any] = {}
        self._guard = threading.Lock()

    def _lock_for(self, ip: str) -> threading.Lock:
        with self._guard:
            if ip not in self._locks:
                self._locks[ip] = threading.Lock()
            return self._locks[ip]

    def _connect(self, ip: str, cred: Dict[str, Any]) -> Any:
        import librouteros  # type: ignore

        port = int(cred.get("api_port", 8729 if cred.get("use_tls") else 8728))
        kwargs: Dict[str, Any] = {
            "username": cred.get("username", "netwatch_ro"),
            "password": cred.get("password", ""),
            "host": ip,
            "port": port,
            "timeout": 8,
        }
        if cred.get("use_tls"):
            ctx = ssl.create_default_context()
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
            kwargs["ssl_wrapper"] = ctx.wrap_socket
        return librouteros.connect(**kwargs)

    def execute(self, ip: str, cred: Dict[str, Any], fn: Callable[[Any], Any]) -> Any:
        lock = self._lock_for(ip)
        with lock:
            api = self._conns.get(ip)
            try:
                if api is None:
                    api = self._connect(ip, cred)
                    self._conns[ip] = api
                return fn(api)
            except Exception:
                # Drop stale connection and retry once cleanly
                self._close_locked(ip)
                api = self._connect(ip, cred)
                self._conns[ip] = api
                return fn(api)

    def _close_locked(self, ip: str) -> None:
        api = self._conns.pop(ip, None)
        if api is not None:
            try:
                api.close()
            except Exception:
                pass


class DevicePoller:
    """Executes ping, MikroTik API, and SNMP v2c polls with graceful fallback to ping."""

    def __init__(self, config: Dict[str, Any], oid_profiles_path: Path) -> None:
        self.config = config
        self.ros_pool = RouterOSPool()
        self.oid_profiles: Dict[str, Dict[str, str]] = (
            json.loads(oid_profiles_path.read_text(encoding="utf-8"))
            if oid_profiles_path.exists()
            else {}
        )
        # Stores (timestamp, in_octets, out_octets) per device_id for SNMP rate calculation
        self._snmp_prev: Dict[str, Tuple[float, int, int]] = {}
        self._prev_lock = threading.Lock()

    def _cred_for_mikrotik(self, ip: str) -> Dict[str, Any]:
        creds = self.config.get("credentials", {})
        per_dev = creds.get("per_device", {}).get(ip, {})
        merged = dict(creds.get("default_mikrotik", {}))
        merged.update(per_dev)
        return merged

    def _cred_for_snmp(self, ip: str) -> Dict[str, Any]:
        creds = self.config.get("credentials", {})
        per_dev = creds.get("per_device", {}).get(ip, {})
        merged = dict(creds.get("default_snmp", {}))
        merged.update(per_dev)
        return merged

    def ping_device(self, ip: str) -> Tuple[bool, float, float]:
        """Return (is_alive, avg_rtt_ms, packet_loss_pct)."""
        try:
            from icmplib import ping  # type: ignore

            host = ping(ip, count=3, interval=0.25, timeout=2, privileged=False)
            return bool(host.is_alive), round(float(host.avg_rtt), 1), round(float(host.packet_loss) * 100, 1)
        except Exception as exc:
            logger.debug("Ping failed for %s: %s", ip, exc)
            return False, 0.0, 100.0

    def poll_mikrotik(self, device: Dict[str, Any]) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
        """Collect system metrics, interface rates, PPPoE, Hotspot, and wireless clients."""
        ip = device["ip"]
        dev_id = device["id"]
        cred = self._cred_for_mikrotik(ip)

        def _query(api: Any) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
            res_rows = list(api.path("system", "resource"))
            health_rows: List[Dict[str, Any]] = []
            try:
                health_rows = list(api.path("system", "health"))
            except Exception:
                pass
            parsed = parse_routeros_resource(res_rows[0] if res_rows else {}, health_rows)

            rx_bps = 0
            tx_bps = 0
            try:
                ifaces = list(api.path("interface"))
                for iface in ifaces:
                    if iface.get("running") and not iface.get("disabled"):
                        rx_bps += int(iface.get("rx-bits-per-second", 0) or 0)
                        tx_bps += int(iface.get("tx-bits-per-second", 0) or 0)
            except Exception:
                pass

            clients: List[Dict[str, Any]] = []
            try:
                for row in api.path("ppp", "active"):
                    name = str(row.get("name", ""))
                    clients.append(
                        {
                            "id": f"{dev_id}_ppp_{name}",
                            "deviceId": dev_id,
                            "name": name,
                            "kind": "pppoe",
                            "ip": str(row.get("address", "")),
                            "mac": str(row.get("caller-id", "")).upper(),
                            "profile": str(row.get("service", "pppoe")),
                            "uptime": str(row.get("uptime", "0s")),
                            "online": True,
                            "disabled": False,
                            "rxBytes": int(row.get("bytes-in", 0) or 0),
                            "txBytes": int(row.get("bytes-out", 0) or 0),
                        }
                    )
            except Exception:
                pass

            try:
                for row in api.path("ip", "hotspot", "active"):
                    name = str(row.get("user", ""))
                    clients.append(
                        {
                            "id": f"{dev_id}_hs_{name}",
                            "deviceId": dev_id,
                            "name": name,
                            "kind": "hotspot",
                            "ip": str(row.get("address", "")),
                            "mac": str(row.get("mac-address", "")).upper(),
                            "profile": str(row.get("server", "hotspot")),
                            "uptime": str(row.get("uptime", "0s")),
                            "online": True,
                            "disabled": False,
                            "rxBytes": int(row.get("bytes-in", 0) or 0),
                            "txBytes": int(row.get("bytes-out", 0) or 0),
                        }
                    )
            except Exception:
                pass

            # Wireless (RouterOS 6) or WiFi (RouterOS 7) registration table
            wl_rows: List[Dict[str, Any]] = []
            for path in (("interface", "wireless", "registration-table"), ("interface", "wifi", "registration-table")):
                try:
                    wl_rows = list(api.path(*path))
                    if wl_rows:
                        break
                except Exception:
                    continue
            clients.extend(parse_routeros_wireless_clients(dev_id, wl_rows))

            metrics = {
                **parsed,
                "rxBps": rx_bps,
                "txBps": tx_bps,
                "clientsOnline": len(clients),
            }
            return metrics, clients

        return self.ros_pool.execute(ip, cred, _query)

    def poll_snmp(self, device: Dict[str, Any]) -> Dict[str, Any]:
        """Poll SNMP v2c using configurable vendor OID profiles with 32/64-bit wrap math."""
        from pysnmp.hlapi import (  # type: ignore
            CommunityData,
            ContextData,
            ObjectIdentity,
            ObjectType,
            SnmpEngine,
            UdpTransportTarget,
            getCmd,
        )

        ip = device["ip"]
        dev_type = device.get("type", "other")
        cred = self._cred_for_snmp(ip)
        community = cred.get("community", "public")
        port = int(cred.get("port", 161))

        common = self.oid_profiles.get("common", {})
        vendor = self.oid_profiles.get(dev_type, {})

        def snmp_get(oid: str) -> Optional[int]:
            iterator = getCmd(
                SnmpEngine(),
                CommunityData(community, mpModel=1),
                UdpTransportTarget((ip, port), timeout=2.5, retries=1),
                ContextData(),
                ObjectType(ObjectIdentity(oid)),
            )
            err_ind, err_stat, _, var_binds = next(iterator)
            if err_ind or err_stat or not var_binds:
                return None
            try:
                return int(var_binds[0][1])
            except (ValueError, TypeError):
                return None

        uptime_ticks = snmp_get(common.get("sysUpTime", "1.3.6.1.2.1.1.3.0"))
        uptime_sec = int(uptime_ticks / 100) if uptime_ticks is not None else None

        in_octets = snmp_get(f"{common.get('ifHCInOctets', '1.3.6.1.2.1.31.1.1.1.6')}.1")
        out_octets = snmp_get(f"{common.get('ifHCOutOctets', '1.3.6.1.2.1.31.1.1.1.10')}.1")
        bits = 64
        if in_octets is None or out_octets is None:
            in_octets = snmp_get(f"{common.get('ifInOctets', '1.3.6.1.2.1.2.2.1.10')}.1")
            out_octets = snmp_get(f"{common.get('ifOutOctets', '1.3.6.1.2.1.2.2.1.16')}.1")
            bits = 32

        now = time.monotonic()
        rx_bps = 0
        tx_bps = 0
        if in_octets is not None and out_octets is not None:
            with self._prev_lock:
                prev = self._snmp_prev.get(device["id"])
                self._snmp_prev[device["id"]] = (now, in_octets, out_octets)
            if prev is not None:
                delta_sec = now - prev[0]
                rx_bps = compute_snmp_rate_bps(prev[1], in_octets, delta_sec, bits)
                tx_bps = compute_snmp_rate_bps(prev[2], out_octets, delta_sec, bits)

        result: Dict[str, Any] = {
            "uptimeSec": uptime_sec,
            "rxBps": rx_bps,
            "txBps": tx_bps,
        }
        for key in ("cpuLoad", "signalDbm", "noiseDbm", "ccq", "stationsCount", "tempC"):
            oid = vendor.get(key)
            if oid:
                val = snmp_get(oid)
                if val is not None:
                    mapped = "cpu" if key == "cpuLoad" else "clientsOnline" if key == "stationsCount" else "temp" if key == "tempC" else key
                    result[mapped] = val
        return result

    def poll_one(self, device: Dict[str, Any]) -> Tuple[bool, Dict[str, Any], List[Dict[str, Any]]]:
        """Never raises: returns (alive, telemetry_dict, clients_list)."""
        # Small stagger jitter so routers are never blasted simultaneously
        time.sleep(random.uniform(0.02, 0.35))
        alive, latency_ms, packet_loss = self.ping_device(device["ip"])
        telemetry: Dict[str, Any] = {
            "latencyMs": latency_ms,
            "packetLoss": packet_loss,
            "rxBps": 0,
            "txBps": 0,
            "clientsOnline": 0,
        }
        clients: List[Dict[str, Any]] = []
        if not alive:
            return False, telemetry, clients

        mode = device.get("pollMode", "ping")
        try:
            if mode == "api" and device.get("type") == "mikrotik":
                mk_metrics, clients = self.poll_mikrotik(device)
                telemetry.update(mk_metrics)
            elif mode == "snmp":
                snmp_metrics = self.poll_snmp(device)
                telemetry.update(snmp_metrics)
        except Exception as exc:
            # Graceful fallback to ping-only result so a dead API or bad credential never crashes the agent
            logger.warning("Extended poll (%s) failed for %s (%s); keeping ping telemetry: %s", mode, device["name"], device["ip"], exc)

        return True, telemetry, clients

    def poll_batch(self, devices: List[Dict[str, Any]], max_workers: int = 16) -> List[Tuple[Dict[str, Any], bool, Dict[str, Any], List[Dict[str, Any]]]]:
        results = []
        with ThreadPoolExecutor(max_workers=min(max_workers, max(1, len(devices)))) as pool:
            futs = [(dev, pool.submit(self.poll_one, dev)) for dev in devices if dev.get("enabled", True)]
            for dev, fut in futs:
                try:
                    alive, telemetry, clients = fut.result(timeout=20)
                    results.append((dev, alive, telemetry, clients))
                except Exception as exc:
                    logger.error("Unexpected poller error for %s: %s", dev.get("name"), exc)
                    results.append((dev, False, {"latencyMs": 0.0, "packetLoss": 100.0}, []))
        return results
