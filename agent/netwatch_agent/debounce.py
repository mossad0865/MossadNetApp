"""DOWN/UP debounce state machine and network threshold / bulk-drop alert evaluators."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Optional, Set, Tuple


@dataclass
class DebounceState:
    status: str = "unknown"  # up | down | unknown
    consecutive_failures: int = 0


def evaluate_debounce(
    prev: DebounceState,
    ping_ok: bool,
    failure_threshold: int = 3,
) -> Tuple[DebounceState, bool]:
    """Mark device DOWN only after 3 consecutive failures, and UP after 1 success."""
    if ping_ok:
        changed = prev.status != "up"
        return DebounceState(status="up", consecutive_failures=0), changed

    failures = prev.consecutive_failures + 1
    if failures >= failure_threshold:
        changed = prev.status != "down"
        return DebounceState(status="down", consecutive_failures=failures), changed

    return DebounceState(status=prev.status, consecutive_failures=failures), False


def detect_reboot(prev_uptime_sec: Optional[int], curr_uptime_sec: Optional[int]) -> bool:
    """Return True when a device's uptime counter resets significantly backwards."""
    if prev_uptime_sec is None or curr_uptime_sec is None:
        return False
    return prev_uptime_sec > 300 and curr_uptime_sec < prev_uptime_sec - 60


def detect_bulk_client_drop(
    prev_online_ids: Set[str],
    curr_online_ids: Set[str],
    min_drop_count: int = 5,
) -> int:
    """Return count of clients dropped simultaneously if >= min_drop_count, else 0."""
    dropped = len(prev_online_ids - curr_online_ids)
    return dropped if dropped >= min_drop_count else 0


def evaluate_thresholds(
    device_name: str,
    site: str,
    state: Dict[str, Optional[float]],
    settings: Dict[str, float],
) -> List[Tuple[str, str, str]]:
    """Return list of (level, kind, arabic_message) alerts for threshold violations."""
    alerts: List[Tuple[str, str, str]] = []

    cpu = state.get("cpu")
    cpu_limit = settings.get("cpuThresholdPct", 85)
    if cpu is not None and cpu >= cpu_limit:
        alerts.append(
            ("warning", "high_cpu", f"استهلاك المعالج في {device_name} ({site}) وصل إلى {cpu:.0f}% (الحد {cpu_limit:.0f}%).")
        )

    signal = state.get("signalDbm")
    sig_limit = settings.get("signalThresholdDbm", -75)
    if signal is not None and signal <= sig_limit:
        alerts.append(
            ("warning", "weak_signal", f"ضعف إشارة لاسلكية على {device_name} ({site}): {signal:.0f} dBm (الحد {sig_limit:.0f} dBm).")
        )

    latency = state.get("latencyMs")
    lat_limit = settings.get("latencyThresholdMs", 80)
    if latency is not None and latency >= lat_limit:
        alerts.append(
            ("warning", "high_latency", f"ارتفاع زمن الاستجابة في {device_name} ({site}): {latency:.1f} ms.")
        )

    loss = state.get("packetLoss")
    loss_limit = settings.get("packetLossThresholdPct", 5)
    if loss is not None and 0 < loss < 100 and loss >= loss_limit:
        alerts.append(
            ("warning", "packet_loss", f"ارتفاع فقد الحزم في {device_name} ({site}): {loss:.1f}%.")
        )

    return alerts
