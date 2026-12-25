#!/bin/sh
# ==============================================================================
# Mossad Net — OpenWrt 24/7 Micro-Agent One-Line Installer
# Compatible with OpenWrt 19.07 / 21.02 / 22.03 / 23.05 / 24.10 (opkg & apk)
# Coexists cleanly with Tailscale, fw3/fw4, and LuCI without changing routing.
# Supports automatic GitHub mirror fallback when github.com is blocked on ISP.
# ==============================================================================
set -e

REPO="${MOSSAD_REPO:-mossad0865/MossadNetApp}"
TAG="${MOSSAD_TAG:-latest}"
CONF_DIR="/etc/mossadnet"
CONF_FILE="${CONF_DIR}/config.json"
INIT_SCRIPT="/etc/init.d/mossadnet"
WEB_PORT="${MOSSAD_PORT:-8099}"
PREFERRED_MIRROR="${MOSSAD_MIRROR:-}"
ACTIVE_MIRROR=""

# Fallback HTTPS GitHub release mirrors (direct GitHub is tried first unless MOSSAD_MIRROR is set)
MIRROR_LIST="https://gh-proxy.com/ https://ghfast.top/ https://mirror.ghproxy.com/ https://ghproxy.net/"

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

# 2. Build direct GitHub download URLs
if [ "$TAG" = "latest" ]; then
  DOWNLOAD_URL="https://github.com/${REPO}/releases/latest/download/${BIN_NAME}"
  CHECKSUM_URL="https://github.com/${REPO}/releases/latest/download/SHA256SUMS-openwrt.txt"
else
  DOWNLOAD_URL="https://github.com/${REPO}/releases/download/${TAG}/${BIN_NAME}"
  CHECKSUM_URL="https://github.com/${REPO}/releases/download/${TAG}/SHA256SUMS-openwrt.txt"
fi

# 3. Ensure root CA bundle exists for HTTPS (Firebase, Telegram & GitHub mirrors)
if [ ! -f /etc/ssl/certs/ca-certificates.crt ]; then
  echo "🔄 جاري التأكد من شهادات HTTPS (ca-bundle)..."
  if command -v apk >/dev/null 2>&1; then
    apk add --no-cache ca-bundle >/dev/null 2>&1 || true
  elif command -v opkg >/dev/null 2>&1; then
    opkg update >/dev/null 2>&1 && opkg install ca-bundle >/dev/null 2>&1 || true
  fi
fi

# 4. Helpers to download via curl, wget, or uclient-fetch with automatic mirror fallback
fetch_single_url() {
  URL="$1"
  DEST="$2"
  rm -f "$DEST"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout 10 --max-time 60 -o "$DEST" "$URL" >/dev/null 2>&1 || return 1
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 15 -O "$DEST" "$URL" >/dev/null 2>&1 || return 1
  elif command -v uclient-fetch >/dev/null 2>&1; then
    uclient-fetch -q -T 15 -O "$DEST" "$URL" >/dev/null 2>&1 || return 1
  else
    echo "❌ لم يتم العثور على أداة تحميل (uclient-fetch / wget / curl)."
    exit 1
  fi
  [ -s "$DEST" ] || { rm -f "$DEST"; return 1; }
  return 0
}

is_html_error_page() {
  FILE="$1"
  # Reject proxy HTML error pages disguised as 200 OK
  HEAD_LINE="$(head -c 64 "$FILE" 2>/dev/null | tr 'A-Z' 'a-z' || true)"
  case "$HEAD_LINE" in
    *"<!doctype html"*|*"<html"*)
      return 0
      ;;
  esac
  return 1
}

download_github_file() {
  RAW_URL="$1"
  DEST="$2"
  CANDIDATES=""

  # Prefer already-working mirror or caller-provided MOSSAD_MIRROR first
  if [ -n "$ACTIVE_MIRROR" ]; then
    CANDIDATES="$ACTIVE_MIRROR"
  elif [ -n "$PREFERRED_MIRROR" ]; then
    CANDIDATES="$PREFERRED_MIRROR"
  fi
  CANDIDATES="$CANDIDATES direct $MIRROR_LIST"

  TRIED=""
  for ENTRY in $CANDIDATES; do
    # Normalize trailing slash for non-direct mirror prefixes
    if [ "$ENTRY" = "direct" ]; then
      PREFIX=""
      LABEL="GitHub (مباشر)"
    else
      case "$ENTRY" in
        */) PREFIX="$ENTRY" ;;
        *)  PREFIX="${ENTRY}/" ;;
      esac
      LABEL="ميرور (${PREFIX})"
    fi

    # Skip duplicates
    case " $TRIED " in
      *"|${ENTRY}|"*) continue ;;
    esac
    TRIED="${TRIED} |${ENTRY}|"

    FULL_URL="${PREFIX}${RAW_URL}"
    if fetch_single_url "$FULL_URL" "$DEST" && ! is_html_error_page "$DEST"; then
      if [ -z "$ACTIVE_MIRROR" ]; then
        ACTIVE_MIRROR="$ENTRY"
        if [ "$ENTRY" != "direct" ]; then
          echo "✅ تم التحميل بنجاح عبر ${LABEL}"
        fi
      fi
      return 0
    fi
    rm -f "$DEST"
    if [ "$ENTRY" = "direct" ]; then
      echo "⚠️ تعذر الوصول المباشر إلى GitHub — جاري المحاولة تلقائياً عبر الميرور..."
    fi
  done

  return 1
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

echo "⬇️ جاري تحميل الإضافة من GitHub Releases (مع دعم الميرور التلقائي)..."
TMP_DL="/tmp/mossad-agent.download"
rm -f "$TMP_DL"
if ! download_github_file "$DOWNLOAD_URL" "$TMP_DL"; then
  echo "❌ تعذر تحميل الملف من GitHub أو أي ميرور بديل. تأكد من اتصال الأكسس بالإنترنت."
  exit 1
fi
chmod +x "$TMP_DL"

# Verify SHA-256 checksum against SHA256SUMS-openwrt.txt when sha256sum is available
if command -v sha256sum >/dev/null 2>&1; then
  TMP_SUMS="/tmp/mossad-sha256sums.txt"
  rm -f "$TMP_SUMS"
  if download_github_file "$CHECKSUM_URL" "$TMP_SUMS"; then
    EXPECTED_SHA="$(awk -v bin="$BIN_NAME" '$2 == bin || $2 == ("./" bin) {print $1; exit}' "$TMP_SUMS")"
    if [ -n "$EXPECTED_SHA" ] && [ "${#EXPECTED_SHA}" -eq 64 ]; then
      ACTUAL_SHA="$(sha256sum "$TMP_DL" | awk '{print $1}')"
      if [ "$EXPECTED_SHA" != "$ACTUAL_SHA" ]; then
        rm -f "$TMP_DL" "$TMP_SUMS"
        echo "❌ فشل التحقق من بصمة SHA-256 للملف المحمّل — تم إلغاء التثبيت حفاظاً على الأمان."
        exit 1
      fi
      echo "✅ تم التحقق من بصمة SHA-256 بنجاح."
    fi
  fi
  rm -f "$TMP_SUMS"
fi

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

# 8. Install OpenWrt procd init.d service (auto-start on boot + auto-respawn + mirror fallback for RAM mode)
cat > "$INIT_SCRIPT" <<EOF
#!/bin/sh /etc/rc.common

START=98
STOP=10
USE_PROCD=1

PROG="${BIN_PATH}"
CONF="${CONF_FILE}"
DOWNLOAD_URL="${DOWNLOAD_URL}"
CHECKSUM_URL="${CHECKSUM_URL}"
BIN_NAME="${BIN_NAME}"
MIRROR_LIST="${MIRROR_LIST}"

dl_try() {
  URL="\$1"
  DEST="\$2"
  rm -f "\$DEST"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout 10 --max-time 60 -o "\$DEST" "\$URL" >/dev/null 2>&1 || return 1
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 15 -O "\$DEST" "\$URL" >/dev/null 2>&1 || return 1
  elif command -v uclient-fetch >/dev/null 2>&1; then
    uclient-fetch -q -T 15 -O "\$DEST" "\$URL" >/dev/null 2>&1 || return 1
  else
    return 1
  fi
  [ -s "\$DEST" ] || { rm -f "\$DEST"; return 1; }
  return 0
}

ensure_binary() {
  if [ -x "\$PROG" ]; then
    return 0
  fi
  if [ "\$PROG" = "/tmp/mossad-agent" ]; then
    i=0
    while [ "\$i" -lt 18 ]; do
      for PREFIX in "" \$MIRROR_LIST; do
        TMP_BIN="\${PROG}.dl"
        if dl_try "\${PREFIX}\${DOWNLOAD_URL}" "\$TMP_BIN"; then
          chmod 0755 "\$TMP_BIN"
          if "\$TMP_BIN" -version >/dev/null 2>&1; then
            mv -f "\$TMP_BIN" "\$PROG"
            return 0
          fi
          rm -f "\$TMP_BIN"
        fi
      done
      sleep 10
      i=\$((i + 1))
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
