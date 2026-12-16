"""Metrics retention & 5-minute downsampling job (7d raw -> 90d 5-min averages -> prune)."""

from __future__ import annotations

import logging
import time
from collections import defaultdict
from typing import Any, Dict, List

logger = logging.getLogger("netwatch.retention")

RAW_RETENTION_SEC = 7 * 86400
DOWNSAMPLED_RETENTION_SEC = 90 * 86400
BUCKET_SEC = 300  # 5-minute averages


def downsample_points(points: List[Dict[str, Any]], bucket_sec: int = BUCKET_SEC) -> List[Dict[str, Any]]:
    """Group raw telemetry points into 5-minute buckets and compute averages."""
    buckets: Dict[int, List[Dict[str, Any]]] = defaultdict(list)
    for pt in points:
        ts = int(pt.get("ts", 0))
        if ts <= 0:
            continue
        bucket_ts = (ts // bucket_sec) * bucket_sec
        buckets[bucket_ts].append(pt)

    averaged: List[Dict[str, Any]] = []
    for bucket_ts, rows in sorted(buckets.items()):
        n = len(rows)
        averaged.append(
            {
                "ts": bucket_ts,
                "latencyMs": round(sum(float(r.get("latencyMs", 0)) for r in rows) / n, 1),
                "packetLoss": round(sum(float(r.get("packetLoss", 0)) for r in rows) / n, 1),
                "cpu": round(sum(float(r.get("cpu", 0) or 0) for r in rows) / n, 1),
                "memPct": round(sum(float(r.get("memPct", 0) or 0) for r in rows) / n, 1),
                "rxBps": int(sum(int(r.get("rxBps", 0) or 0) for r in rows) / n),
                "txBps": int(sum(int(r.get("txBps", 0) or 0) for r in rows) / n),
                "downsampled": True,
            }
        )
    return averaged


def run_firestore_retention(db: Any, device_ids: List[str]) -> None:
    """Downsample raw metrics older than 7 days and delete anything older than 90 days."""
    now = int(time.time())
    raw_cutoff = now - RAW_RETENTION_SEC
    prune_cutoff = now - DOWNSAMPLED_RETENTION_SEC

    for dev_id in device_ids:
        col = db.collection("metrics").document(dev_id).collection("points")
        # 1. Prune > 90 days
        old_docs = list(col.where("ts", "<", prune_cutoff).limit(400).stream())
        if old_docs:
            batch = db.batch()
            for d in old_docs:
                batch.delete(d.reference)
            batch.commit()

        # 2. Downsample raw points between 7d and 90d
        raw_docs = list(
            col.where("ts", "<", raw_cutoff)
            .where("downsampled", "==", False)
            .limit(400)
            .stream()
        )
        if not raw_docs:
            continue
        raw_rows = [d.to_dict() for d in raw_docs]
        buckets = downsample_points(raw_rows)
        batch = db.batch()
        for b in buckets:
            batch.set(col.document(str(b["ts"])), b)
        for d in raw_docs:
            batch.delete(d.reference)
        batch.commit()
        logger.info("Downsampled %d raw points -> %d buckets for %s", len(raw_docs), len(buckets), dev_id)
