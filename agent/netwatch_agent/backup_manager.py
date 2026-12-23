"""Scheduled & on-demand MikroTik SSH backups stored locally (keeping last 30 per device)."""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

logger = logging.getLogger("netwatch.backup")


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
