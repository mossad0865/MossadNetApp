"""Simulation mode (--demo) generating realistic WISP devices, telemetry, and clients without a physical network."""

from __future__ import annotations

import random
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Tuple

DEMO_DEVICES: List[Dict[str, Any]] = [
    {"id": "dev-core-01", "name": "CCR2116-Core-Main", "ip": "10.10.0.1", "type": "mikrotik", "role": "core", "site": "المركز الرئيسي", "parentId": None, "pollMode": "api", "enabled": True},
    {"id": "dev-twr-north", "name": "RB4011-Tower-North", "ip": "10.10.10.1", "type": "mikrotik", "role": "tower", "site": "برج الشمال", "parentId": "dev-core-01", "pollMode": "api", "enabled": True},
    {"id": "dev-twr-east", "name": "RB5009-Tower-East", "ip": "10.10.20.1", "type": "mikrotik", "role": "tower", "site": "برج الشرق", "parentId": "dev-core-01", "pollMode": "api", "enabled": True},
    {"id": "dev-ap-n1", "name": "Rocket5AC-North-Sec1", "ip": "10.10.10.11", "type": "ubnt", "role": "ap", "site": "برج الشمال", "parentId": "dev-twr-north", "pollMode": "snmp", "enabled": True},
    {"id": "dev-ap-e1", "name": "ePMP3000-East-Sec1", "ip": "10.10.20.11", "type": "cambium", "role": "ap", "site": "برج الشرق", "parentId": "dev-twr-east", "pollMode": "snmp", "enabled": True},
    {"id": "dev-cpe-101", "name": "LHG5-AlNoor-Clinic", "ip": "10.10.10.101", "type": "mikrotik", "role": "cpe", "site": "برج الشمال", "parentId": "dev-ap-n1", "pollMode": "api", "enabled": True},
]


class DemoSimulator:
    """Produces deterministic-feel WISP telemetry ticks for end-to-end testing."""

    def __init__(self, seed: int = 42) -> None:
        self.rng = random.Random(seed)
        self.start_ts = time.time()
        self.tick_count = 0

    def step(self) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        self.tick_count += 1
        now_iso = datetime.now(timezone.utc).isoformat()
        states: List[Dict[str, Any]] = []
        clients: List[Dict[str, Any]] = []

        for idx, dev in enumerate(DEMO_DEVICES):
            # Simulate occasional outage on the last CPE during ticks 4..6
            is_down = dev["id"] == "dev-cpe-101" and 4 <= (self.tick_count % 12) <= 6
            base_lat = 2.0 + idx * 3.5
            lat = 0.0 if is_down else round(base_lat + self.rng.uniform(-0.8, 3.2), 1)
            cpu = None if is_down else int(min(98, max(12, 28 + idx * 7 + self.rng.randint(-5, 10))))
            rx_bps = 0 if is_down else int((650_000_000 / (idx + 1)) * self.rng.uniform(0.85, 1.15))
            tx_bps = int(rx_bps * 0.24)
            sig = -60 - idx * 3 + self.rng.randint(-2, 2) if dev["role"] in ("ap", "cpe") else None
            clients_online = 0 if is_down else max(1, 35 - idx * 5)

            states.append(
                {
                    "deviceId": dev["id"],
                    "status": "down" if is_down else "up",
                    "latencyMs": lat,
                    "packetLoss": 100.0 if is_down else 0.0,
                    "cpu": cpu,
                    "memPct": None if is_down else 45 + idx * 3,
                    "temp": None if is_down else 42 + idx * 2,
                    "uptimeSec": 0 if is_down else int(86400 * (idx + 2) + (time.time() - self.start_ts)),
                    "rxBps": rx_bps,
                    "txBps": tx_bps,
                    "signalDbm": sig,
                    "ccq": None if sig is None else max(65, 98 - idx * 4),
                    "clientsOnline": clients_online,
                    "lastSeen": now_iso,
                    "since": now_iso,
                }
            )

        for i in range(1, 9):
            clients.append(
                {
                    "id": f"sim-cli-{i:02d}",
                    "deviceId": DEMO_DEVICES[i % 3]["id"],
                    "name": f"subscriber_{i:02d}",
                    "kind": "pppoe" if i % 3 != 0 else "hotspot",
                    "ip": f"100.64.10.{10 + i}",
                    "mac": f"C4:AD:34:00:11:{i:02X}",
                    "profile": "Fiber-50M" if i % 2 == 0 else "Home-20M",
                    "uptime": f"{i}d 04:12:00",
                    "signalDbm": -62 - (i * 2),
                    "ccq": max(70, 97 - i * 2),
                    "online": True,
                    "disabled": False,
                    "rxBytes": i * 45_000_000_000,
                    "txBytes": i * 8_000_000_000,
                    "updatedAt": now_iso,
                }
            )

        return states, clients
