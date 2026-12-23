"""NetWatch Local Agent CLI & watchdog entry point (--demo, --setup, --headless, --install-autostart)."""

from __future__ import annotations

import argparse
import logging
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict

from .backup_manager import MikroTikBackupManager
from .crypto_store import EncryptedConfigStore, run_setup_wizard
from .debounce import (
    DebounceState,
    detect_bulk_client_drop,
    detect_reboot,
    evaluate_debounce,
    evaluate_thresholds,
)
from .firebase_sync import FirebaseSync
from .local_bridge import run_local_bridge
from .pollers import DevicePoller
from .retention import run_firestore_retention
from .simulator import DEMO_DEVICES, DemoSimulator
from .telegram_notifier import TelegramNotifier
from .tray_app import AgentTrayIcon, configure_logging, register_windows_autostart

logger = logging.getLogger("netwatch.main")


class NetWatchRunner:
    def __init__(self, config: Dict[str, Any], demo: bool = False) -> None:
        self.config = config
        self.demo = demo
        self.stop_event = threading.Event()
        self.paused = False
        self.healthy = True

        self.debounce: Dict[str, DebounceState] = {}
        self.down_since: Dict[str, float] = {}
        self.prev_uptime: Dict[str, int] = {}
        self.prev_clients_by_dev: Dict[str, set[str]] = {}
        self.last_retention_ts = 0.0
        self.last_backup_day = ""
        self.last_summary_day = ""

        self.telegram = TelegramNotifier(
            config.get("telegram_bot_token", ""),
            config.get("telegram_chat_id", ""),
        )
        self.backup_mgr = MikroTikBackupManager(
            Path(config.get("backup_dir", "backups")),
            keep_last=int(config.get("backup_retention_per_device", 30)),
        )
        self.poller = DevicePoller(config, Path(__file__).resolve().parent.parent / "oid_profiles.json")
        self.simulator = DemoSimulator()
        self.sync: FirebaseSync | None = None
        if config.get("firebase_service_account_path") and Path(config["firebase_service_account_path"]).exists():
            self.sync = FirebaseSync(config)

    def toggle_pause(self) -> bool:
        self.paused = not self.paused
        logger.info("Agent paused=%s", self.paused)
        return self.paused

    def stop(self) -> None:
        self.stop_event.set()

    def run_cycle(self) -> None:
        if self.demo:
            states, clients = self.simulator.step()
            logger.info(
                "[DEMO tick %d] Simulated %d devices (%d down) and %d clients.",
                self.simulator.tick_count,
                len(states),
                sum(1 for s in states if s["status"] == "down"),
                len(clients),
            )
            if self.sync:
                # Seed demo devices once on tick 1
                if self.simulator.tick_count == 1:
                    batch = self.sync.db.batch()
                    for d in DEMO_DEVICES:
                        payload = {k: v for k, v in d.items() if k != "id"}
                        batch.set(self.sync.db.collection("devices").document(d["id"]), payload, merge=True)
                    batch.commit()
                self.sync.write_states_and_metrics(states)
                self.sync.write_clients_batch(clients)
                self.sync.write_heartbeat("demo", self.paused, len(DEMO_DEVICES))
            return

        if not self.sync:
            logger.warning("Firebase service account not configured; run with --setup or --demo.")
            return

        devices = self.sync.fetch_devices()
        settings = self.sync.fetch_settings()
        tg_enabled = bool(settings.get("telegramEnabled", True))
        devices_by_id = {d["id"]: d for d in devices}

        # Execute pending admin commands first
        self.sync.process_pending_commands(devices_by_id, self.poller, self.backup_mgr)

        # Poll all enabled devices with staggered thread pool
        results = self.poller.poll_batch(devices)
        now_iso = datetime.now(timezone.utc).isoformat()
        now_ts = time.time()
        updates = []
        all_clients = []

        for dev, alive, telemetry, dev_clients in results:
            dev_id = dev["id"]
            maintenance = bool(dev.get("maintenanceMode", False))
            prev_db = self.debounce.get(dev_id, DebounceState())
            next_db, changed = evaluate_debounce(prev_db, alive, failure_threshold=3)
            self.debounce[dev_id] = next_db

            if changed and not maintenance:
                if next_db.status == "down":
                    self.down_since[dev_id] = now_ts
                    msg = f"انقطع الاتصال بالجهاز {dev['name']} ({dev['ip']}) في {dev['site']} بعد 3 محاولات فاشلة."
                    self.sync.write_alert(dev, "critical", "device_down", msg)
                    if tg_enabled:
                        self.telegram.notify_device_down(dev["name"], dev["ip"], dev["site"])
                elif next_db.status == "up" and dev_id in self.down_since:
                    downtime_min = max(1, int((now_ts - self.down_since.pop(dev_id)) / 60))
                    msg = f"عاد الجهاز {dev['name']} للعمل في {dev['site']} بعد انقطاع {downtime_min} دقيقة."
                    self.sync.write_alert(dev, "info", "device_recovered", msg)
                    if tg_enabled:
                        self.telegram.notify_device_recovered(dev["name"], dev["ip"], dev["site"], downtime_min)

            # Reboot detection
            curr_uptime = telemetry.get("uptimeSec")
            if curr_uptime is not None:
                if detect_reboot(self.prev_uptime.get(dev_id), int(curr_uptime)) and not maintenance:
                    self.sync.write_alert(
                        dev,
                        "warning",
                        "device_rebooted",
                        f"تم رصد إعادة تشغيل للجهاز {dev['name']} في {dev['site']}.",
                    )
                self.prev_uptime[dev_id] = int(curr_uptime)

            # Threshold alerts
            if next_db.status == "up" and not maintenance:
                for lvl, kind, msg in evaluate_thresholds(dev["name"], dev["site"], telemetry, settings):
                    self.sync.write_alert(dev, lvl, kind, msg)

            # Bulk client drop detection
            curr_ids = {c["id"] for c in dev_clients if c.get("online")}
            prev_ids = self.prev_clients_by_dev.get(dev_id, set())
            dropped = detect_bulk_client_drop(prev_ids, curr_ids, int(settings.get("bulkDropCount", 5)))
            if dropped > 0 and not maintenance:
                msg = f"انقطاع جماعي: فقدان {dropped} عملاء معاً على {dev['name']} ({dev['site']})."
                self.sync.write_alert(dev, "critical", "bulk_client_drop", msg)
                if tg_enabled:
                    self.telegram.send(f"⚠️ <b>انقطاع جماعي — NetWatch</b>\n{msg}", enabled=True)
            self.prev_clients_by_dev[dev_id] = curr_ids
            all_clients.extend(dev_clients)

            updates.append(
                {
                    "deviceId": dev_id,
                    "status": next_db.status,
                    **telemetry,
                    "lastSeen": now_iso,
                    "since": now_iso,
                }
            )

        self.sync.write_states_and_metrics(updates)
        self.sync.write_clients_batch(all_clients)
        self.sync.write_heartbeat("live", self.paused, len(devices))

        # Scheduled daily MikroTik backups (at 03:00 UTC) and daily Telegram summary
        today_tag = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        hour_now = datetime.now(timezone.utc).hour
        if hour_now == 3 and self.last_backup_day != today_tag:
            self.last_backup_day = today_tag
            from .backup_manager import upload_backup_to_cloud

            cloud_tg = bool(self.config.get("cloud_backup_telegram", True))
            drive_webhook = str(self.config.get("cloud_backup_drive_webhook", "") or "")
            enc_key = str(self.config.get("cloud_backup_encryption_key", "") or "")
            for dev in devices:
                if dev.get("type") == "mikrotik" and dev.get("enabled", True):
                    try:
                        metas = self.backup_mgr.backup_device(dev, self.poller._cred_for_mikrotik(dev["ip"]))
                        for m in metas:
                            local_path = m.pop("localPath", None)
                            if local_path and (cloud_tg or drive_webhook):
                                upload_backup_to_cloud(
                                    Path(local_path),
                                    dev["name"],
                                    telegram_notifier=self.telegram if cloud_tg else None,
                                    drive_webhook_url=drive_webhook,
                                    encryption_key=enc_key or None,
                                )
                        self.sync.write_backup_metadata(metas)
                    except Exception as exc:
                        logger.warning("Daily backup failed for %s: %s", dev["name"], exc)

        summary_hour = int(settings.get("dailySummaryHour", 8))
        if hour_now == summary_hour and self.last_summary_day != today_tag and tg_enabled:
            self.last_summary_day = today_tag
            down_count = sum(1 for u in updates if u["status"] == "down")
            uptime_pct = ((len(updates) - down_count) / max(1, len(updates))) * 100.0
            self.telegram.notify_daily_summary(uptime_pct, len(updates), down_count, 0, [])

        # Hourly metrics retention / downsampling check
        if now_ts - self.last_retention_ts >= 3600:
            self.last_retention_ts = now_ts
            try:
                run_firestore_retention(self.sync.db, list(devices_by_id.keys()))
            except Exception as exc:
                logger.warning("Retention job error: %s", exc)

    def loop_forever(self, interval_sec: int = 30) -> None:
        while not self.stop_event.is_set():
            if not self.paused:
                try:
                    self.run_cycle()
                    self.healthy = True
                except Exception as exc:
                    self.healthy = False
                    logger.exception("Unhandled error in polling cycle (auto-recovering): %s", exc)
            self.stop_event.wait(interval_sec)


def main() -> None:
    parser = argparse.ArgumentParser(description="NetWatch Local WISP Monitoring Agent")
    parser.add_argument("--demo", action="store_true", help="Run in simulation mode with fake WISP devices/clients")
    parser.add_argument("--setup", action="store_true", help="Run first-run encrypted config wizard")
    parser.add_argument("--headless", action="store_true", help="Run without system tray icon")
    parser.add_argument("--bridge", action="store_true", help="Start HTTP bridge (default 127.0.0.1:8787) for direct LAN MikroTik & User Manager access")
    parser.add_argument("--bridge-port", type=int, default=8787, help="Port for local bridge (default 8787)")
    parser.add_argument("--lan", action="store_true", help="Bind --bridge to 0.0.0.0 so Mousaad Network Android APK on the same WiFi can connect")
    parser.add_argument("--install-autostart", action="store_true", help="Register Windows auto-start on login")
    parser.add_argument("--config", default="config.enc", help="Path to encrypted local config file")
    parser.add_argument("--ticks", type=int, default=0, help="Run N cycles and exit (useful for testing)")
    args = parser.parse_args()

    if args.bridge:
        configure_logging(Path("logs"))
        run_local_bridge(port=args.bridge_port, bind_lan=args.lan)
        return

    if args.install_autostart:
        ok = register_windows_autostart(sys.executable)
        print("Windows auto-start registered." if ok else "Auto-start is only supported on Windows.")
        return

    store = EncryptedConfigStore(Path(args.config))
    if args.setup:
        run_setup_wizard(store)
        return

    if store.exists():
        config = store.load()
    elif args.demo:
        config = {
            "agent_id": "demo-agent-01",
            "dashboard_url": "http://localhost:3000/?demo=1",
            "log_dir": "logs",
            "backup_dir": "backups",
        }
    else:
        config = run_setup_wizard(store)

    configure_logging(Path(config.get("log_dir", "logs")))
    runner = NetWatchRunner(config, demo=args.demo)

    if args.ticks > 0:
        for _ in range(args.ticks):
            runner.run_cycle()
        return

    if args.headless or sys.platform != "win32":
        logger.info("Starting NetWatch Agent (headless=%s, demo=%s)", True, args.demo)
        try:
            runner.loop_forever(interval_sec=10 if args.demo else 30)
        except KeyboardInterrupt:
            runner.stop()
        return

    worker = threading.Thread(target=runner.loop_forever, kwargs={"interval_sec": 30}, daemon=True)
    worker.start()
    tray = AgentTrayIcon(
        dashboard_url=config.get("dashboard_url", "http://localhost:3000"),
        on_toggle_pause=runner.toggle_pause,
        on_exit=runner.stop,
    )
    tray.run()


if __name__ == "__main__":
    main()
