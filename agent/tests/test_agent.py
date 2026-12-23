"""Unit tests for NetWatch Local Agent parsers, debounce logic, retention, and simulator."""

import unittest

from netwatch_agent.debounce import (
    DebounceState,
    detect_bulk_client_drop,
    detect_reboot,
    evaluate_debounce,
    evaluate_thresholds,
)
from netwatch_agent.parsers import (
    compute_snmp_rate_bps,
    parse_routeros_resource,
    parse_routeros_signal,
    parse_routeros_uptime,
    parse_routeros_wireless_clients,
)
from netwatch_agent.retention import downsample_points
from netwatch_agent.simulator import DemoSimulator


class TestAgentParsers(unittest.TestCase):
    def test_snmp_rate_and_32bit_wrap(self):
        self.assertEqual(compute_snmp_rate_bps(1000, 2000, 1.0, 32), 8000)
        near_max = (2**32) - 500
        self.assertEqual(compute_snmp_rate_bps(near_max, 500, 1.0, 32), 8000)

    def test_snmp_64bit_wrap(self):
        near_max = (2**64) - 1000
        self.assertEqual(compute_snmp_rate_bps(near_max, 1000, 2.0, 64), 8000)

    def test_routeros_uptime_parser(self):
        self.assertEqual(parse_routeros_uptime("1w2d3h4m5s"), 604800 + 172800 + 10800 + 240 + 5)
        self.assertEqual(parse_routeros_uptime("45m10s"), 2710)
        self.assertEqual(parse_routeros_uptime(None), 0)

    def test_routeros_resource_and_v7_health(self):
        res = {"cpu-load": "42", "total-memory": "1000", "free-memory": "400", "uptime": "1d2h"}
        health = [{"name": "temperature", "value": "47"}]
        parsed = parse_routeros_resource(res, health)
        self.assertEqual(parsed["cpu"], 42.0)
        self.assertEqual(parsed["memPct"], 60.0)
        self.assertEqual(parsed["temp"], 47.0)
        self.assertEqual(parsed["uptimeSec"], 93600.0)

    def test_routeros_signal_and_wireless_clients(self):
        self.assertEqual(parse_routeros_signal("-67@6Mbps"), -67)
        rows = [
            {
                "mac-address": "aa:bb:cc:dd:ee:ff",
                "signal-strength": "-71@HT20-4",
                "tx-ccq": "94",
                "bytes": "1000,5000",
                "comment": "CPE-North-1",
                "interface": "wlan1",
            }
        ]
        clients = parse_routeros_wireless_clients("dev-ap-1", rows)
        self.assertEqual(len(clients), 1)
        self.assertEqual(clients[0]["signalDbm"], -71)
        self.assertEqual(clients[0]["ccq"], 94)
        self.assertEqual(clients[0]["rxBytes"], 5000)


class TestDebounceAndAlerts(unittest.TestCase):
    def test_down_after_3_failures_up_after_1_success(self):
        st = DebounceState(status="up", consecutive_failures=0)
        st, ch = evaluate_debounce(st, False)
        self.assertFalse(ch)
        self.assertEqual(st.status, "up")
        st, ch = evaluate_debounce(st, False)
        self.assertFalse(ch)
        self.assertEqual(st.status, "up")
        st, ch = evaluate_debounce(st, False)
        self.assertTrue(ch)
        self.assertEqual(st.status, "down")
        st, ch = evaluate_debounce(st, True)
        self.assertTrue(ch)
        self.assertEqual(st.status, "up")
        self.assertEqual(st.consecutive_failures, 0)

    def test_reboot_and_bulk_drop_and_thresholds(self):
        self.assertTrue(detect_reboot(50000, 120))
        self.assertFalse(detect_reboot(50000, 50030))
        self.assertEqual(detect_bulk_client_drop({"a", "b", "c", "d", "e"}, {"a"}, 4), 4)
        self.assertEqual(detect_bulk_client_drop({"a", "b"}, {"a"}, 4), 0)

        alerts = evaluate_thresholds(
            "RB5009",
            "برج الشرق",
            {"cpu": 91.0, "signalDbm": -82.0, "latencyMs": 120.0, "packetLoss": 10.0},
            {"cpuThresholdPct": 85, "signalThresholdDbm": -75, "latencyThresholdMs": 80, "packetLossThresholdPct": 5},
        )
        self.assertEqual(len(alerts), 4)

    def test_retention_downsampling_and_simulator(self):
        pts = [
            {"ts": 1700000010, "latencyMs": 10, "rxBps": 1000, "txBps": 500, "cpu": 20, "memPct": 40},
            {"ts": 1700000040, "latencyMs": 20, "rxBps": 3000, "txBps": 1500, "cpu": 40, "memPct": 50},
        ]
        ds = downsample_points(pts, bucket_sec=300)
        self.assertEqual(len(ds), 1)
        self.assertEqual(ds[0]["latencyMs"], 15.0)
        self.assertEqual(ds[0]["rxBps"], 2000)
        self.assertTrue(ds[0]["downsampled"])

        sim = DemoSimulator(seed=7)
        states, clients = sim.step()
        self.assertGreaterEqual(len(states), 5)
        self.assertGreaterEqual(len(clients), 5)


class TestEncryptedCloudBackups(unittest.TestCase):
    def test_encrypt_decrypt_roundtrip_and_telegram_upload(self):
        import tempfile
        from pathlib import Path
        from netwatch_agent.backup_manager import (
            decrypt_backup_file,
            encrypt_backup_file,
            upload_backup_to_cloud,
        )

        class FakeTelegram:
            def __init__(self):
                self.uploads = []

            def send_document(self, path: str, caption: str = "", enabled: bool = True) -> bool:
                self.uploads.append((path, caption))
                return True

        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "core_router.rsc"
            original = b"/system identity set name=MossadNet-Core\n/ip address print\n"
            src.write_bytes(original)

            enc = encrypt_backup_file(src, "super-secret-wisp-key")
            self.assertTrue(enc.exists())
            self.assertNotEqual(enc.read_bytes(), original)
            self.assertEqual(decrypt_backup_file(enc, "super-secret-wisp-key"), original)

            with self.assertRaises(Exception):
                decrypt_backup_file(enc, "wrong-key")

            tg = FakeTelegram()
            res = upload_backup_to_cloud(
                src,
                "MossadNet-Core",
                telegram_notifier=tg,
                encryption_key="super-secret-wisp-key",
            )
            self.assertTrue(res["encrypted"])
            self.assertTrue(res["telegramSent"])
            self.assertEqual(len(tg.uploads), 1)
            self.assertTrue(tg.uploads[0][0].endswith(".rsc.enc"))


if __name__ == "__main__":
    unittest.main()
