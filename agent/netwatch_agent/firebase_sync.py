"""Firestore synchronization, quota-efficient delta batching, and remote command executor."""

from __future__ import annotations

import logging
import socket
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from . import __version__
from .backup_manager import MikroTikBackupManager
from .pollers import DevicePoller

logger = logging.getLogger("netwatch.firebase")


def should_write_device_state(
    prev: Optional[Dict[str, Any]],
    curr: Dict[str, Any],
    last_write_ts: float,
    now_ts: float,
    heartbeat_sec: float = 60.0,
) -> bool:
    """Write deviceState only on meaningful change or every 60s heartbeat to save Firestore quota."""
    if prev is None or (now_ts - last_write_ts) >= heartbeat_sec:
        return True
    if prev.get("status") != curr.get("status"):
        return True
    if abs(float(prev.get("latencyMs", 0)) - float(curr.get("latencyMs", 0))) >= 5.0:
        return True
    if abs(float(prev.get("cpu") or 0) - float(curr.get("cpu") or 0)) >= 8.0:
        return True
    if abs(int(prev.get("clientsOnline", 0)) - int(curr.get("clientsOnline", 0))) >= 2:
        return True
    return False


class FirebaseSync:
    def __init__(self, config: Dict[str, Any]) -> None:
        import firebase_admin  # type: ignore
        from firebase_admin import credentials, firestore  # type: ignore

        sa_path = config["firebase_service_account_path"]
        cred = credentials.Certificate(sa_path)
        if not firebase_admin._apps:
            firebase_admin.initialize_app(cred)
        db_id = config.get("firestore_database_id", "(default)")
        self.db = firestore.client(database_id=db_id) if db_id and db_id != "(default)" else firestore.client()
        self.agent_id = config.get("agent_id", socket.gethostname())
        self._last_state: Dict[str, Dict[str, Any]] = {}
        self._last_write_ts: Dict[str, float] = {}

    def fetch_devices(self) -> List[Dict[str, Any]]:
        docs = self.db.collection("devices").stream()
        return [{**d.to_dict(), "id": d.id} for d in docs]

    def fetch_settings(self) -> Dict[str, Any]:
        snap = self.db.collection("settings").document("main").get()
        return snap.to_dict() if snap.exists else {}

    def write_heartbeat(self, mode: str, paused: bool, devices_count: int) -> None:
        self.db.collection("agentStatus").document(self.agent_id).set(
            {
                "agentId": self.agent_id,
                "hostname": socket.gethostname(),
                "version": __version__,
                "mode": mode,
                "paused": paused,
                "devicesMonitored": devices_count,
                "lastHeartbeat": datetime.now(timezone.utc).isoformat(),
            }
        )

    def write_states_and_metrics(self, updates: List[Dict[str, Any]], write_metrics: bool = True) -> int:
        """Batch-write changed deviceState docs and metric points."""
        now_ts = time.time()
        batch = self.db.batch()
        ops = 0

        for item in updates:
            dev_id = item["deviceId"]
            if should_write_device_state(
                self._last_state.get(dev_id), item, self._last_write_ts.get(dev_id, 0.0), now_ts
            ):
                batch.set(self.db.collection("deviceState").document(dev_id), item)
                self._last_state[dev_id] = item
                self._last_write_ts[dev_id] = now_ts
                ops += 1

            if write_metrics:
                ts_int = int(now_ts)
                pt_ref = (
                    self.db.collection("metrics")
                    .document(dev_id)
                    .collection("points")
                    .document(str(ts_int))
                )
                batch.set(
                    pt_ref,
                    {
                        "ts": ts_int,
                        "latencyMs": item.get("latencyMs", 0),
                        "packetLoss": item.get("packetLoss", 0),
                        "cpu": item.get("cpu"),
                        "memPct": item.get("memPct"),
                        "rxBps": item.get("rxBps", 0),
                        "txBps": item.get("txBps", 0),
                        "downsampled": False,
                    },
                )
                ops += 1

            if ops >= 400:
                batch.commit()
                batch = self.db.batch()
                ops = 0

        if ops > 0:
            batch.commit()
        return ops

    def write_clients_batch(self, clients: List[Dict[str, Any]]) -> None:
        if not clients:
            return
        now_iso = datetime.now(timezone.utc).isoformat()
        batch = self.db.batch()
        ops = 0
        for c in clients:
            doc_id = c["id"]
            payload = {k: v for k, v in c.items() if k != "id"}
            payload["updatedAt"] = now_iso
            batch.set(self.db.collection("clients").document(doc_id), payload, merge=True)
            ops += 1
            if ops >= 400:
                batch.commit()
                batch = self.db.batch()
                ops = 0
        if ops > 0:
            batch.commit()

    def write_alert(self, device: Dict[str, Any], level: str, kind: str, message: str) -> None:
        self.db.collection("alerts").add(
            {
                "ts": datetime.now(timezone.utc).isoformat(),
                "deviceId": device["id"],
                "deviceName": device.get("name", ""),
                "site": device.get("site", ""),
                "level": level,
                "kind": kind,
                "message": message,
                "resolvedAt": None,
            }
        )

    def write_backup_metadata(self, meta_list: List[Dict[str, Any]]) -> None:
        batch = self.db.batch()
        for meta in meta_list:
            batch.set(self.db.collection("backups").document(), meta)
        batch.commit()

    def process_pending_commands(
        self,
        devices_by_id: Dict[str, Dict[str, Any]],
        poller: DevicePoller,
        backup_mgr: MikroTikBackupManager,
    ) -> None:
        pending = list(self.db.collection("commands").where("status", "==", "pending").limit(20).stream())
        for doc_snap in pending:
            cmd = doc_snap.to_dict()
            ref = doc_snap.reference
            ref.update({"status": "running"})
            dev = devices_by_id.get(cmd.get("deviceId", ""))
            if not dev:
                ref.update({"status": "failed", "result": "الجهاز غير موجود في قاعدة البيانات."})
                continue
            try:
                result_msg = self._execute_command(cmd, dev, poller, backup_mgr)
                ref.update({"status": "done", "result": result_msg})
            except Exception as exc:
                logger.error("Command %s failed: %s", doc_snap.id, exc)
                ref.update({"status": "failed", "result": f"فشل التنفيذ: {exc}"})

    def _execute_command(
        self,
        cmd: Dict[str, Any],
        dev: Dict[str, Any],
        poller: DevicePoller,
        backup_mgr: MikroTikBackupManager,
    ) -> str:
        ctype = cmd.get("type")
        params = cmd.get("params") or {}
        cred = poller._cred_for_mikrotik(dev["ip"])

        if ctype == "backup_now":
            metas = backup_mgr.backup_device(dev, cred, include_binary=bool(params.get("binary")))
            self.write_backup_metadata(metas)
            return f"تم حفظ {len(metas)} ملف نسخ احتياطي محلياً."

        if ctype == "reboot_device":
            poller.ros_pool.execute(dev["ip"], cred, lambda api: list(api.path("system")("reboot")))
            return "تم إرسال أمر إعادة التشغيل إلى الجهاز."

        client_name = str(params.get("clientName", ""))
        if ctype == "disconnect_client":
            def _dc(api: Any) -> int:
                removed = 0
                for row in api.path("ppp", "active"):
                    if row.get("name") == client_name:
                        api.path("ppp", "active").remove(row[".id"])
                        removed += 1
                return removed

            count = poller.ros_pool.execute(dev["ip"], cred, _dc)
            return f"تم قطع جلسة العميل {client_name} ({count})."

        if ctype in ("disable_client", "enable_client"):
            disabled_val = ctype == "disable_client"

            def _toggle(api: Any) -> None:
                for row in api.path("ppp", "secret"):
                    if row.get("name") == client_name:
                        api.path("ppp", "secret").update(**{".id": row[".id"], "disabled": disabled_val})
                if disabled_val:
                    for row in api.path("ppp", "active"):
                        if row.get("name") == client_name:
                            api.path("ppp", "active").remove(row[".id"])

            poller.ros_pool.execute(dev["ip"], cred, _toggle)
            return f"تم {'تعطيل' if disabled_val else 'تفعيل'} حساب {client_name}."

        if ctype == "change_profile":
            new_profile = str(params.get("profile", ""))

            def _profile(api: Any) -> None:
                for row in api.path("ppp", "secret"):
                    if row.get("name") == client_name:
                        api.path("ppp", "secret").update(**{".id": row[".id"], "profile": new_profile})

            poller.ros_pool.execute(dev["ip"], cred, _profile)
            return f"تم تغيير باقة {client_name} إلى {new_profile}."

        raise ValueError(f"Unsupported command type: {ctype}")
