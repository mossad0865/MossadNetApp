import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { RotateCcw, Save } from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { DEVICE_ROLE_LABELS, type Device, type DeviceState } from '../types/netwatch';

interface TopologyNodeData extends Record<string, unknown> {
  device: Device;
  state?: DeviceState;
  onSelect: (id: string) => void;
}

const DeviceTopologyNode: React.FC<NodeProps<Node<TopologyNodeData>>> = ({ data }) => {
  const { device, state, onSelect } = data;
  const status = state?.status ?? 'unknown';

  const borderColor = device.maintenanceMode
    ? 'border-amber-400 dark:border-amber-500'
    : status === 'up'
      ? 'border-emerald-500 dark:border-emerald-500'
      : status === 'down'
        ? 'border-rose-500 dark:border-rose-500'
        : 'border-slate-300 dark:border-slate-700';

  const statusText = device.maintenanceMode
    ? 'صيانة'
    : status === 'up'
      ? 'متصل'
      : status === 'down'
        ? 'منقطع'
        : 'غير معروف';

  const statusColor = device.maintenanceMode
    ? 'text-amber-600 dark:text-amber-400'
    : status === 'up'
      ? 'text-emerald-600 dark:text-emerald-400'
      : status === 'down'
        ? 'text-rose-600 dark:text-rose-400'
        : 'text-slate-500';

  return (
    <div
      className={`w-48 rounded-lg border-2 ${borderColor} bg-white dark:bg-slate-900 px-3 py-2.5 shadow-xs text-right`}
      dir="rtl"
    >
      <Handle type="target" position={Position.Top} className="!w-2 !h-2 !bg-slate-400" />
      <button
        type="button"
        onClick={() => onSelect(device.id)}
        className="w-full text-right space-y-1 cursor-pointer"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
            {DEVICE_ROLE_LABELS[device.role].split(' ')[0]}
          </span>
          <span className={`text-[11px] font-bold shrink-0 ${statusColor}`}>{statusText}</span>
        </div>
        <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
          {device.name}
        </div>
        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
          <span>{device.ip}</span>
          <span>{status === 'up' ? `${state?.latencyMs ?? 0}ms` : 'DOWN'}</span>
        </div>
      </button>
      <Handle type="source" position={Position.Bottom} className="!w-2 !h-2 !bg-slate-400" />
    </div>
  );
};

const nodeTypes = { wispDevice: DeviceTopologyNode };

function computeAutoLayout(
  devices: Device[],
  existingPositions: Record<string, { x: number; y: number }>
): Record<string, { x: number; y: number }> {
  const rankOrder: Record<string, number> = {
    core: 0,
    switch: 1,
    tower: 1,
    ap: 2,
    cpe: 3,
    other: 3,
  };
  const buckets = new Map<number, Device[]>();
  for (const d of devices) {
    const r = rankOrder[d.role] ?? 3;
    if (!buckets.has(r)) buckets.set(r, []);
    buckets.get(r)!.push(d);
  }
  const positions: Record<string, { x: number; y: number }> = {};
  for (const [rank, list] of buckets.entries()) {
    // Track max existing X in this rank so newly added nodes never overlap saved nodes
    let maxExistingX = -260;
    for (const d of list) {
      const saved = existingPositions[d.id];
      if (saved && saved.x > maxExistingX) maxExistingX = saved.x;
    }
    let nextNewX = maxExistingX >= 0 ? maxExistingX + 260 : 40;
    list.forEach((d, idx) => {
      if (existingPositions[d.id]) {
        positions[d.id] = existingPositions[d.id];
      } else {
        positions[d.id] = {
          x: maxExistingX >= 0 ? nextNewX : 40 + idx * 260,
          y: 20 + rank * 185,
        };
        nextNewX += 260;
      }
    });
  }
  return positions;
}

function compactBps(bps: number): string {
  if (bps >= 1_000_000_000) return `${(bps / 1_000_000_000).toFixed(1)}G`;
  if (bps >= 1_000_000) return `${Math.round(bps / 1_000_000)}M`;
  if (bps >= 1_000) return `${Math.round(bps / 1_000)}K`;
  return `${bps}b`;
}

interface Props {
  onSelectDevice: (deviceId: string) => void;
}

export const TopologyPage: React.FC<Props> = ({ onSelectDevice }) => {
  const { devices, deviceStates, topology, isAdmin, saveTopologyPositions } = useNetWatch();
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const resolvedPositions = useMemo(
    () => computeAutoLayout(devices, topology.positions),
    [devices, topology.positions]
  );

  const freshAutoPositions = useMemo(() => computeAutoLayout(devices, {}), [devices]);

  const initialNodes = useMemo<Node<TopologyNodeData>[]>(() => {
    return devices.map((dev) => ({
      id: dev.id,
      type: 'wispDevice',
      position: resolvedPositions[dev.id] ?? { x: 80, y: 80 },
      data: {
        device: dev,
        state: deviceStates[dev.id],
        onSelect: onSelectDevice,
      },
    }));
  }, [devices, deviceStates, resolvedPositions, onSelectDevice]);

  const initialEdges = useMemo<Edge[]>(() => {
    const devIds = new Set(devices.map((d) => d.id));
    return devices
      .filter((d) => d.parentId && devIds.has(d.parentId))
      .map((d) => {
        const st = deviceStates[d.id];
        const isDown = st?.status === 'down';
        const trafficLabel =
          st && !isDown
            ? `↓${compactBps(st.rxBps)} / ↑${compactBps(st.txBps)}`
            : 'منقطع';
        return {
          id: `edge-${d.parentId}-${d.id}`,
          source: d.parentId!,
          target: d.id,
          label: trafficLabel,
          animated: !isDown && (st?.rxBps ?? 0) > 100_000_000,
          markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
          style: {
            stroke: isDown ? '#e11d48' : '#0284c7',
            strokeWidth: isDown ? 2 : 1.75,
          },
          labelStyle: {
            fontSize: 10,
            fontFamily: 'JetBrains Mono, monospace',
            fill: isDown ? '#fda4af' : '#e2e8f0',
            fontWeight: 600,
          },
          labelBgPadding: [6, 3] as [number, number],
          labelBgBorderRadius: 4,
          labelBgStyle: {
            fill: isDown ? '#881337' : '#1e293b',
            fillOpacity: 0.92,
          },
        };
      });
  }, [devices, deviceStates]);

  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);

  useEffect(() => {
    setNodes(initialNodes);
  }, [initialNodes, setNodes]);

  useEffect(() => {
    setEdges(initialEdges);
  }, [initialEdges, setEdges]);

  const handleSaveLayout = useCallback(async () => {
    setSaving(true);
    setSavedNotice(null);
    const positions: Record<string, { x: number; y: number }> = {};
    for (const n of nodes) {
      positions[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
    }
    try {
      await saveTopologyPositions(positions);
      setSavedNotice('تم حفظ تخطيط خريطة الشبكة بنجاح.');
    } finally {
      setSaving(false);
    }
  }, [nodes, saveTopologyPositions]);

  const handleResetLayout = () => {
    setNodes((prev) =>
      prev.map((n) => ({
        ...n,
        position: freshAutoPositions[n.id] ?? n.position,
      }))
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">خريطة الشبكة التفاعلية</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            تسلسل الاتصال (Core → Tower → AP → CPE). اضغط على أي جهاز لفتح تفاصيله، أو اسحب العقد لإعادة ترتيب الخريطة.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleResetLayout}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            ترتيب تلقائي
          </button>
          {isAdmin && (
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveLayout}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'جاري الحفظ...' : 'حفظ التخطيط'}
            </button>
          )}
        </div>
      </div>

      {savedNotice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2 text-xs text-emerald-800 dark:text-emerald-200"
        >
          {savedNotice}
        </div>
      )}

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
        <span className="font-semibold text-emerald-600 dark:text-emerald-400">إطار أخضر: متصل</span>
        <span aria-hidden="true">·</span>
        <span className="font-semibold text-rose-600 dark:text-rose-400">إطار أحمر: منقطع</span>
        <span aria-hidden="true">·</span>
        <span className="font-semibold text-amber-600 dark:text-amber-400">إطار أصفر: صيانة</span>
      </div>

      <div
        className="h-[600px] w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden"
        dir="ltr"
        data-testid="topology-canvas"
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          fitView
          fitViewOptions={{ padding: 0.18 }}
          minZoom={0.35}
          maxZoom={1.6}
        >
          <Background gap={20} size={1} color="#94a3b8" className="opacity-30" />
          <Controls position="top-left" />
          <MiniMap position="bottom-left" pannable zoomable />
        </ReactFlow>
      </div>
    </div>
  );
};
