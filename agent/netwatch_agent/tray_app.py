"""Windows System Tray UI (pystray), auto-start registry helper, and rotating logger."""

from __future__ import annotations

import logging
import sys
import webbrowser
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Callable


def configure_logging(log_dir: Path) -> None:
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "netwatch_agent.log"
    handler = RotatingFileHandler(log_file, maxBytes=5 * 1024 * 1024, backupCount=5, encoding="utf-8")
    formatter = logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    handler.setFormatter(formatter)

    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(handler)
    console = logging.StreamHandler()
    console.setFormatter(formatter)
    root.addHandler(console)


def register_windows_autostart(exe_path: str) -> bool:
    """Register NetWatch Agent in HKCU Run key so it starts automatically on Windows login."""
    if sys.platform != "win32":
        return False
    import winreg  # type: ignore

    key = winreg.OpenKey(
        winreg.HKEY_CURRENT_USER,
        r"Software\Microsoft\Windows\CurrentVersion\Run",
        0,
        winreg.KEY_SET_VALUE,
    )
    try:
        winreg.SetValueEx(key, "NetWatchAgent", 0, winreg.REG_SZ, f'"{exe_path}"')
        return True
    finally:
        winreg.CloseKey(key)


def _create_tray_image(healthy: bool):
    from PIL import Image, ImageDraw  # type: ignore

    img = Image.new("RGBA", (64, 64), (15, 23, 42, 255))
    draw = ImageDraw.Draw(img)
    color = (16, 185, 129, 255) if healthy else (225, 29, 72, 255)
    draw.ellipse((14, 14, 50, 50), fill=color)
    return img


class AgentTrayIcon:
    """Windows system tray icon showing green/red status with dashboard, pause, and exit controls."""

    def __init__(
        self,
        dashboard_url: str,
        on_toggle_pause: Callable[[], bool],
        on_exit: Callable[[], None],
    ) -> None:
        self.dashboard_url = dashboard_url
        self.on_toggle_pause = on_toggle_pause
        self.on_exit = on_exit
        self._icon = None
        self._paused = False

    def set_status(self, healthy: bool) -> None:
        if self._icon is not None:
            try:
                self._icon.icon = _create_tray_image(healthy)
            except Exception:
                pass

    def run(self) -> None:
        import pystray  # type: ignore

        def _open(_icon, _item):
            webbrowser.open(self.dashboard_url)

        def _pause(_icon, _item):
            self._paused = self.on_toggle_pause()

        def _quit(icon, _item):
            self.on_exit()
            icon.stop()

        menu = pystray.Menu(
            pystray.MenuItem("فتح لوحة التحكم (Open Dashboard)", _open),
            pystray.MenuItem(lambda _item: "استئناف (Resume)" if self._paused else "إيقاف مؤقت (Pause)", _pause),
            pystray.MenuItem("خروج (Exit)", _quit),
        )
        self._icon = pystray.Icon("NetWatch", _create_tray_image(True), "NetWatch Local Agent", menu)
        self._icon.run()
