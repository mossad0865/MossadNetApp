# -*- mode: python ; coding: utf-8 -*-
# Build Windows executable: pyinstaller netwatch_agent.spec

block_cipher = None

a = Analysis(
    ['netwatch_agent/main.py'],
    pathex=['.'],
    binaries=[],
    datas=[('oid_profiles.json', '.')],
    hiddenimports=['pystray._win32', 'librouteros', 'paramiko', 'icmplib', 'firebase_admin'],
    hookspath=[],
    runtime_hooks=[],
    excludes=[],
    cipher=block_cipher,
)
pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)
exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.zipfiles,
    a.datas,
    name='NetWatchAgent',
    debug=False,
    strip=False,
    upx=True,
    console=False,  # Runs silently in the Windows System Tray
)
