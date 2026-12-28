import React, { useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  ExternalLink,
  Layers,
  MapPin,
  Minus,
  Navigation,
  Plus,
  Radio,
  Users,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { useWispOps } from '../context/WispOpsContext';
import type { Device, PortalProfile } from '../types/netwatch';

const TILE_SIZE = 256;
// Default Egypt / Cairo center when no coordinates are set yet
const DEFAULT_LAT = 30.0444;
const DEFAULT_LNG = 31.2357;

function latLngToWorld(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const sinLat = Math.sin((clampedLat * Math.PI) / 180);
  const x = ((lng + 180) / 360) * scale;
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

function worldToLatLng(x: number, y: number, zoom: number): { lat: number; lng: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const lng = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return {
    lat: Math.round(lat * 1_000_000) / 1_000_000,
    lng: Math.round(lng * 1_000_000) / 1_000_000,
  };
}

interface MapTarget {
  kind: 'device' | 'subscriber';
  id: string;
  label: string;
  sublabel: string;
  lat?: number;
  lng?: number;
}

export const GeoMapPage: React.FC = () => {
  const { devices, deviceStates, portalProfiles, isAdmin, userPermissions } = useNetWatch();
  const canEditMapGps = isAdmin && userPermissions.canEditDevices;
  const { updateDeviceGps, updateSubscriberGps } = useWispOps();

  const initialCenter = useMemo(() => {
    const firstDev = devices.find((d) => typeof d.lat === 'number' && typeof d.lng === 'number');
    if (firstDev && firstDev.lat != null && firstDev.lng != null) {
      return { lat: firstDev.lat, lng: firstDev.lng };
    }
    const firstSub = portalProfiles.find(
      (p) => typeof p.lat === 'number' && typeof p.lng === 'number'
    );
    if (firstSub && firstSub.lat != null && firstSub.lng != null) {
      return { lat: firstSub.lat, lng: firstSub.lng };
    }
    return { lat: DEFAULT_LAT, lng: DEFAULT_LNG };
  }, [devices, portalProfiles]);

  const [center, setCenter] = useState(initialCenter);
  const [zoom, setZoom] = useState(14);
  const [showDevices, setShowDevices] = useState(true);
  const [showSubscribers, setShowSubscribers] = useState(true);
  const [showLinks, setShowLinks] = useState(true);
  const [placementTarget, setPlacementTarget] = useState<MapTarget | null>(null);
  const [selectedPin, setSelectedPin] = useState<MapTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; worldX: number; worldY: number; moved: boolean } | null>(null);

  const VIEW_W = 900;
  const VIEW_H = 540;

  const centerWorld = useMemo(
    () => latLngToWorld(center.lat, center.lng, zoom),
    [center.lat, center.lng, zoom]
  );

  const tiles = useMemo(() => {
    const maxTile = Math.pow(2, zoom);
    const minTileX = Math.floor((centerWorld.x - VIEW_W / 2) / TILE_SIZE) - 1;
    const maxTileX = Math.floor((centerWorld.x + VIEW_W / 2) / TILE_SIZE) + 1;
    const minTileY = Math.floor((centerWorld.y - VIEW_H / 2) / TILE_SIZE) - 1;
    const maxTileY = Math.floor((centerWorld.y + VIEW_H / 2) / TILE_SIZE) + 1;

    const list: Array<{ key: string; url: string; left: number; top: number }> = [];
    for (let ty = minTileY; ty <= maxTileY; ty++) {
      if (ty < 0 || ty >= maxTile) continue;
      for (let tx = minTileX; tx <= maxTileX; tx++) {
        const wrappedX = ((tx % maxTile) + maxTile) % maxTile;
        list.push({
          key: `${zoom}_${tx}_${ty}`,
          url: `https://tile.openstreetmap.org/${zoom}/${wrappedX}/${ty}.png`,
          left: tx * TILE_SIZE - centerWorld.x + VIEW_W / 2,
          top: ty * TILE_SIZE - centerWorld.y + VIEW_H / 2,
        });
      }
    }
    return list;
  }, [centerWorld.x, centerWorld.y, zoom]);

  const project = (lat: number, lng: number) => {
    const w = latLngToWorld(lat, lng, zoom);
    return {
      x: w.x - centerWorld.x + VIEW_W / 2,
      y: w.y - centerWorld.y + VIEW_H / 2,
    };
  };

  const placedDevices = useMemo(
    () => devices.filter((d) => typeof d.lat === 'number' && typeof d.lng === 'number'),
    [devices]
  );

  const placedSubscribers = useMemo(
    () => portalProfiles.filter((p) => typeof p.lat === 'number' && typeof p.lng === 'number'),
    [portalProfiles]
  );

  const deviceLinks = useMemo(() => {
    const byId = new Map<string, Device>();
    placedDevices.forEach((d) => byId.set(d.id, d));
    const lines: Array<{ id: string; from: Device; to: Device }> = [];
    for (const d of placedDevices) {
      if (d.parentId && byId.has(d.parentId)) {
        lines.push({ id: `${d.parentId}_${d.id}`, from: byId.get(d.parentId)!, to: d });
      }
    }
    return lines;
  }, [placedDevices]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      worldX: centerWorld.x,
      worldY: centerWorld.y,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragRef.current;
    if (!st) return;
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      st.moved = true;
      const nextLatLng = worldToLatLng(st.worldX - dx, st.worldY - dy, zoom);
      setCenter(nextLatLng);
    }
  };

  const handlePointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragRef.current;
    dragRef.current = null;
    if (!st || st.moved || !placementTarget || !viewportRef.current) return;

    const rect = viewportRef.current.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * VIEW_W;
    const relY = ((e.clientY - rect.top) / rect.height) * VIEW_H;
    const worldX = centerWorld.x + (relX - VIEW_W / 2);
    const worldY = centerWorld.y + (relY - VIEW_H / 2);
    const coords = worldToLatLng(worldX, worldY, zoom);

    if (placementTarget.kind === 'device') {
      await updateDeviceGps(placementTarget.id, coords.lat, coords.lng);
    } else {
      await updateSubscriberGps(placementTarget.id, coords.lat, coords.lng);
    }
    setNotice(
      `تم تثبيت موقع (${placementTarget.label}) عند الإحداثيات ${coords.lat}, ${coords.lng}.`
    );
    setSelectedPin({ ...placementTarget, lat: coords.lat, lng: coords.lng });
    setPlacementTarget(null);
  };

  const handleUseBrowserGps = () => {
    if (!navigator.geolocation) {
      setNotice('المتصفح لا يدعم تحديد الموقع الجغرافي GPS.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCenter({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setZoom(16);
        setNotice('تم تحديد موقعك الحالي على الخريطة.');
      },
      () => {
        setNotice('تعذر الحصول على إذن GPS من المتصفح.');
      }
    );
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <MapPin className="w-5 h-5 text-cyan-500" />
            خريطة الأبراج والمشتركين الجغرافية (GPS / OpenStreetMap)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            مواقع الأبراج ({placedDevices.length}/{devices.length}) والمشتركين ({placedSubscribers.length}/{portalProfiles.length}) مع روابط الربط اللاسلكي وزر التوجيه الفوري لفني الصيانة عبر خرائط جوجل.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleUseBrowserGps}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Crosshair className="w-3.5 h-3.5 text-cyan-500" />
            موقعي الحالي
          </button>
          <button
            onClick={() => setShowDevices((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border ${
              showDevices
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                : 'border-slate-200 dark:border-slate-700 text-slate-500'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            الأبراج
          </button>
          <button
            onClick={() => setShowSubscribers((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border ${
              showSubscribers
                ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30'
                : 'border-slate-200 dark:border-slate-700 text-slate-500'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            المشتركين
          </button>
          <button
            onClick={() => setShowLinks((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border ${
              showLinks
                ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30'
                : 'border-slate-200 dark:border-slate-700 text-slate-500'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            الربط اللاسلكي
          </button>
        </div>
      </div>

      {placementTarget && (
        <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-2">
          <span>
            اضغط الآن على أي نقطة فوق الخريطة لتثبيت موقع <strong>{placementTarget.label}</strong>.
          </span>
          <button
            onClick={() => setPlacementTarget(null)}
            className="font-bold underline"
          >
            إلغاء التحديد
          </button>
        </div>
      )}

      {notice && (
        <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 px-4 py-2 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)} className="font-bold">
            إغلاق
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
        {/* Interactive OpenStreetMap Canvas */}
        <div className="xl:col-span-3 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 relative select-none">
          <div
            ref={viewportRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            className={`relative w-full aspect-[5/3] overflow-hidden touch-none ${
              placementTarget ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
            }`}
          >
            {/* OSM Slippy Map Tiles */}
            <div
              className="absolute inset-0"
              style={{
                transformOrigin: 'top left',
              }}
            >
              {tiles.map((t) => (
                <img
                  key={t.key}
                  src={t.url}
                  alt=""
                  draggable={false}
                  className="absolute pointer-events-none select-none dark:brightness-90"
                  style={{
                    left: `${(t.left / VIEW_W) * 100}%`,
                    top: `${(t.top / VIEW_H) * 100}%`,
                    width: `${(TILE_SIZE / VIEW_W) * 100}%`,
                    height: `${(TILE_SIZE / VIEW_H) * 100}%`,
                  }}
                />
              ))}
            </div>

            {/* Wireless Parent-Child Links SVG Overlay */}
            {showLinks && deviceLinks.length > 0 && (
              <svg
                viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
                preserveAspectRatio="none"
                className="absolute inset-0 w-full h-full pointer-events-none"
              >
                {deviceLinks.map((lnk) => {
                  const p1 = project(lnk.from.lat!, lnk.from.lng!);
                  const p2 = project(lnk.to.lat!, lnk.to.lng!);
                  const stObj = deviceStates[lnk.to.id];
                  const st = stObj?.status;
                  const stroke =
                    st === 'down'
                      ? '#f43f5e'
                      : (stObj?.packetLoss ?? 0) >= 5
                        ? '#f59e0b'
                        : '#10b981';
                  return (
                    <line
                      key={lnk.id}
                      x1={p1.x}
                      y1={p1.y}
                      x2={p2.x}
                      y2={p2.y}
                      stroke={stroke}
                      strokeWidth={3}
                      strokeDasharray={st === 'down' ? '6 4' : undefined}
                      opacity={0.85}
                    />
                  );
                })}
              </svg>
            )}

            {/* Device Pins */}
            {showDevices &&
              placedDevices.map((d) => {
                const pos = project(d.lat!, d.lng!);
                if (pos.x < -30 || pos.x > VIEW_W + 30 || pos.y < -30 || pos.y > VIEW_H + 30) {
                  return null;
                }
                const stObj = deviceStates[d.id];
                const st = stObj?.status ?? 'unknown';
                const pinBg =
                  st === 'down'
                    ? 'bg-rose-600 animate-pulse'
                    : st === 'up' && (stObj?.packetLoss ?? 0) >= 5
                      ? 'bg-amber-500'
                      : st === 'up'
                        ? 'bg-emerald-600'
                        : 'bg-slate-600';
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedPin({
                        kind: 'device',
                        id: d.id,
                        label: d.name,
                        sublabel: `${d.ip} • ${d.site || 'برج'}`,
                        lat: d.lat,
                        lng: d.lng,
                      });
                    }}
                    style={{
                      left: `${(pos.x / VIEW_W) * 100}%`,
                      top: `${(pos.y / VIEW_H) * 100}%`,
                    }}
                    className={`absolute -translate-x-1/2 -translate-y-1/2 px-2 py-1 rounded-full text-white shadow-lg border-2 border-white text-[10px] font-bold flex items-center gap-1 ${pinBg}`}
                  >
                    <Radio className="w-3 h-3" />
                    <span className="max-w-[90px] truncate">{d.name}</span>
                  </button>
                );
              })}

            {/* Subscriber Pins */}
            {showSubscribers &&
              placedSubscribers.map((sub: PortalProfile) => {
                const pos = project(sub.lat!, sub.lng!);
                if (pos.x < -30 || pos.x > VIEW_W + 30 || pos.y < -30 || pos.y > VIEW_H + 30) {
                  return null;
                }
                return (
                  <button
                    key={sub.accessKey}
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedPin({
                        kind: 'subscriber',
                        id: sub.accessKey,
                        label: sub.fullName,
                        sublabel: `${sub.umUsername} • ${sub.profile || 'مشترك'}`,
                        lat: sub.lat,
                        lng: sub.lng,
                      });
                    }}
                    style={{
                      left: `${(pos.x / VIEW_W) * 100}%`,
                      top: `${(pos.y / VIEW_H) * 100}%`,
                    }}
                    className={`absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full text-white shadow-md border-2 border-white flex items-center justify-center ${
                      sub.online ? 'bg-cyan-600' : 'bg-slate-500'
                    }`}
                    title={sub.fullName}
                  >
                    <Users className="w-3.5 h-3.5" />
                  </button>
                );
              })}
          </div>

          {/* Zoom Controls */}
          <div className="absolute top-3 left-3 flex flex-col gap-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(18, z + 1))}
              className="w-8 h-8 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-white shadow"
              title="تكبير"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(6, z - 1))}
              className="w-8 h-8 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-white shadow"
              title="تصغير"
            >
              <Minus className="w-4 h-4" />
            </button>
          </div>

          {/* Coordinates & OSM Attribution */}
          <div className="absolute bottom-2 right-2 bg-white/85 dark:bg-slate-900/85 px-2.5 py-1 rounded text-[10px] font-mono-num text-slate-600 dark:text-slate-300">
            {center.lat.toFixed(5)}, {center.lng.toFixed(5)} • Z{zoom} • © OpenStreetMap
          </div>

          {/* Selected Pin Floating Card */}
          {selectedPin && selectedPin.lat != null && selectedPin.lng != null && (
            <div className="absolute bottom-3 left-3 bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 rounded-xl p-3 shadow-xl max-w-xs space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-xs text-slate-900 dark:text-white">
                  {selectedPin.label}
                </span>
                <button
                  onClick={() => setSelectedPin(null)}
                  className="text-[11px] text-slate-400 hover:text-slate-600"
                >
                  ✕
                </button>
              </div>
              <div className="text-[11px] text-slate-500">{selectedPin.sublabel}</div>
              <div className="text-[10px] font-mono-num text-slate-400">
                {selectedPin.lat.toFixed(6)}, {selectedPin.lng.toFixed(6)}
              </div>
              <a
                href={`https://www.google.com/maps/dir/?api=1&destination=${selectedPin.lat},${selectedPin.lng}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-semibold"
              >
                <Navigation className="w-3 h-3" />
                فتح المسار في Google Maps
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}
        </div>

        {/* Right Sidebar: Pick & Place Towers / Subscribers */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-4 max-h-[540px] overflow-y-auto">
          <div>
            <h3 className="text-xs font-bold text-slate-900 dark:text-white mb-2 flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-emerald-500" />
              الأبراج والأجهزة ({devices.length})
            </h3>
            <div className="space-y-1.5">
              {devices.map((d) => {
                const hasGps = typeof d.lat === 'number' && typeof d.lng === 'number';
                return (
                  <div
                    key={d.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 dark:border-slate-800 px-2.5 py-2 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (hasGps) {
                          setCenter({ lat: d.lat!, lng: d.lng! });
                          setZoom(16);
                          setSelectedPin({
                            kind: 'device',
                            id: d.id,
                            label: d.name,
                            sublabel: `${d.ip} • ${d.site}`,
                            lat: d.lat,
                            lng: d.lng,
                          });
                        }
                      }}
                      className="text-right min-w-0 flex-1"
                    >
                      <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                        {d.name}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {hasGps ? 'تم تثبيت GPS ✓' : 'بدون موقع بعد'}
                      </div>
                    </button>
                    {canEditMapGps && (
                      <button
                        type="button"
                        onClick={() =>
                          setPlacementTarget({
                            kind: 'device',
                            id: d.id,
                            label: d.name,
                            sublabel: d.ip,
                          })
                        }
                        className="px-2 py-1 rounded bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[10px] font-semibold shrink-0"
                      >
                        {hasGps ? 'تغيير' : 'تحديد'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <h3 className="text-xs font-bold text-slate-900 dark:text-white mb-2 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-cyan-500" />
              المشتركين ({portalProfiles.length})
            </h3>
            <div className="space-y-1.5">
              {portalProfiles.slice(0, 30).map((sub) => {
                const hasGps = typeof sub.lat === 'number' && typeof sub.lng === 'number';
                return (
                  <div
                    key={sub.accessKey}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 dark:border-slate-800 px-2.5 py-2 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (hasGps) {
                          setCenter({ lat: sub.lat!, lng: sub.lng! });
                          setZoom(17);
                          setSelectedPin({
                            kind: 'subscriber',
                            id: sub.accessKey,
                            label: sub.fullName,
                            sublabel: sub.umUsername,
                            lat: sub.lat,
                            lng: sub.lng,
                          });
                        }
                      }}
                      className="text-right min-w-0 flex-1"
                    >
                      <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                        {sub.fullName}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {hasGps ? 'مُثبّت ✓' : sub.location || 'بدون إحداثيات'}
                      </div>
                    </button>
                    {canEditMapGps && (
                      <button
                        type="button"
                        onClick={() =>
                          setPlacementTarget({
                            kind: 'subscriber',
                            id: sub.accessKey,
                            label: sub.fullName,
                            sublabel: sub.umUsername,
                          })
                        }
                        className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-semibold shrink-0"
                      >
                        {hasGps ? 'تغيير' : 'تحديد'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
