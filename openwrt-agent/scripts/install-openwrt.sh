#!/bin/sh
# ==============================================================================
# Mossad Net — OpenWrt 24/7 Micro-Agent One-Line Installer
# Compatible with OpenWrt 19.07 / 21.02 / 22.03 / 23.05 / 24.10 (opkg & apk)
# Coexists cleanly with Tailscale, fw3/fw4, and LuCI without changing routing.
# ==============================================================================
set -e

REPO="${MOSSAD_REPO:-mossad0865/MossadNetApp}"
TAG="${MOSSAD_TAG:-latest}"
CONF_DIR="/etc/mossadnet"
CONF_FILE="${CONF_DIR}/config.json"
INIT_SCRIPT="/etc/init.d/mossadnet"
WEB_PORT="${MOSSAD_PORT:-8099}"

echo "=========================================================="
echo "  Mossad Net — تثبيت سيرفر المزامنة الذكي على OpenWrt"
echo "=========================================================="

# 1. Detect CPU architecture
UNAME_M="$(uname -m 2>/dev/null || echo unknown)"
BIN_NAME=""
case "$UNAME_M" in
  armv7*|armv8l)
    BIN_NAME="mossad-agent-linux-armv7"
    ;;
  armv5*|armv6*|arm*)
    BIN_NAME="mossad-agent-linux-armv5"
    ;;
  aarch64|arm64)
    BIN_NAME="mossad-agent-linux-arm64"
    ;;
  x86_64|amd64)
    BIN_NAME="mossad-agent-linux-amd64"
    ;;
  mipsel|mipsle)
    BIN_NAME="mossad-agent-linux-mipsle"
    ;;
  mips)
    # Distinguish little-endian vs big-endian MIPS on OpenWrt
    if grep -qi "little endian" /proc/cpuinfo 2>/dev/null || \
       (dd if=/bin/sh bs=1 skip=5 count=1 2>/dev/null | od -An -tx1 2>/dev/null | grep -q "01"); then
      BIN_NAME="mossad-agent-linux-mipsle"
    else
      BIN_NAME="mossad-agent-linux-mips"
    fi
    ;;
  *)
    echo "❌ معمارية المعالج غير معروفة: $UNAME_M"
    exit 1
    ;;
esac

echo "✅ تم التعرف على معالج الأكسس: $UNAME_M -> $BIN_NAME"

# 2. Build download URL
if [ "$TAG" = "latest" ]; then
  DOWNLOAD_URL="https://github.com/${REPO}/releases/latest/download/${BIN_NAME}"
else
  DOWNLOAD_URL="https://github.com/${REPO}/releases/download/${TAG}/${BIN_NAME}"
fi

# 3. Ensure root CA bundle exists for HTTPS (Firebase & Telegram)
if [ ! -f /etc/ssl/certs/ca-certificates.crt ]; then
  echo "🔄 جاري التأكد من شهادات HTTPS (ca-bundle)..."
  if command -v apk >/dev/null 2>&1; then
    apk add --no-cache ca-bundle >/dev/null 2>&1 || true
  elif command -v opkg >/dev/null 2>&1; then
    opkg update >/dev/null 2>&1 && opkg install ca-bundle >/dev/null 2>&1 || true
  fi
fi

# 4. Helper to download via uclient-fetch, wget, or curl
download_file() {
  URL="$1"
  DEST="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout 15 --retry 2 -o "$DEST" "$URL"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$DEST" "$URL"
  elif command -v uclient-fetch >/dev/null 2>&1; then
    uclient-fetch -q -O "$DEST" "$URL"
  else
    echo "❌ لم يتم العثور على أداة تحميل (uclient-fetch / wget / curl)."
    exit 1
  fi
}

# 5. Stop existing service if upgrading
if [ -x "$INIT_SCRIPT" ]; then
  "$INIT_SCRIPT" stop >/dev/null 2>&1 || true
fi

# 6. Check available persistent flash space on /usr/bin (in KiB)
FREE_KB="$(df -k /usr/bin 2>/dev/null | awk 'NR==2 {print $4}')"
if [ -z "$FREE_KB" ]; then
  FREE_KB=0
fi

INSTALL_MODE="persistent"
BIN_PATH="/usr/bin/mossad-agent"
if [ "$FREE_KB" -lt 10240 ]; then
  INSTALL_MODE="ram"
  BIN_PATH="/tmp/mossad-agent"
  echo "ℹ️ المساحة الدائمة محدودة (${FREE_KB} KB) — سيتم التثبيت في وضع الرام التلقائي (/tmp/mossad-agent)"
else
  echo "✅ مساحة التخزين الدائمة ممتازة (${FREE_KB} KB متاحة) — التثبيت الدائم في ${BIN_PATH}"
fi

echo "⬇️ جاري تحميل الإضافة من GitHub Releases..."
TMP_DL="/tmp/mossad-agent.download"
rm -f "$TMP_DL"
download_file "$DOWNLOAD_URL" "$TMP_DL"
chmod +x "$TMP_DL"

# Sanity-check binary execution before moving into place
if ! "$TMP_DL" -version >/dev/null 2>&1; then
  rm -f "$TMP_DL"
  echo "❌ الملف المحمّل غير متوافق مع المعالج أو لم يكتمل التحميل."
  exit 1
fi
VER_OUT="$("$TMP_DL" -version)"
if [ "$BIN_PATH" = "/tmp/mossad-agent" ]; then
  mv -f "$TMP_DL" "$BIN_PATH"
else
  cp -f "$TMP_DL" "${BIN_PATH}.new"
  chmod 0755 "${BIN_PATH}.new"
  mv -f "${BIN_PATH}.new" "$BIN_PATH"
  rm -f "$TMP_DL"
fi
chmod 0755 "$BIN_PATH"
echo "✅ تم تثبيت: ${VER_OUT}"

# 7. Prepare protected config directory (survives sysupgrade when listed in sysupgrade.conf)
mkdir -p "$CONF_DIR"
chmod 0700 "$CONF_DIR"
if [ -f /etc/sysupgrade.conf ] && ! grep -q "^${CONF_DIR}$" /etc/sysupgrade.conf 2>/dev/null; then
  echo "$CONF_DIR" >> /etc/sysupgrade.conf
fi

# 8. Install OpenWrt procd init.d service (auto-start on boot + auto-respawn on crash)
cat > "$INIT_SCRIPT" <<EOF
#!/bin/sh /etc/rc.common

START=98
STOP=10
USE_PROCD=1

PROG="${BIN_PATH}"
CONF="${CONF_FILE}"
DOWNLOAD_URL="${DOWNLOAD_URL}"

ensure_binary() {
  if [ -x "\$PROG" ]; then
    return 0
  fi
  if [ "\$PROG" = "/tmp/mossad-agent" ]; then
    for i in 1 2 3 4 5; do
      if command -v curl >/dev/null 2>&1 && curl -fsSL -o "\$PROG" "\$DOWNLOAD_URL"; then
        chmod 0755 "\$PROG"
        return 0
      elif command -v wget >/dev/null 2>&1 && wget -q -O "\$PROG" "\$DOWNLOAD_URL"; then
        chmod 0755 "\$PROG"
        return 0
      elif command -v uclient-fetch >/dev/null 2>&1 && uclient-fetch -q -O "\$PROG" "\$DOWNLOAD_URL"; then
        chmod 0755 "\$PROG"
        return 0
      fi
      sleep 5
    done
  fi
  return 1
}

start_service() {
  ensure_binary || return 1
  mkdir -p "${CONF_DIR}"
  chmod 0700 "${CONF_DIR}"
  procd_open_instance
  procd_set_param command "\$PROG" -config "\$CONF" -listen ":${WEB_PORT}"
  procd_set_param env GOMEMLIMIT=20MiB GOGC=50
  procd_set_param respawn 3600 5 5
  procd_set_param stdout 1
  procd_set_param stderr 1
  procd_close_instance
}
EOF

chmod 0755 "$INIT_SCRIPT"
"$INIT_SCRIPT" enable
"$INIT_SCRIPT" restart

# 9. Detect LAN IP and Tailscale IP (if Tailscale is running on this access point)
LAN_IP="$(uci -q get network.lan.ipaddr 2>/dev/null || ip -4 addr show br-lan 2>/dev/null | awk '/inet / {sub(/\/.*/, "", $2); print $2; exit}')"
TS_IP=""
if command -v tailscale >/dev/null 2>&1; then
  TS_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
fi
if [ -z "$TS_IP" ]; then
  TS_IP="$(ip -4 addr show tailscale0 2>/dev/null | awk '/inet / {sub(/\/.*/, "", $2); print $2; exit}' || true)"
fi

echo ""
echo "=========================================================="
echo "🎉 تم تشغيل سيرفر Mossad Net 24/7 على الأكسس بنجاح!"
echo "=========================================================="
if [ -n "$LAN_IP" ]; then
  echo "📱 افتح لوحة الإعدادات من الواي فاي المحلي:"
  echo "   http://${LAN_IP}:${WEB_PORT}"
fi
if [ -n "$TS_IP" ]; then
  echo "🌐 أو افتحها من أي مكان عبر Tailscale:"
  echo "   http://${TS_IP}:${WEB_PORT}"
fi
echo ""
echo "💡 الخطوة الأخيرة: افتح الرابط أعلاه من متصفح موبايلك،"
echo "   اكتب إيميل وباسورد حساب الأدمن واضغط (سحب بيانات الميكروتيك تلقائياً) ثم حفظ!"
echo "=========================================================="
