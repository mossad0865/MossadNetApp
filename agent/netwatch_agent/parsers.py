"""Pure parsing utilities for RouterOS API responses and SNMP counter math."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

_UPTIME_PATTERN = re.compile(
    r"(?:(?P<w>\d+)w)?(?:(?P<d>\d+)d)?(?:(?P<h>\d+)h)?(?:(?P<m>\d+)m)?(?:(?P<s>\d+)s)?"
)


def parse_routeros_uptime(raw: str | int | None) -> int:
    """Convert RouterOS duration strings like '2w3d4h5m6s' into integer seconds."""
    if raw is None:
        return 0
    if isinstance(raw, (int, float)):
        return max(0, int(raw))
    text = str(raw).strip()
    if not text:
        return 0
    if text.isdigit():
        return int(text)
    match = _UPTIME_PATTERN.fullmatch(text)
    if not match:
        return 0
    weeks = int(match.group("w") or 0)
    days = int(match.group("d") or 0)
    hours = int(match.group("h") or 0)
    minutes = int(match.group("m") or 0)
    seconds = int(match.group("s") or 0)
    return weeks * 604800 + days * 86400 + hours * 3600 + minutes * 60 + seconds


def compute_snmp_rate_bps(
    prev_octets: int,
    curr_octets: int,
    delta_sec: float,
    counter_bits: int = 32,
) -> int:
    """Compute interface rate in bits/sec from SNMP octet counters with wrap handling."""
    if delta_sec <= 0:
        return 0
    delta = curr_octets - prev_octets
    if delta < 0:
        wrap = 2**64 if counter_bits == 64 else 2**32
        delta += wrap
    return max(0, int(round((delta * 8) / delta_sec)))


def parse_routeros_resource(resource: Dict[str, Any], health: List[Dict[str, Any]] | None = None) -> Dict[str, Optional[float]]:
    """Extract CPU %, memory %, uptime seconds, and temperature from RouterOS API dicts."""
    cpu = float(resource.get("cpu-load", 0)) if "cpu-load" in resource else None
    total_mem = float(resource.get("total-memory", 0) or 0)
    free_mem = float(resource.get("free-memory", 0) or 0)
    mem_pct = round(((total_mem - free_mem) / total_mem) * 100, 1) if total_mem > 0 else None
    uptime_sec = parse_routeros_uptime(resource.get("uptime"))

    temp: Optional[float] = None
    if health:
        for row in health:
            # RouterOS 7 format: [{"name": "temperature", "value": "44"}]
            if str(row.get("name", "")).lower() in ("temperature", "cpu-temperature", "board-temperature1"):
                try:
                    temp = float(row["value"])
                    break
                except (KeyError, ValueError, TypeError):
                    pass
            # RouterOS 6 format: [{"temperature": 44}]
            if "temperature" in row:
                try:
                    temp = float(row["temperature"])
                    break
                except (ValueError, TypeError):
                    pass

    return {
        "cpu": cpu,
        "memPct": mem_pct,
        "uptimeSec": float(uptime_sec),
        "temp": temp,
    }


def parse_routeros_signal(raw: str | int | None) -> Optional[int]:
    """Parse RouterOS signal strings such as '-64@6Mbps' or '-72' into integer dBm."""
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        return int(raw)
    head = str(raw).split("@")[0].split("/")[0].strip()
    try:
        return int(float(head))
    except ValueError:
        return None


def parse_routeros_wireless_clients(
    device_id: str,
    rows: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Normalize RouterOS v6 (/interface/wireless/registration-table) or v7 (/interface/wifi/registration-table)."""
    clients: List[Dict[str, Any]] = []
    for row in rows:
        mac = str(row.get("mac-address", "")).upper()
        if not mac:
            continue
        signal = parse_routeros_signal(row.get("signal-strength") or row.get("signal"))
        ccq_raw = row.get("tx-ccq") or row.get("rx-ccq")
        ccq = int(ccq_raw) if ccq_raw is not None and str(ccq_raw).isdigit() else None
        bytes_field = str(row.get("bytes", "0,0"))
        parts = bytes_field.split(",")
        tx_b = int(parts[0]) if len(parts) > 0 and parts[0].isdigit() else int(row.get("tx-bytes", 0) or 0)
        rx_b = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else int(row.get("rx-bytes", 0) or 0)
        clients.append(
            {
                "id": f"{device_id}_wl_{mac.replace(':', '')}",
                "deviceId": device_id,
                "name": str(row.get("comment") or row.get("radio-name") or mac),
                "kind": "wireless",
                "ip": str(row.get("last-ip", "")),
                "mac": mac,
                "profile": str(row.get("interface", "wlan")),
                "uptime": str(row.get("uptime", "0s")),
                "signalDbm": signal,
                "ccq": ccq,
                "online": True,
                "disabled": False,
                "rxBytes": rx_b,
                "txBytes": tx_b,
            }
        )
    return clients
