"""Arabic Telegram notifications via httpx (token stays strictly local on PC)."""

from __future__ import annotations

import logging
from typing import Any, Dict, List

logger = logging.getLogger("netwatch.telegram")


class TelegramNotifier:
    def __init__(self, bot_token: str, chat_id: str) -> None:
        self.bot_token = bot_token.strip()
        self.chat_id = chat_id.strip()

    @property
    def configured(self) -> bool:
        return bool(self.bot_token and self.chat_id and "REPLACE_WITH" not in self.bot_token)

    def send(self, text: str, enabled: bool = True) -> bool:
        if not enabled or not self.configured:
            return False
        try:
            import httpx  # type: ignore

            url = f"https://api.telegram.org/bot{self.bot_token}/sendMessage"
            resp = httpx.post(
                url,
                json={"chat_id": self.chat_id, "text": text, "parse_mode": "HTML"},
                timeout=8.0,
            )
            if resp.status_code != 200:
                logger.warning("Telegram API returned %s: %s", resp.status_code, resp.text)
                return False
            return True
        except Exception as exc:
            logger.warning("Telegram send failed: %s", exc)
            return False

    def notify_device_down(self, device_name: str, ip: str, site: str) -> bool:
        msg = (
            f"🔴 <b>انقطاع جهاز — NetWatch</b>\n"
            f"الجهاز: <b>{device_name}</b> ({ip})\n"
            f"الموقع: {site}\n"
            f"الحالة: غير متصل (بعد 3 محاولات فاشلة متتالية)"
        )
        return self.send(msg)

    def notify_device_recovered(self, device_name: str, ip: str, site: str, downtime_min: int) -> bool:
        msg = (
            f"🟢 <b>عودة جهاز للعمل — NetWatch</b>\n"
            f"الجهاز: <b>{device_name}</b> ({ip})\n"
            f"الموقع: {site}\n"
            f"مدة الانقطاع: {downtime_min} دقيقة"
        )
        return self.send(msg)

    def notify_daily_summary(
        self,
        uptime_pct: float,
        total_devices: int,
        down_count: int,
        new_alerts_count: int,
        worst_devices: List[Dict[str, Any]],
    ) -> bool:
        lines = [
            "📊 <b>الملخص اليومي لشبكة NetWatch</b>",
            f"نسبة الجاهزية العامة: <b>{uptime_pct:.2f}%</b>",
            f"إجمالي الأجهزة: {total_devices} | المنقطعة حالياً: {down_count}",
            f"التنبيهات الجديدة خلال 24 ساعة: {new_alerts_count}",
        ]
        if worst_devices:
            lines.append("\nأكثر الأجهزة تضرراً:")
            for w in worst_devices[:5]:
                lines.append(f"• {w['name']} ({w['site']}) — {w['reason']}")
        return self.send("\n".join(lines))

    def send_document(self, file_path: str, caption: str = "", enabled: bool = True) -> bool:
        """Upload a backup archive (e.g. .rsc.enc) to Telegram Bot via /sendDocument."""
        if not enabled or not self.configured:
            return False
        try:
            from pathlib import Path
            import httpx  # type: ignore

            p = Path(file_path)
            if not p.is_file():
                logger.warning("Telegram send_document skipped: file not found (%s)", file_path)
                return False

            url = f"https://api.telegram.org/bot{self.bot_token}/sendDocument"
            with p.open("rb") as fh:
                resp = httpx.post(
                    url,
                    data={"chat_id": self.chat_id, "caption": caption[:1000]},
                    files={"document": (p.name, fh, "application/octet-stream")},
                    timeout=30.0,
                )
            if resp.status_code != 200:
                logger.warning("Telegram sendDocument returned %s: %s", resp.status_code, resp.text)
                return False
            return True
        except Exception as exc:
            logger.warning("Telegram send_document failed: %s", exc)
            return False
