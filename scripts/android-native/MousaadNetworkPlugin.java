package com.mousaad.networkapp;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSession;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;

@CapacitorPlugin(
        name = "MousaadNetwork",
        permissions = {
                @Permission(
                        strings = { Manifest.permission.POST_NOTIFICATIONS },
                        alias = "notifications"
                )
        }
)
public class MousaadNetworkPlugin extends Plugin {

    private static final ExecutorService IO_POOL = Executors.newCachedThreadPool();
    private static final Pattern TITLE_PATTERN =
            Pattern.compile("<title[^>]*>(.*?)</title>", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    private static final Pattern REALM_PATTERN =
            Pattern.compile("realm=\"([^\"]+)\"", Pattern.CASE_INSENSITIVE);

    // Ports used for full single-device / CPE probing (covers MikroTik, Ubiquiti, TP-Link, DD-WRT, OpenWrt, Netis)
    private static final int[] FULL_PROBE_PORTS = new int[]{80, 8080, 443, 8728, 8291, 8081, 8443, 81, 22, 23};
    // Faster subset used during 254-IP subnet scan (combined with native reachability check)
    private static final int[] SCAN_PROBE_PORTS = new int[]{80, 8080, 443, 8728, 8291, 22, 23, 8081};

    private static String safeStr(String value, String fallback) {
        return value != null ? value : fallback;
    }

    private static int safeInt(Integer value, int fallback) {
        return value != null ? value : fallback;
    }

    /**
     * Checks whether a host string is an explicit private LAN / CGNAT / loopback IPv4 address.
     * Self-signed local router certificates are ONLY permitted for these local network IPs;
     * all public internet hosts always enforce full Android system CA & hostname validation.
     */
    private static boolean isPrivateLanIp(String host) {
        if (host == null) return false;
        String clean = host.trim();
        String[] parts = clean.split("\\.");
        if (parts.length != 4) return false;
        int[] octets = new int[4];
        for (int i = 0; i < 4; i++) {
            try {
                int v = Integer.parseInt(parts[i]);
                if (v < 0 || v > 255) return false;
                octets[i] = v;
            } catch (NumberFormatException ex) {
                return false;
            }
        }
        int a = octets[0];
        int b = octets[1];
        if (a == 10) return true;                          // 10.0.0.0/8 (RFC 1918)
        if (a == 172 && b >= 16 && b <= 31) return true;   // 172.16.0.0/12 (RFC 1918)
        if (a == 192 && b == 168) return true;             // 192.168.0.0/16 (RFC 1918)
        if (a == 100 && b >= 64 && b <= 127) return true;  // 100.64.0.0/10 (WISP CGNAT RFC 6598)
        if (a == 127) return true;                         // 127.0.0.0/8 (Loopback)
        if (a == 169 && b == 254) return true;             // 169.254.0.0/16 (Link-local)
        return false;
    }

    private static X509TrustManager loadSystemTrustManager() throws Exception {
        TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        tmf.init((KeyStore) null);
        for (TrustManager tm : tmf.getTrustManagers()) {
            if (tm instanceof X509TrustManager) {
                return (X509TrustManager) tm;
            }
        }
        throw new IllegalStateException("No system X509TrustManager available");
    }

    private static SSLSocketFactory createSslSocketFactoryForHost(final String targetHost) throws Exception {
        if (!isPrivateLanIp(targetHost)) {
            return (SSLSocketFactory) SSLSocketFactory.getDefault();
        }
        final X509TrustManager systemTm = loadSystemTrustManager();
        TrustManager[] lanBackedManagers = new TrustManager[]{
                new X509TrustManager() {
                    @Override
                    public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                        systemTm.checkClientTrusted(chain, authType);
                    }

                    @Override
                    public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                        if (chain == null || chain.length == 0 || chain[0] == null) {
                            throw new CertificateException("Empty server certificate chain");
                        }
                        try {
                            systemTm.checkServerTrusted(chain, authType);
                        } catch (CertificateException ce) {
                            if (!isPrivateLanIp(targetHost)) {
                                throw ce;
                            }
                            // Local LAN MikroTik/Ubiquiti/TP-Link routers commonly use self-signed TLS certs.
                        }
                    }

                    @Override
                    public X509Certificate[] getAcceptedIssuers() {
                        return systemTm.getAcceptedIssuers();
                    }
                }
        };
        SSLContext sc = SSLContext.getInstance("TLS");
        sc.init(null, lanBackedManagers, new SecureRandom());
        return sc.getSocketFactory();
    }

    private static final HostnameVerifier LAN_AWARE_HOST_VERIFIER = new HostnameVerifier() {
        @Override
        public boolean verify(String hostname, SSLSession session) {
            if (HttpsURLConnection.getDefaultHostnameVerifier().verify(hostname, session)) {
                return true;
            }
            return isPrivateLanIp(hostname);
        }
    };

    // =========================================================================
    // RouterOS Binary API (v6 legacy MD5, v6.43+, v7, plain 8728 & TLS 8729)
    // =========================================================================

    private static void writeLength(OutputStream out, int len) throws IOException {
        if (len < 0x80) {
            out.write(len);
        } else if (len < 0x4000) {
            int v = len | 0x8000;
            out.write((v >> 8) & 0xFF);
            out.write(v & 0xFF);
        } else if (len < 0x200000) {
            int v = len | 0xC00000;
            out.write((v >> 16) & 0xFF);
            out.write((v >> 8) & 0xFF);
            out.write(v & 0xFF);
        } else if (len < 0x10000000) {
            int v = len | 0xE0000000;
            out.write((v >> 24) & 0xFF);
            out.write((v >> 16) & 0xFF);
            out.write((v >> 8) & 0xFF);
            out.write(v & 0xFF);
        } else {
            out.write(0xF0);
            out.write((len >> 24) & 0xFF);
            out.write((len >> 16) & 0xFF);
            out.write((len >> 8) & 0xFF);
            out.write(len & 0xFF);
        }
    }

    private static void writeWord(OutputStream out, String word) throws IOException {
        byte[] bytes = word.getBytes(StandardCharsets.UTF_8);
        writeLength(out, bytes.length);
        out.write(bytes);
    }

    private static void writeSentence(OutputStream out, List<String> words) throws IOException {
        for (String w : words) {
            writeWord(out, w);
        }
        out.write(0);
        out.flush();
    }

    private static int readByteChecked(InputStream in) throws IOException {
        int b = in.read();
        if (b < 0) {
            throw new EOFException("انقطع الاتصال بالراوتر بشكل غير متوقع.");
        }
        return b;
    }

    private static int readLength(InputStream in) throws IOException {
        int b0 = readByteChecked(in);
        if ((b0 & 0x80) == 0) {
            return b0;
        }
        if ((b0 & 0xC0) == 0x80) {
            int b1 = readByteChecked(in);
            return ((b0 & 0x3F) << 8) | b1;
        }
        if ((b0 & 0xE0) == 0xC0) {
            int b1 = readByteChecked(in);
            int b2 = readByteChecked(in);
            return ((b0 & 0x1F) << 16) | (b1 << 8) | b2;
        }
        if ((b0 & 0xF0) == 0xE0) {
            int b1 = readByteChecked(in);
            int b2 = readByteChecked(in);
            int b3 = readByteChecked(in);
            return ((b0 & 0x0F) << 24) | (b1 << 16) | (b2 << 8) | b3;
        }
        if (b0 == 0xF0) {
            int b1 = readByteChecked(in);
            int b2 = readByteChecked(in);
            int b3 = readByteChecked(in);
            int b4 = readByteChecked(in);
            return (b1 << 24) | (b2 << 16) | (b3 << 8) | b4;
        }
        throw new IOException("طول كلمة غير صالح من الميكروتيك.");
    }

    private static byte[] readExact(InputStream in, int length) throws IOException {
        byte[] buf = new byte[length];
        int offset = 0;
        while (offset < length) {
            int n = in.read(buf, offset, length - offset);
            if (n < 0) {
                throw new EOFException("انقطع الاتصال بالراوتر أثناء قراءة البيانات.");
            }
            offset += n;
        }
        return buf;
    }

    private static List<String> readSentence(InputStream in) throws IOException {
        List<String> words = new ArrayList<>();
        while (true) {
            int len = readLength(in);
            if (len == 0) {
                return words;
            }
            if (len > 4 * 1024 * 1024) {
                throw new IOException("حجم رد الميكروتيك أكبر من المسموح.");
            }
            byte[] data = readExact(in, len);
            words.add(new String(data, StandardCharsets.UTF_8));
        }
    }

    private static class RosResponse {
        List<Map<String, String>> rows = new ArrayList<>();
        Map<String, String> doneAttrs = new LinkedHashMap<>();
        String trapMessage = null;
        String fatalMessage = null;
    }

    private static RosResponse executeSentence(InputStream in, OutputStream out, List<String> words) throws IOException {
        writeSentence(out, words);
        RosResponse resp = new RosResponse();
        while (true) {
            List<String> sentence = readSentence(in);
            if (sentence.isEmpty()) {
                continue;
            }
            String type = sentence.get(0);
            Map<String, String> attrs = new LinkedHashMap<>();
            for (int i = 1; i < sentence.size(); i++) {
                String w = sentence.get(i);
                if (w.startsWith("=")) {
                    int idx = w.indexOf('=', 1);
                    if (idx > 1) {
                        attrs.put(w.substring(1, idx), w.substring(idx + 1));
                    } else {
                        attrs.put(w.substring(1), "");
                    }
                }
            }
            if ("!re".equals(type)) {
                resp.rows.add(attrs);
            } else if ("!trap".equals(type)) {
                String msg = attrs.get("message");
                resp.trapMessage = (msg != null && !msg.isEmpty()) ? msg : "رفض الميكروتيك تنفيذ الأمر.";
            } else if ("!fatal".equals(type)) {
                String msg = attrs.get("message");
                resp.fatalMessage = (msg != null && !msg.isEmpty()) ? msg : "خطأ حرج من الميكروتيك.";
                break;
            } else if ("!done".equals(type)) {
                resp.doneAttrs.putAll(attrs);
                break;
            }
        }
        return resp;
    }

    private static byte[] hexToBytes(String hex) {
        String clean = hex.trim();
        int len = clean.length();
        byte[] out = new byte[len / 2];
        for (int i = 0; i + 1 < len; i += 2) {
            int hi = Character.digit(clean.charAt(i), 16);
            int lo = Character.digit(clean.charAt(i + 1), 16);
            out[i / 2] = (byte) (((hi & 0xF) << 4) | (lo & 0xF));
        }
        return out;
    }

    private static String computeLegacyMd5Response(String password, String hexChallenge) throws Exception {
        MessageDigest md = MessageDigest.getInstance("MD5");
        md.update((byte) 0);
        md.update(password.getBytes(StandardCharsets.UTF_8));
        md.update(hexToBytes(hexChallenge));
        byte[] digest = md.digest();
        StringBuilder sb = new StringBuilder("00");
        for (byte b : digest) {
            sb.append(String.format(Locale.US, "%02x", b & 0xFF));
        }
        return sb.toString();
    }

    private static Socket openMikrotikSocket(String host, int port, boolean useTls, int timeoutMs) throws Exception {
        Socket raw = new Socket();
        raw.connect(new InetSocketAddress(host, port), timeoutMs);
        raw.setSoTimeout(timeoutMs);
        if (!useTls) {
            return raw;
        }
        SSLSocketFactory factory = createSslSocketFactoryForHost(host);
        SSLSocket ssl = (SSLSocket) factory.createSocket(raw, host, port, true);
        ssl.setSoTimeout(timeoutMs);
        ssl.startHandshake();
        return ssl;
    }

    private static void loginMikrotik(InputStream in, OutputStream out, String username, String password) throws Exception {
        List<String> login1 = new ArrayList<>();
        login1.add("/login");
        login1.add("=name=" + username);
        login1.add("=password=" + password);

        RosResponse r1 = executeSentence(in, out, login1);
        if (r1.fatalMessage != null) {
            throw new IOException("فشل الدخول للميكروتيك: " + r1.fatalMessage);
        }

        String challenge = r1.doneAttrs.get("ret");
        if (challenge != null && !challenge.isEmpty()) {
            String responseHash = computeLegacyMd5Response(password, challenge);
            List<String> login2 = new ArrayList<>();
            login2.add("/login");
            login2.add("=name=" + username);
            login2.add("=response=" + responseHash);
            RosResponse r2 = executeSentence(in, out, login2);
            if (r2.fatalMessage != null) {
                throw new IOException("فشل الدخول للميكروتيك: " + r2.fatalMessage);
            }
            if (r2.trapMessage != null) {
                throw new IOException("بيانات الدخول غير صحيحة: " + r2.trapMessage);
            }
            return;
        }

        if (r1.trapMessage != null) {
            List<String> legacyInit = new ArrayList<>();
            legacyInit.add("/login");
            RosResponse rInit = executeSentence(in, out, legacyInit);
            String legacyChallenge = rInit.doneAttrs.get("ret");
            if (legacyChallenge != null && !legacyChallenge.isEmpty()) {
                String responseHash = computeLegacyMd5Response(password, legacyChallenge);
                List<String> login2 = new ArrayList<>();
                login2.add("/login");
                login2.add("=name=" + username);
                login2.add("=response=" + responseHash);
                RosResponse r2 = executeSentence(in, out, login2);
                if (r2.trapMessage != null) {
                    throw new IOException("بيانات الدخول غير صحيحة: " + r2.trapMessage);
                }
                if (r2.fatalMessage != null) {
                    throw new IOException("فشل الدخول للميكروتيك: " + r2.fatalMessage);
                }
                return;
            }
            throw new IOException("بيانات الدخول غير صحيحة: " + r1.trapMessage);
        }
    }

    @PluginMethod
    public void mikrotikBatch(final PluginCall call) {
        final String host = safeStr(call.getString("host", ""), "").trim();
        final int port = safeInt(call.getInt("port", 8728), 8728);
        final String username = safeStr(call.getString("username", ""), "").trim();
        final String password = safeStr(call.getString("password", ""), "");
        final boolean useTls = Boolean.TRUE.equals(call.getBoolean("useTls", false));
        final int timeoutMs = Math.max(2000, Math.min(25000, safeInt(call.getInt("timeoutMs", 9000), 9000)));
        final JSArray commandsArr = call.getArray("commands");

        if (host.isEmpty() || username.isEmpty()) {
            call.reject("يرجى إدخال عنوان الميكروتيك واسم المستخدم.");
            return;
        }

        IO_POOL.execute(new Runnable() {
            @Override
            public void run() {
                Socket socket = null;
                try {
                    socket = openMikrotikSocket(host, port, useTls, timeoutMs);
                    InputStream in = new BufferedInputStream(socket.getInputStream());
                    OutputStream out = new BufferedOutputStream(socket.getOutputStream());

                    loginMikrotik(in, out, username, password);

                    JSArray results = new JSArray();
                    if (commandsArr != null) {
                        for (int i = 0; i < commandsArr.length(); i++) {
                            JSONObject cmdObj = commandsArr.getJSONObject(i);
                            String path = cmdObj.optString("path", "").trim();
                            JSONArray args = cmdObj.optJSONArray("args");

                            List<String> words = new ArrayList<>();
                            words.add(path);
                            if (args != null) {
                                for (int j = 0; j < args.length(); j++) {
                                    words.add(args.optString(j, ""));
                                }
                            }

                            JSObject item = new JSObject();
                            try {
                                RosResponse resp = executeSentence(in, out, words);
                                if (resp.fatalMessage != null) {
                                    item.put("ok", false);
                                    item.put("error", resp.fatalMessage);
                                    results.put(item);
                                    break;
                                }
                                if (resp.trapMessage != null) {
                                    item.put("ok", false);
                                    item.put("error", resp.trapMessage);
                                } else {
                                    JSArray rows = new JSArray();
                                    for (Map<String, String> row : resp.rows) {
                                        JSObject rObj = new JSObject();
                                        for (Map.Entry<String, String> entry : row.entrySet()) {
                                            rObj.put(entry.getKey(), entry.getValue());
                                        }
                                        rows.put(rObj);
                                    }
                                    item.put("ok", true);
                                    item.put("rows", rows);
                                }
                            } catch (Exception cmdEx) {
                                item.put("ok", false);
                                item.put("error", cmdEx.getMessage() != null ? cmdEx.getMessage() : "خطأ أثناء تنفيذ الأمر.");
                            }
                            results.put(item);
                        }
                    }

                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("results", results);
                    call.resolve(ret);
                } catch (Exception ex) {
                    String msg = ex.getMessage();
                    if (msg == null || msg.isEmpty()) {
                        msg = "تعذر الاتصال بجهاز الميكروتيك على " + host + ":" + port;
                    }
                    call.reject(msg);
                } finally {
                    if (socket != null) {
                        try {
                            socket.close();
                        } catch (Exception ignored) {
                        }
                    }
                }
            }
        });
    }

    // =========================================================================
    // Native HTTP/HTTPS Request (No CORS, Cookies, Local Self-Signed TLS)
    // =========================================================================

    @PluginMethod
    public void httpRequest(final PluginCall call) {
        final String urlStr = safeStr(call.getString("url", ""), "").trim();
        final String method = safeStr(call.getString("method", "GET"), "GET").trim().toUpperCase(Locale.US);
        final JSObject headersObj = call.getObject("headers", new JSObject());
        final String body = call.getString("body", null);
        final int timeoutMs = Math.max(1500, Math.min(20000, safeInt(call.getInt("timeoutMs", 8000), 8000)));
        final boolean followRedirects = !Boolean.FALSE.equals(call.getBoolean("followRedirects", true));

        if (urlStr.isEmpty()) {
            call.reject("الرابط غير صالح.");
            return;
        }

        IO_POOL.execute(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                try {
                    URL url = new URL(urlStr);
                    conn = (HttpURLConnection) url.openConnection();
                    if (conn instanceof HttpsURLConnection) {
                        HttpsURLConnection https = (HttpsURLConnection) conn;
                        String targetHost = url.getHost();
                        https.setSSLSocketFactory(createSslSocketFactoryForHost(targetHost));
                        https.setHostnameVerifier(LAN_AWARE_HOST_VERIFIER);
                    }
                    conn.setConnectTimeout(timeoutMs);
                    conn.setReadTimeout(timeoutMs);
                    conn.setInstanceFollowRedirects(followRedirects);
                    conn.setRequestMethod(method);

                    if (headersObj != null) {
                        Iterator<String> keys = headersObj.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            String v = headersObj.getString(k, null);
                            if (v != null) {
                                conn.setRequestProperty(k, v);
                            }
                        }
                    }

                    if (body != null && ("POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method))) {
                        conn.setDoOutput(true);
                        byte[] outBytes = body.getBytes(StandardCharsets.UTF_8);
                        OutputStream os = conn.getOutputStream();
                        os.write(outBytes);
                        os.flush();
                        os.close();
                    }

                    int status = conn.getResponseCode();
                    InputStream stream = (status >= 200 && status < 400)
                            ? conn.getInputStream()
                            : conn.getErrorStream();
                    String responseBody = readStreamLimited(stream, 2 * 1024 * 1024);
                    String serverHeader = conn.getHeaderField("Server");
                    String wwwAuth = conn.getHeaderField("WWW-Authenticate");
                    String location = conn.getHeaderField("Location");

                    StringBuilder cookieBuilder = new StringBuilder();
                    Map<String, List<String>> headerFields = conn.getHeaderFields();
                    if (headerFields != null) {
                        for (Map.Entry<String, List<String>> entry : headerFields.entrySet()) {
                            if (entry.getKey() != null && "set-cookie".equalsIgnoreCase(entry.getKey()) && entry.getValue() != null) {
                                for (String c : entry.getValue()) {
                                    String pair = c.split(";", 2)[0].trim();
                                    if (!pair.isEmpty()) {
                                        if (cookieBuilder.length() > 0) cookieBuilder.append("; ");
                                        cookieBuilder.append(pair);
                                    }
                                }
                            }
                        }
                    }

                    JSObject ret = new JSObject();
                    ret.put("status", status);
                    ret.put("body", responseBody);
                    ret.put("serverHeader", serverHeader != null ? serverHeader : "");
                    ret.put("wwwAuth", wwwAuth != null ? wwwAuth : "");
                    ret.put("location", location != null ? location : "");
                    ret.put("cookies", cookieBuilder.toString());
                    call.resolve(ret);
                } catch (Exception ex) {
                    String msg = ex.getMessage();
                    if (msg == null || msg.isEmpty()) {
                        msg = "فشل الاتصال بالرابط " + urlStr;
                    }
                    call.reject(msg);
                } finally {
                    if (conn != null) {
                        conn.disconnect();
                    }
                }
            }
        });
    }

    private static String readStreamLimited(InputStream stream, int maxBytes) throws IOException {
        if (stream == null) return "";
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int total = 0;
        int n;
        while ((n = stream.read(buf)) != -1) {
            int toWrite = Math.min(n, maxBytes - total);
            if (toWrite > 0) {
                baos.write(buf, 0, toWrite);
                total += toWrite;
            }
            if (total >= maxBytes) break;
        }
        stream.close();
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }

    // =========================================================================
    // Native Reachability + Extended HTTP Fingerprinting (TP-Link, Netis, DD-WRT,
    // OpenWrt, Ubiquiti, MikroTik, Cambium) + Parallel LAN Scanner
    // =========================================================================

    private static double probeHostReachabilityMs(String ip, int timeoutMs) {
        try {
            long start = System.nanoTime();
            boolean reachable = InetAddress.getByName(ip).isReachable(Math.max(250, Math.min(1200, timeoutMs)));
            if (reachable) {
                return Math.max(0.5, (System.nanoTime() - start) / 1_000_000.0);
            }
        } catch (Exception ignored) {
        }
        return -1.0;
    }

    private static String detectVendor(List<Integer> openPorts, String title, String serverHeader, String wwwAuth, String location, String bodySnippet) {
        String combined = (
                safeStr(title, "") + " " +
                safeStr(serverHeader, "") + " " +
                safeStr(wwwAuth, "") + " " +
                safeStr(location, "") + " " +
                safeStr(bodySnippet, "")
        ).toLowerCase(Locale.US);

        if (openPorts.contains(8728) || openPorts.contains(8291)
                || combined.contains("mikrotik") || combined.contains("routeros") || combined.contains("winbox")) {
            return "mikrotik";
        }
        if (combined.contains("dd-wrt") || combined.contains("ddwrt")) {
            return "ddwrt";
        }
        if (combined.contains("openwrt") || combined.contains("luci") || combined.contains("/cgi-bin/luci")) {
            return "openwrt";
        }
        if (combined.contains("ubiquiti") || combined.contains("airos") || combined.contains("ubnt")
                || combined.contains("airmax") || combined.contains("unifi") || combined.contains("edgeos")
                || combined.contains("edgemax") || combined.contains("nanostation") || combined.contains("litebeam")
                || combined.contains("powerbeam") || combined.contains("rocket") || combined.contains("login.cgi")) {
            return "ubnt";
        }
        if (combined.contains("tp-link") || combined.contains("tplink") || combined.contains("tl-wr")
                || combined.contains("tl-wa") || combined.contains("tl-mr") || combined.contains("archer")
                || combined.contains("pharos") || combined.contains("omada") || combined.contains("cpe210")
                || combined.contains("cpe510") || combined.contains("router webserver")) {
            return "tplink";
        }
        if (combined.contains("netis") || combined.contains("wf24") || combined.contains("wf27")
                || combined.contains("netcore")) {
            return "netis";
        }
        if (combined.contains("cambium") || combined.contains("epmp") || combined.contains("cnmaestro")) {
            return "cambium";
        }
        return "other";
    }

    private static class HttpBannerInfo {
        String title = "";
        String serverHeader = "";
        String wwwAuth = "";
        String location = "";
        String bodySnippet = "";
        int webPort = 0;
        boolean webHttps = false;
    }

    private static HttpBannerInfo fetchHttpBanner(String host, int port, boolean useHttps) {
        HttpBannerInfo info = new HttpBannerInfo();
        info.webPort = port;
        info.webHttps = useHttps;
        HttpURLConnection conn = null;
        try {
            String scheme = useHttps ? "https" : "http";
            URL url = new URL(scheme + "://" + host + ":" + port + "/");
            conn = (HttpURLConnection) url.openConnection();
            if (conn instanceof HttpsURLConnection) {
                HttpsURLConnection https = (HttpsURLConnection) conn;
                https.setSSLSocketFactory(createSslSocketFactoryForHost(host));
                https.setHostnameVerifier(LAN_AWARE_HOST_VERIFIER);
            }
            conn.setConnectTimeout(1100);
            conn.setReadTimeout(1100);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestMethod("GET");

            int code = conn.getResponseCode();
            info.serverHeader = safeStr(conn.getHeaderField("Server"), "");
            info.wwwAuth = safeStr(conn.getHeaderField("WWW-Authenticate"), "");
            info.location = safeStr(conn.getHeaderField("Location"), "");
            InputStream stream = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
            String html = readStreamLimited(stream, 14 * 1024);
            info.bodySnippet = html.length() > 3000 ? html.substring(0, 3000) : html;

            Matcher m = TITLE_PATTERN.matcher(html);
            if (m.find()) {
                String t = m.group(1).replaceAll("<[^>]+>", " ").replaceAll("\\s+", " ").trim();
                if (t.length() > 80) t = t.substring(0, 80);
                info.title = t;
            }
            if (info.title.isEmpty() && !info.wwwAuth.isEmpty()) {
                Matcher rm = REALM_PATTERN.matcher(info.wwwAuth);
                if (rm.find()) {
                    info.title = rm.group(1).trim();
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
        return info;
    }

    private static JSObject probeSingleHost(String ip, int timeoutMs, boolean fetchBanner, int[] portsToProbe) {
        List<Integer> openPorts = new ArrayList<>();
        double bestLatency = -1.0;

        // 1. Native ICMP/TCP reachability check (without spawning external shell binaries)
        double pingMs = probeHostReachabilityMs(ip, timeoutMs);
        if (pingMs >= 0) {
            bestLatency = pingMs;
        }

        // 2. TCP port check on common management/web ports
        for (int port : portsToProbe) {
            Socket s = new Socket();
            long start = System.nanoTime();
            try {
                s.connect(new InetSocketAddress(ip, port), timeoutMs);
                double ms = (System.nanoTime() - start) / 1_000_000.0;
                openPorts.add(port);
                if (bestLatency < 0 || ms < bestLatency) {
                    bestLatency = ms;
                }
            } catch (Exception ignored) {
            } finally {
                try {
                    s.close();
                } catch (Exception ignored) {
                }
            }
        }

        boolean reachable = (pingMs >= 0) || !openPorts.isEmpty();

        HttpBannerInfo banner = new HttpBannerInfo();
        if (reachable && fetchBanner) {
            int[] httpCandidates = new int[]{80, 8080, 8081, 81, 443, 8443};
            for (int p : httpCandidates) {
                if (openPorts.contains(p)) {
                    boolean https = (p == 443 || p == 8443);
                    banner = fetchHttpBanner(ip, p, https);
                    if (!banner.title.isEmpty() || !banner.serverHeader.isEmpty() || !banner.wwwAuth.isEmpty() || !banner.bodySnippet.isEmpty()) {
                        break;
                    }
                }
            }
        }

        String vendor = detectVendor(openPorts, banner.title, banner.serverHeader, banner.wwwAuth, banner.location, banner.bodySnippet);

        JSArray portsArr = new JSArray();
        for (Integer p : openPorts) {
            portsArr.put(p);
        }

        JSObject out = new JSObject();
        out.put("ip", ip);
        out.put("reachable", reachable);
        out.put("latencyMs", bestLatency >= 0 ? Math.round(bestLatency * 10.0) / 10.0 : 0.0);
        out.put("openPorts", portsArr);
        out.put("vendor", vendor);
        out.put("title", banner.title);
        out.put("serverHeader", banner.serverHeader);
        out.put("wwwAuth", banner.wwwAuth);
        out.put("webPort", banner.webPort);
        out.put("webHttps", banner.webHttps);
        return out;
    }

    @PluginMethod
    public void probeDevice(final PluginCall call) {
        final String host = safeStr(call.getString("host", ""), "").trim();
        final int timeoutMs = Math.max(250, Math.min(5000, safeInt(call.getInt("timeoutMs", 900), 900)));
        final boolean fetchBanner = Boolean.TRUE.equals(call.getBoolean("fetchBanner", true));

        if (host.isEmpty()) {
            call.reject("يرجى إدخال عنوان الجهاز.");
            return;
        }

        IO_POOL.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    JSObject res = probeSingleHost(host, timeoutMs, fetchBanner, FULL_PROBE_PORTS);
                    call.resolve(res);
                } catch (Exception ex) {
                    call.reject(ex.getMessage() != null ? ex.getMessage() : "فشل فحص الجهاز.");
                }
            }
        });
    }

    @PluginMethod
    public void getLocalSubnet(final PluginCall call) {
        IO_POOL.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    String preferredIp = null;
                    String fallbackIp = null;
                    Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
                    while (interfaces != null && interfaces.hasMoreElements()) {
                        NetworkInterface nif = interfaces.nextElement();
                        if (!nif.isUp() || nif.isLoopback() || nif.isVirtual()) continue;
                        String name = nif.getName().toLowerCase(Locale.US);
                        Enumeration<InetAddress> addrs = nif.getInetAddresses();
                        while (addrs.hasMoreElements()) {
                            InetAddress addr = addrs.nextElement();
                            if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                                String ip = addr.getHostAddress();
                                if (ip != null && !ip.startsWith("169.254.")) {
                                    if (name.startsWith("wlan") || name.startsWith("eth") || name.startsWith("ap")) {
                                        preferredIp = ip;
                                    } else if (fallbackIp == null) {
                                        fallbackIp = ip;
                                    }
                                }
                            }
                        }
                    }
                    String chosen = preferredIp != null ? preferredIp : fallbackIp;
                    String prefix = "";
                    if (chosen != null) {
                        int lastDot = chosen.lastIndexOf('.');
                        if (lastDot > 0) {
                            prefix = chosen.substring(0, lastDot);
                        }
                    }
                    JSObject ret = new JSObject();
                    ret.put("ip", chosen != null ? chosen : "");
                    ret.put("subnetPrefix", prefix);
                    call.resolve(ret);
                } catch (Exception ex) {
                    JSObject ret = new JSObject();
                    ret.put("ip", "");
                    ret.put("subnetPrefix", "");
                    call.resolve(ret);
                }
            }
        });
    }

    @PluginMethod
    public void scanSubnet(final PluginCall call) {
        final String subnetPrefix = safeStr(call.getString("subnetPrefix", ""), "").trim();
        final int startHost = Math.max(1, Math.min(254, safeInt(call.getInt("startHost", 1), 1)));
        final int endHost = Math.max(startHost, Math.min(254, safeInt(call.getInt("endHost", 254), 254)));
        final int timeoutMs = Math.max(180, Math.min(1200, safeInt(call.getInt("timeoutMs", 280), 280)));

        if (!subnetPrefix.matches("^\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$")) {
            call.reject("صيغة الشبكة غير صحيحة. مثال صحيح: 192.168.88 أو 192.168.1");
            return;
        }

        IO_POOL.execute(new Runnable() {
            @Override
            public void run() {
                ExecutorService scanPool = Executors.newFixedThreadPool(48);
                try {
                    List<Future<JSObject>> futures = new ArrayList<>();
                    for (int h = startHost; h <= endHost; h++) {
                        final String ip = subnetPrefix + "." + h;
                        futures.add(scanPool.submit(new Callable<JSObject>() {
                            @Override
                            public JSObject call() {
                                return probeSingleHost(ip, timeoutMs, true, SCAN_PROBE_PORTS);
                            }
                        }));
                    }

                    List<JSObject> found = new ArrayList<>();
                    for (Future<JSObject> f : futures) {
                        try {
                            JSObject item = f.get();
                            if (Boolean.TRUE.equals(item.getBoolean("reachable", false))) {
                                found.add(item);
                            }
                        } catch (Exception ignored) {
                        }
                    }

                    Collections.sort(found, new Comparator<JSObject>() {
                        @Override
                        public int compare(JSObject a, JSObject b) {
                            int oa = extractLastOctet(a.getString("ip", "0.0.0.0"));
                            int ob = extractLastOctet(b.getString("ip", "0.0.0.0"));
                            return Integer.compare(oa, ob);
                        }
                    });

                    JSArray arr = new JSArray();
                    for (JSObject item : found) {
                        arr.put(item);
                    }

                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("subnetPrefix", subnetPrefix);
                    ret.put("devices", arr);
                    call.resolve(ret);
                } catch (Exception ex) {
                    call.reject(ex.getMessage() != null ? ex.getMessage() : "فشل مسح الشبكة المحلية.");
                } finally {
                    scanPool.shutdownNow();
                }
            }
        });
    }

    @PluginMethod
    public void getAppInfo(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo pkg = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? pkg.getLongVersionCode()
                    : pkg.versionCode;
            JSObject ret = new JSObject();
            ret.put("packageName", ctx.getPackageName());
            ret.put("versionName", pkg.versionName != null ? pkg.versionName : "1.0.0");
            ret.put("versionCode", versionCode);
            call.resolve(ret);
        } catch (Exception ex) {
            JSObject ret = new JSObject();
            ret.put("packageName", "com.mousaad.networkapp");
            ret.put("versionName", "1.0.0");
            ret.put("versionCode", 1000);
            call.resolve(ret);
        }
    }

    private static boolean isTrustedReleaseUrl(String rawUrl) {
        if (rawUrl == null) return false;
        try {
            URL u = new URL(rawUrl.trim());
            if (!"https".equalsIgnoreCase(u.getProtocol())) return false;
            String host = u.getHost() != null ? u.getHost().toLowerCase(Locale.US) : "";
            return "github.com".equals(host)
                    || "www.github.com".equals(host)
                    || "objects.githubusercontent.com".equals(host)
                    || "release-assets.githubusercontent.com".equals(host)
                    || "github-releases.githubusercontent.com".equals(host);
        } catch (Exception ex) {
            return false;
        }
    }

    private static String bytesToHexLower(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    @PluginMethod
    public void downloadAndInstallApk(final PluginCall call) {
        final String rawUrl = safeStr(call.getString("url", ""), "").trim();
        final String expectedSha256 = safeStr(call.getString("sha256", ""), "").trim().toLowerCase(Locale.US);
        if (!isTrustedReleaseUrl(rawUrl)) {
            call.reject("رابط التحديث يجب أن يكون HTTPS من نطاقات GitHub الموثوقة فقط.");
            return;
        }

        IO_POOL.execute(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                InputStream in = null;
                FileOutputStream fos = null;
                try {
                    Context ctx = getContext();
                    String currentUrl = rawUrl;
                    int redirects = 0;
                    int status = 0;

                    while (redirects < 7) {
                        if (!isTrustedReleaseUrl(currentUrl)) {
                            throw new IOException("تم رفض رابط أو إعادة توجيه خارج نطاقات GitHub الموثوقة.");
                        }
                        URL urlObj = new URL(currentUrl);
                        conn = (HttpURLConnection) urlObj.openConnection();
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(30000);
                        conn.setInstanceFollowRedirects(false);
                        conn.setRequestMethod("GET");
                        conn.setRequestProperty("User-Agent", "MossadNet-Android-Updater");
                        conn.setRequestProperty("Accept", "application/vnd.android.package-archive,application/octet-stream,*/*");
                        status = conn.getResponseCode();
                        if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                            String nextLoc = conn.getHeaderField("Location");
                            conn.disconnect();
                            if (nextLoc == null || nextLoc.trim().isEmpty()) {
                                throw new IOException("رابط إعادة التوجيه فارغ.");
                            }
                            if (!isTrustedReleaseUrl(nextLoc)) {
                                throw new IOException("تم رفض إعادة توجيه غير آمنة أو خارج GitHub.");
                            }
                            currentUrl = nextLoc.trim();
                            redirects++;
                            continue;
                        }
                        break;
                    }

                    if (status < 200 || status >= 300) {
                        throw new IOException("تعذر تنزيل التحديث من GitHub (HTTP " + status + ").");
                    }

                    long totalBytes = conn.getContentLengthLong();
                    File updatesDir = new File(ctx.getCacheDir(), "updates");
                    if (!updatesDir.exists()) {
                        updatesDir.mkdirs();
                    }
                    File apkFile = new File(updatesDir, "Mossad-Net-update.apk");
                    if (apkFile.exists()) {
                        apkFile.delete();
                    }

                    MessageDigest sha256 = MessageDigest.getInstance("SHA-256");
                    in = new BufferedInputStream(conn.getInputStream());
                    fos = new FileOutputStream(apkFile);
                    byte[] buf = new byte[16384];
                    byte[] headerBuf = new byte[4];
                    int headerLen = 0;
                    long downloaded = 0;
                    long lastEmitMs = 0;
                    int lastPercent = -1;
                    boolean checkedHeader = false;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        if (!checkedHeader) {
                            int toCopy = Math.min(4 - headerLen, n);
                            System.arraycopy(buf, 0, headerBuf, headerLen, toCopy);
                            headerLen += toCopy;
                            if (headerLen >= 4) {
                                // APK files are ZIP archives starting with PK\x03\x04
                                if (headerBuf[0] != 0x50 || headerBuf[1] != 0x4B || headerBuf[2] != 0x03 || headerBuf[3] != 0x04) {
                                    throw new IOException("الملف الذي تم تنزيله ليس ملف APK صالحاً.");
                                }
                                checkedHeader = true;
                            }
                        }
                        sha256.update(buf, 0, n);
                        fos.write(buf, 0, n);
                        downloaded += n;
                        long now = System.currentTimeMillis();
                        int percent = totalBytes > 0
                                ? (int) Math.min(100, Math.round((downloaded * 100.0) / totalBytes))
                                : -1;
                        if (percent != lastPercent && (now - lastEmitMs >= 150 || percent == 100)) {
                            lastEmitMs = now;
                            lastPercent = percent;
                            JSObject prog = new JSObject();
                            prog.put("percent", percent);
                            prog.put("downloadedBytes", downloaded);
                            prog.put("totalBytes", totalBytes);
                            notifyListeners("updateDownloadProgress", prog);
                        }
                    }
                    fos.flush();
                    fos.close();
                    fos = null;
                    in.close();
                    in = null;

                    if (apkFile.length() < 65536 || !checkedHeader) {
                        apkFile.delete();
                        throw new IOException("حجم ملف التحديث غير مكتمل.");
                    }

                    if (expectedSha256.length() == 64 && expectedSha256.matches("^[a-f0-9]{64}$")) {
                        String actualSha256 = bytesToHexLower(sha256.digest());
                        if (!expectedSha256.equals(actualSha256)) {
                            apkFile.delete();
                            throw new IOException("فشل التحقق من سلامة ملف APK (عدم تطابق SHA-256).");
                        }
                    }

                    JSObject doneProg = new JSObject();
                    doneProg.put("percent", 100);
                    doneProg.put("downloadedBytes", downloaded);
                    doneProg.put("totalBytes", downloaded);
                    notifyListeners("updateDownloadProgress", doneProg);

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                            && !ctx.getPackageManager().canRequestPackageInstalls()) {
                        Intent permIntent = new Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + ctx.getPackageName())
                        );
                        permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        ctx.startActivity(permIntent);

                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        ret.put("status", "needs_permission");
                        ret.put("message", "تم تنزيل التحديث بنجاح. فعّل السماح بتثبيت التطبيقات من Mossad Net ثم اضغط «تثبيت التحديث» مرة أخرى.");
                        call.resolve(ret);
                        return;
                    }

                    Uri apkUri = FileProvider.getUriForFile(
                            ctx,
                            ctx.getPackageName() + ".fileprovider",
                            apkFile
                    );
                    Intent installIntent = new Intent(Intent.ACTION_VIEW);
                    installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                    installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(installIntent);

                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("status", "installer_opened");
                    ret.put("message", "تم تنزيل النسخة الجديدة وفتح شاشة التثبيت المباشر.");
                    call.resolve(ret);
                } catch (Exception ex) {
                    String msg = ex.getMessage();
                    call.reject(msg != null && !msg.isEmpty() ? msg : "تعذر تنزيل وتثبيت التحديث.");
                } finally {
                    if (fos != null) {
                        try { fos.close(); } catch (Exception ignored) {}
                    }
                    if (in != null) {
                        try { in.close(); } catch (Exception ignored) {}
                    }
                    if (conn != null) {
                        conn.disconnect();
                    }
                }
            }
        });
    }

    private static final String AUTH_PREFS_NAME = "mossad_net_auth_storage";
    private static final String AUTH_KEYSTORE_ALIAS = "mossad_net_auth_aes_v1";
    private static final String AUTH_ENC_PREFIX = "enc_v1:";

    private static SecretKey getOrCreateAuthSecretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(AUTH_KEYSTORE_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(AUTH_KEYSTORE_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                AUTH_KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build();
        keyGen.init(spec);
        return keyGen.generateKey();
    }

    private static String encryptAuthValue(String plaintext) throws Exception {
        if (plaintext == null || plaintext.isEmpty()) return "";
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            throw new IllegalStateException("Android Keystore AES-GCM requires API 23+");
        }
        SecretKey key = getOrCreateAuthSecretKey();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] iv = cipher.getIV();
        byte[] ct = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        byte[] combined = new byte[1 + iv.length + ct.length];
        combined[0] = (byte) iv.length;
        System.arraycopy(iv, 0, combined, 1, iv.length);
        System.arraycopy(ct, 0, combined, 1 + iv.length, ct.length);
        return AUTH_ENC_PREFIX + Base64.encodeToString(combined, Base64.NO_WRAP);
    }

    private static String decryptAuthValue(String stored) throws Exception {
        if (stored == null || stored.isEmpty()) return "";
        if (!stored.startsWith(AUTH_ENC_PREFIX)) {
            // Backward compatibility for pre-encryption stored values
            return stored;
        }
        byte[] combined = Base64.decode(stored.substring(AUTH_ENC_PREFIX.length()), Base64.NO_WRAP);
        if (combined.length < 14) return "";
        int ivLen = combined[0] & 0xFF;
        if (ivLen <= 0 || 1 + ivLen >= combined.length) return "";
        byte[] iv = new byte[ivLen];
        byte[] ct = new byte[combined.length - 1 - ivLen];
        System.arraycopy(combined, 1, iv, 0, ivLen);
        System.arraycopy(combined, 1 + ivLen, ct, 0, ct.length);
        SecretKey key = getOrCreateAuthSecretKey();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
        return new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void setAuthStorage(PluginCall call) {
        String key = safeStr(call.getString("key", ""), "").trim();
        String value = call.getString("value", "");
        if (key.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        try {
            String toStore = (value != null && !value.isEmpty()) ? encryptAuthValue(value) : "";
            SharedPreferences prefs = getContext().getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putString(key, toStore).apply();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject(ex.getMessage() != null ? ex.getMessage() : "Failed saving encrypted auth storage");
        }
    }

    @PluginMethod
    public void getAuthStorage(PluginCall call) {
        String key = safeStr(call.getString("key", ""), "").trim();
        if (key.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("value", "");
            call.resolve(ret);
            return;
        }
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE);
            String raw = prefs.getString(key, "");
            String val = raw != null && !raw.isEmpty() ? decryptAuthValue(raw) : "";
            JSObject ret = new JSObject();
            ret.put("value", val != null ? val : "");
            call.resolve(ret);
        } catch (Exception ex) {
            JSObject ret = new JSObject();
            ret.put("value", "");
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void removeAuthStorage(PluginCall call) {
        String key = safeStr(call.getString("key", ""), "").trim();
        try {
            if (!key.isEmpty()) {
                SharedPreferences prefs = getContext().getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit().remove(key).apply();
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception ex) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            call.resolve(ret);
        }
    }

    private boolean isBatteryOptimizationIgnored(Context ctx) {
        if (ctx == null) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
        } catch (Exception ignored) {
            return false;
        }
    }

    @PluginMethod
    public void startBackgroundService(PluginCall call) {
        Context ctx = getContext();
        String title = safeStr(call.getString("title", "Mossad Net يعمل في الخلفية"), "Mossad Net يعمل في الخلفية");
        String body = safeStr(
                call.getString("body", "المزامنة التلقائية مع Firebase والرد الفوري على العملاء نشطان"),
                "المزامنة التلقائية مع Firebase والرد الفوري على العملاء نشطان"
        );
        try {
            // Request POST_NOTIFICATIONS runtime permission gently on Android 13+ so foreground status notification displays
            if (Build.VERSION.SDK_INT >= 33 && getActivity() != null) {
                if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
                    ActivityCompat.requestPermissions(
                            getActivity(),
                            new String[]{Manifest.permission.POST_NOTIFICATIONS},
                            4402
                    );
                }
            }
            MossadBackgroundService.setEnabledInPrefs(ctx, true);
            Intent serviceIntent = new Intent(ctx, MossadBackgroundService.class);
            serviceIntent.setAction(MossadBackgroundService.ACTION_START);
            serviceIntent.putExtra(MossadBackgroundService.EXTRA_TITLE, title);
            serviceIntent.putExtra(MossadBackgroundService.EXTRA_BODY, body);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(serviceIntent);
            } else {
                ctx.startService(serviceIntent);
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("running", true);
            ret.put("enabled", true);
            ret.put("batteryOptimizationIgnored", isBatteryOptimizationIgnored(ctx));
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject(ex.getMessage() != null ? ex.getMessage() : "تعذر تشغيل خدمة الخلفية.");
        }
    }

    @PluginMethod
    public void stopBackgroundService(PluginCall call) {
        Context ctx = getContext();
        try {
            MossadBackgroundService.setEnabledInPrefs(ctx, false);
            Intent stopIntent = new Intent(ctx, MossadBackgroundService.class);
            stopIntent.setAction(MossadBackgroundService.ACTION_STOP);
            ctx.startService(stopIntent);
        } catch (Exception ignored) {
            try {
                ctx.stopService(new Intent(ctx, MossadBackgroundService.class));
            } catch (Exception ignored2) {
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("running", false);
        ret.put("enabled", false);
        ret.put("batteryOptimizationIgnored", isBatteryOptimizationIgnored(ctx));
        call.resolve(ret);
    }

    @PluginMethod
    public void getBackgroundServiceStatus(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        ret.put("running", MossadBackgroundService.isRunning());
        ret.put("enabled", MossadBackgroundService.isEnabledInPrefs(ctx));
        ret.put("batteryOptimizationIgnored", isBatteryOptimizationIgnored(ctx));
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestBatteryOptimizationExemption(PluginCall call) {
        Context ctx = getContext();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !isBatteryOptimizationIgnored(ctx)) {
                try {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(intent);
                } catch (Exception primaryEx) {
                    Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(fallback);
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("batteryOptimizationIgnored", isBatteryOptimizationIgnored(ctx));
            call.resolve(ret);
        } catch (Exception ex) {
            call.reject(ex.getMessage() != null ? ex.getMessage() : "تعذر فتح إعدادات البطارية.");
        }
    }

    @PluginMethod
    public void exitApp(PluginCall call) {
        call.resolve();
        if (getActivity() != null) {
            getActivity().runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (MossadBackgroundService.isRunning()) {
                        // Move app smoothly to background so sync & instant replies stay alive 24/7
                        getActivity().moveTaskToBack(true);
                    } else {
                        getActivity().finishAffinity();
                    }
                }
            });
        }
    }

    private static final String ALERTS_CHANNEL_ID = "mossad_alerts_channel";

    private void ensureAlertsNotificationChannel(Context ctx) {
        if (ctx == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (nm.getNotificationChannel(ALERTS_CHANNEL_ID) != null) return;
            NotificationChannel ch = new NotificationChannel(
                    ALERTS_CHANNEL_ID,
                    "تنبيهات Mossad Net الفورية",
                    NotificationManager.IMPORTANCE_HIGH
            );
            ch.setDescription("إشعارات أعطال الشبكة وطلبات التجديد وتحديثات الباقة والردود");
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[]{0, 180, 90, 180});
            nm.createNotificationChannel(ch);
        } catch (Exception ignored) {
        }
    }

    private boolean isNotificationPermissionGranted(Context ctx) {
        if (ctx == null) return false;
        if (Build.VERSION.SDK_INT >= 33) {
            return ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
        }
        try {
            return NotificationManagerCompat.from(ctx).areNotificationsEnabled();
        } catch (Exception ignored) {
            return true;
        }
    }

    @PluginMethod
    public void getNotificationPermission(PluginCall call) {
        Context ctx = getContext();
        boolean granted = isNotificationPermissionGranted(ctx);
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        ret.put("denied", !granted && Build.VERSION.SDK_INT < 33);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        Context ctx = getContext();
        ensureAlertsNotificationChannel(ctx);
        boolean granted = isNotificationPermissionGranted(ctx);
        if (!granted && Build.VERSION.SDK_INT >= 33) {
            try {
                requestPermissionForAlias("notifications", call, "notificationsPermissionCallback");
                return;
            } catch (Exception ignored) {
            }
        }
        JSObject ret = new JSObject();
        ret.put("granted", isNotificationPermissionGranted(ctx));
        ret.put("requested", false);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PermissionCallback
    private void notificationsPermissionCallback(PluginCall call) {
        Context ctx = getContext();
        ensureAlertsNotificationChannel(ctx);
        JSObject ret = new JSObject();
        ret.put("granted", isNotificationPermissionGranted(ctx));
        ret.put("requested", true);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void showLocalNotification(PluginCall call) {
        Context ctx = getContext();
        String title = safeStr(call.getString("title", "تنبيه Mossad Net"), "تنبيه Mossad Net");
        String body = safeStr(call.getString("body", ""), "");
        String tag = safeStr(call.getString("tag", ""), "");
        String severity = safeStr(call.getString("severity", "info"), "info").toLowerCase(Locale.US);

        try {
            ensureAlertsNotificationChannel(ctx);
            if (!isNotificationPermissionGranted(ctx)) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                call.resolve(ret);
                return;
            }

            Intent openIntent = new Intent(ctx, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent pendingIntent = PendingIntent.getActivity(ctx, 4410, openIntent, piFlags);

            int smallIcon = ctx.getApplicationInfo().icon;
            if (smallIcon == 0) {
                smallIcon = android.R.drawable.ic_dialog_info;
            }

            int priority = "critical".equals(severity)
                    ? NotificationCompat.PRIORITY_MAX
                    : "warning".equals(severity)
                    ? NotificationCompat.PRIORITY_HIGH
                    : NotificationCompat.PRIORITY_DEFAULT;

            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, ALERTS_CHANNEL_ID)
                    .setSmallIcon(smallIcon)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                    .setContentIntent(pendingIntent)
                    .setAutoCancel(true)
                    .setPriority(priority)
                    .setDefaults(NotificationCompat.DEFAULT_ALL);

            int notifId = !tag.isEmpty()
                    ? (Math.abs(tag.hashCode()) % 800000) + 10000
                    : (int) (System.currentTimeMillis() % 800000) + 10000;

            NotificationManagerCompat.from(ctx).notify(notifId, builder.build());

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("notificationId", notifId);
            call.resolve(ret);
        } catch (Exception ex) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            call.resolve(ret);
        }
    }

    private static int extractLastOctet(String ip) {
        if (ip == null) return 0;
        int idx = ip.lastIndexOf('.');
        if (idx < 0) return 0;
        try {
            return Integer.parseInt(ip.substring(idx + 1));
        } catch (Exception ignored) {
            return 0;
        }
    }
}
