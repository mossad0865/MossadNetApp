"""Scheduled & on-demand MikroTik SSH backups stored locally (keeping last 30 per device)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

logger = logging.getLogger("netwatch.backup")

_FALLBACK_MAGIC = b"MNENC1:"


def _derive_keystream(key_bytes: bytes, nonce: bytes, length: int) -> bytes:
    out = bytearray()
    counter = 0
    while len(out) < length:
        block = hashlib.sha256(key_bytes + nonce + counter.to_bytes(4, "big")).digest()
        out.extend(block)
        counter += 1
    return bytes(out[:length])


def encrypt_backup_file(source_path: Path, secret_key: str) -> Path:
    """Encrypt a MikroTik .rsc/.backup file to <name>.enc using Fernet (or authenticated SHA-256 fallback)."""
    raw = source_path.read_bytes()
    out_path = source_path.with_name(f"{source_path.name}.enc")
    key_str = (secret_key or "").strip()
    if not key_str:
        raise ValueError("Encryption secret key must not be empty")

    try:
        from cryptography.fernet import Fernet  # type: ignore

        try:
            f = Fernet(key_str.encode("utf-8"))
        except Exception:
            derived = base64.urlsafe_b64encode(hashlib.sha256(key_str.encode("utf-8")).digest())
            f = Fernet(derived)
        out_path.write_bytes(f.encrypt(raw))
        return out_path
    except ImportError:
        key_bytes = hashlib.sha256(key_str.encode("utf-8")).digest()
        nonce = os.urandom(16)
        ks = _derive_keystream(key_bytes, nonce, len(raw))
        cipher = bytes(a ^ b for a, b in zip(raw, ks))
        tag = hmac.new(key_bytes, nonce + cipher, hashlib.sha256).digest()
        out_path.write_bytes(_FALLBACK_MAGIC + nonce + tag + cipher)
        return out_path


def decrypt_backup_file(enc_path: Path, secret_key: str) -> bytes:
    """Decrypt a .enc archive produced by encrypt_backup_file()."""
    blob = enc_path.read_bytes()
    key_str = (secret_key or "").strip()
    if not key_str:
        raise ValueError("Encryption secret key must not be empty")

    if blob.startswith(_FALLBACK_MAGIC):
        body = blob[len(_FALLBACK_MAGIC) :]
        if len(body) < 48:
            raise ValueError("Corrupted encrypted backup file")
        nonce = body[:16]
        tag = body[16:48]
        cipher = body[48:]
        key_bytes = hashlib.sha256(key_str.encode("utf-8")).digest()
        expected = hmac.new(key_bytes, nonce + cipher, hashlib.sha256).digest()
        if not hmac.compare_digest(tag, expected):
            raise ValueError("Invalid encryption key or tampered backup file")
        ks = _derive_keystream(key_bytes, nonce, len(cipher))
        return bytes(a ^ b for a, b in zip(cipher, ks))

    from cryptography.fernet import Fernet  # type: ignore

    try:
        f = Fernet(key_str.encode("utf-8"))
    except Exception:
        derived = base64.urlsafe_b64encode(hashlib.sha256(key_str.encode("utf-8")).digest())
        f = Fernet(derived)
    return f.decrypt(blob)


def upload_backup_to_cloud(
    file_path: Path,
    device_name: str,
    telegram_notifier: Any = None,
    drive_webhook_url: str = "",
    encryption_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Optionally encrypt a backup archive and upload to Telegram Bot and/or Google Drive webhook."""
    target = file_path
    encrypted = False
    if encryption_key and encryption_key.strip():
        target = encrypt_backup_file(file_path, encryption_key)
        encrypted = True

    result: Dict[str, Any] = {
        "file": str(target),
        "encrypted": encrypted,
        "telegramSent": False,
        "driveUploaded": False,
    }

    caption = (
        f"🔐 نسخة احتياطية مشفّرة — {device_name} ({target.name})"
        if encrypted
        else f"💾 نسخة احتياطية — {device_name} ({target.name})"
    )

    if telegram_notifier is not None and hasattr(telegram_notifier, "send_document"):
        result["telegramSent"] = bool(telegram_notifier.send_document(str(target), caption=caption))

    clean_webhook = (drive_webhook_url or "").strip()
    if clean_webhook.startswith("https://"):
        try:
            import httpx  # type: ignore

            with target.open("rb") as fh:
                resp = httpx.post(
                    clean_webhook,
                    data={"deviceName": device_name, "encrypted": str(encrypted).lower()},
                    files={"file": (target.name, fh, "application/octet-stream")},
                    timeout=30.0,
                )
            result["driveUploaded"] = 200 <= resp.status_code < 300
        except Exception as exc:
            logger.warning("Cloud Drive webhook upload failed: %s", exc)

    return result


class MikroTikBackupManager:
    def __init__(self, backup_dir: Path, keep_last: int = 30) -> None:
        self.backup_dir = backup_dir
        self.keep_last = keep_last
        self.backup_dir.mkdir(parents=True, exist_ok=True)

    def backup_device(
        self,
        device: Dict[str, Any],
        cred: Dict[str, Any],
        include_binary: bool = False,
    ) -> List[Dict[str, Any]]:
        """Run `/export` over SSH via paramiko and optionally download binary `.backup`."""
        import paramiko  # type: ignore

        ip = device["ip"]
        name = "".join(c if c.isalnum() or c in "-_" else "_" for c in device["name"])
        dev_dir = self.backup_dir / name
        dev_dir.mkdir(parents=True, exist_ok=True)

        ts_iso = datetime.now(timezone.utc).isoformat()
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d_%H%M")
        saved_meta: List[Dict[str, Any]] = []

        ssh = paramiko.SSHClient()
        ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        try:
            ssh.connect(
                hostname=ip,
                port=int(cred.get("ssh_port", 22)),
                username=cred.get("username", "netwatch_ro"),
                password=cred.get("password", ""),
                timeout=12,
                allow_agent=False,
                look_for_keys=False,
            )

            # Text export (`/export`)
            _, stdout, _ = ssh.exec_command("/export terse show-sensitive")
            content = stdout.read()
            if not content:
                _, stdout2, _ = ssh.exec_command("/export terse")
                content = stdout2.read()

            export_file = dev_dir / f"{name}_{stamp}.rsc"
            export_file.write_bytes(content)
            saved_meta.append(
                {
                    "deviceId": device["id"],
                    "deviceName": device["name"],
                    "ts": ts_iso,
                    "filename": export_file.name,
                    "localPath": str(export_file),
                    "kind": "export",
                    "sizeBytes": export_file.stat().st_size,
                }
            )

            # Optional binary backup
            if include_binary:
                remote_name = f"netwatch_{stamp}"
                remote_file = f"{remote_name}.backup"
                _, b_stdout, _ = ssh.exec_command(f"/system backup save name={remote_name}")
                # Wait for RouterOS to finish writing the .backup file before SFTP download
                b_stdout.channel.recv_exit_status()
                sftp = ssh.open_sftp()
                try:
                    local_bin = dev_dir / f"{name}_{stamp}.backup"
                    sftp.get(remote_file, str(local_bin))
                    saved_meta.append(
                        {
                            "deviceId": device["id"],
                            "deviceName": device["name"],
                            "ts": ts_iso,
                            "filename": local_bin.name,
                            "localPath": str(local_bin),
                            "kind": "binary",
                            "sizeBytes": local_bin.stat().st_size,
                        }
                    )
                    try:
                        sftp.remove(remote_file)
                    except OSError:
                        pass
                finally:
                    sftp.close()

            self._prune_old(dev_dir)
            return saved_meta
        finally:
            ssh.close()

    def _prune_old(self, dev_dir: Path) -> None:
        files = sorted(dev_dir.glob("*"), key=lambda p: p.stat().st_mtime, reverse=True)
        for stale in files[self.keep_last :]:
            try:
                stale.unlink()
            except OSError:
                pass
