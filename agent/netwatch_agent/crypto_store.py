"""Encrypted local configuration store using Fernet (with Windows DPAPI key wrapping)."""

from __future__ import annotations

import base64
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict

try:
    from cryptography.fernet import Fernet
except ImportError:  # pragma: no cover - optional in bare test envs
    Fernet = None  # type: ignore


def _dpapi_protect(raw: bytes) -> bytes:
    """Encrypt bytes using Windows DPAPI (CurrentUser scope) when on Windows."""
    if sys.platform != "win32":
        return raw
    import ctypes
    from ctypes import wintypes

    class DATA_BLOB(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    blob_in = DATA_BLOB(len(raw), ctypes.create_string_buffer(raw, len(raw)))
    blob_out = DATA_BLOB()
    if not crypt32.CryptProtectData(
        ctypes.byref(blob_in), "NetWatchKey", None, None, None, 0, ctypes.byref(blob_out)
    ):
        raise RuntimeError("Windows DPAPI CryptProtectData failed")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


def _dpapi_unprotect(protected: bytes) -> bytes:
    """Decrypt Windows DPAPI protected bytes."""
    if sys.platform != "win32":
        return protected
    import ctypes
    from ctypes import wintypes

    class DATA_BLOB(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    blob_in = DATA_BLOB(len(protected), ctypes.create_string_buffer(protected, len(protected)))
    blob_out = DATA_BLOB()
    if not crypt32.CryptUnprotectData(
        ctypes.byref(blob_in), None, None, None, None, 0, ctypes.byref(blob_out)
    ):
        raise RuntimeError("Windows DPAPI CryptUnprotectData failed")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


class EncryptedConfigStore:
    """Stores device credentials, service account path, and Telegram secrets locally only."""

    def __init__(self, config_path: Path, key_path: Path | None = None) -> None:
        self.config_path = config_path
        self.key_path = key_path or config_path.with_suffix(".key")

    def _load_or_create_key(self) -> bytes:
        if self.key_path.exists():
            raw = self.key_path.read_bytes()
            return _dpapi_unprotect(raw)
        if Fernet is None:
            raise RuntimeError("cryptography package is required for encrypted storage")
        key = Fernet.generate_key()
        self.key_path.parent.mkdir(parents=True, exist_ok=True)
        self.key_path.write_bytes(_dpapi_protect(key))
        try:
            os.chmod(self.key_path, 0o600)
        except OSError:
            pass
        return key

    def save(self, data: Dict[str, Any]) -> None:
        if Fernet is None:
            raise RuntimeError("cryptography package is required to save encrypted config")
        key = self._load_or_create_key()
        token = Fernet(key).encrypt(json.dumps(data, ensure_ascii=False).encode("utf-8"))
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        self.config_path.write_bytes(token)
        try:
            os.chmod(self.config_path, 0o600)
        except OSError:
            pass

    def load(self) -> Dict[str, Any]:
        if not self.config_path.exists():
            raise FileNotFoundError(f"Config not found at {self.config_path}")
        if Fernet is None:
            raise RuntimeError("cryptography package is required to read encrypted config")
        key = self._load_or_create_key()
        raw = Fernet(key).decrypt(self.config_path.read_bytes())
        return json.loads(raw.decode("utf-8"))

    def exists(self) -> bool:
        return self.config_path.exists()


def run_setup_wizard(store: EncryptedConfigStore) -> Dict[str, Any]:
    """Interactive first-run CLI wizard to capture local secrets safely."""
    print("=== NetWatch Local Agent First-Run Setup ===")
    print("All secrets entered here are encrypted locally and NEVER sent to Firestore.\n")

    sa_path = input("Firebase Service Account JSON path: ").strip()
    db_id = input("Firestore Database ID [(default)]: ").strip() or "(default)"
    dashboard_url = input("Web Dashboard URL [https://localhost:3000]: ").strip() or "http://localhost:3000"
    tg_token = input("Telegram Bot Token (leave blank to skip): ").strip()
    tg_chat = input("Telegram Chat ID (leave blank to skip): ").strip()
    mk_user = input("Default MikroTik API username [netwatch_ro]: ").strip() or "netwatch_ro"
    mk_pass = input("Default MikroTik API password: ").strip()
    snmp_comm = input("Default SNMP v2c community [public]: ").strip() or "public"

    cfg: Dict[str, Any] = {
        "agent_id": os.environ.get("COMPUTERNAME", "netwatch-agent"),
        "dashboard_url": dashboard_url,
        "firebase_service_account_path": sa_path,
        "firestore_database_id": db_id,
        "telegram_bot_token": tg_token,
        "telegram_chat_id": tg_chat,
        "backup_dir": str(Path.home() / "NetWatch" / "backups"),
        "backup_retention_per_device": 30,
        "log_dir": str(Path.home() / "NetWatch" / "logs"),
        "credentials": {
            "default_mikrotik": {
                "username": mk_user,
                "password": mk_pass,
                "api_port": 8728,
                "use_tls": False,
                "ssh_port": 22,
            },
            "default_snmp": {
                "community": snmp_comm,
                "port": 161,
            },
            "per_device": {},
        },
    }
    store.save(cfg)
    print(f"\nEncrypted configuration saved to {store.config_path}")
    return cfg
