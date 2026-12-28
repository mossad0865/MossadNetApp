import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useNetWatch } from './NetWatchContext';
import { useWispOps } from './WispOpsContext';
import {
  buildAdminSnapshotNotifications,
  buildCustomerSnapshotNotifications,
  clearReadNotifications,
  countUnreadNotifications,
  isCategoryEnabled,
  loadNotificationPrefs,
  loadSeenKeys,
  loadStoredInbox,
  markAllNotificationsRead,
  markNotificationRead,
  mergeIncomingNotifications,
  saveNotificationPrefs,
  saveSeenKeys,
  saveStoredInbox,
  type AppNotificationItem,
  type NotificationAudience,
  type NotificationCategory,
  type NotificationPrefs,
  type NotificationSeverity,
  type NotificationTargetTab,
} from '../lib/notificationEngine';
import {
  dispatchSystemNotification,
  getUnifiedNotificationPermission,
  playNotificationChime,
  requestUnifiedNotificationPermission,
  subscribeForegroundFcmMessages,
  triggerNotificationVibration,
  type UnifiedNotificationPermission,
} from '../lib/fcmPush';
import { canUserViewTab } from '../lib/rbacPermissions';
import type { ActiveTab } from '../types/netwatch';

export interface LiveToastItem {
  id: string;
  title: string;
  body: string;
  severity: NotificationSeverity;
  category: NotificationCategory;
  targetTab?: NotificationTargetTab;
  targetId?: string;
  createdAt: number;
}

export interface PushNoticeInput {
  title: string;
  body: string;
  severity?: NotificationSeverity;
  category?: NotificationCategory;
  targetTab?: NotificationTargetTab;
  targetId?: string;
  persistInInbox?: boolean;
  triggerOs?: boolean;
  playSound?: boolean;
}

interface NotificationContextValue {
  audience: NotificationAudience | null;
  items: AppNotificationItem[];
  unreadCount: number;
  toasts: LiveToastItem[];
  prefs: NotificationPrefs;
  osPermission: UnifiedNotificationPermission;
  notify: (input: PushNoticeInput) => void;
  markRead: (id: string) => void;
  markAllRead: () => void;
  clearRead: () => void;
  dismissToast: (id: string) => void;
  updatePrefs: (patch: Partial<NotificationPrefs>) => void;
  toggleCategory: (category: NotificationCategory) => void;
  enableOsNotifications: () => Promise<UnifiedNotificationPermission>;
}

const NotificationContext = createContext<NotificationContextValue | null>(null);

const TOAST_TTL_MS = 6500;
const MAX_VISIBLE_TOASTS = 4;

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    user,
    mode,
    alerts,
    agentHeartbeat,
    customerProfile,
    customerControlOrder,
  } = useNetWatch();

  const {
    renewalRequests,
    supportTickets,
    invoices,
    announcements,
    customerRenewalRequest,
    customerSupportTicket,
  } = useWispOps();

  const audience: NotificationAudience | null =
    mode === 'customer' ? 'customer' : user ? 'admin' : null;

  const scopeKey = useMemo(() => {
    if (!audience) return '';
    if (audience === 'customer') {
      return `customer_${customerProfile?.accessKey || 'anon'}`;
    }
    return `admin_${user?.uid || 'anon'}`;
  }, [audience, customerProfile?.accessKey, user?.uid]);

  const [prefs, setPrefs] = useState<NotificationPrefs>(() => loadNotificationPrefs());
  const [osPermission, setOsPermission] = useState<UnifiedNotificationPermission>('default');
  const [items, setItems] = useState<AppNotificationItem[]>([]);
  const [toasts, setToasts] = useState<LiveToastItem[]>([]);

  const seenKeysRef = useRef<string[]>([]);
  const hydratedScopeRef = useRef<string>('');
  const hydrationGraceUntilRef = useRef<number>(0);
  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const prefsRef = useRef<NotificationPrefs>(prefs);
  prefsRef.current = prefs;

  // Check OS notification permission on mount & when returning to tab
  useEffect(() => {
    let active = true;
    const syncPerm = () => {
      void getUnifiedNotificationPermission().then((perm) => {
        if (active) setOsPermission(perm);
      });
    };
    syncPerm();
    const onVis = () => {
      if (document.visibilityState === 'visible') syncPerm();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  // Cleanup toast timers on unmount
  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<LiveToastItem, 'id' | 'createdAt'>) => {
      const id = `toast_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const entry: LiveToastItem = {
        ...toast,
        id,
        createdAt: Date.now(),
      };
      setToasts((prev) => [entry, ...prev].slice(0, MAX_VISIBLE_TOASTS));
      const timer = setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, TOAST_TTL_MS);
      toastTimersRef.current.set(id, timer);
    },
    []
  );

  const deliverChannels = useCallback(
    (item: {
      title: string;
      body: string;
      severity: NotificationSeverity;
      category: NotificationCategory;
      tag?: string;
      targetTab?: NotificationTargetTab;
      targetId?: string;
      triggerOs?: boolean;
      playSound?: boolean;
    }) => {
      const currentPrefs = prefsRef.current;
      if (currentPrefs.toastEnabled) {
        pushToast({
          title: item.title,
          body: item.body,
          severity: item.severity,
          category: item.category,
          targetTab: item.targetTab,
          targetId: item.targetId,
        });
      }
      if (item.playSound !== false && currentPrefs.soundEnabled) {
        playNotificationChime(item.severity);
      }
      if (currentPrefs.vibrateEnabled) {
        triggerNotificationVibration(item.severity);
      }
      if (item.triggerOs !== false && currentPrefs.osEnabled) {
        void dispatchSystemNotification({
          title: item.title,
          body: item.body,
          tag: item.tag,
          severity: item.severity,
          data: {
            targetTab: item.targetTab || '',
            targetId: item.targetId || '',
          },
        });
      }
    },
    [pushToast]
  );

  // Reset and load persisted inbox & seen keys when user/scope switches
  useEffect(() => {
    if (!scopeKey) {
      hydratedScopeRef.current = '';
      hydrationGraceUntilRef.current = 0;
      seenKeysRef.current = [];
      setItems([]);
      return;
    }
    const storedInbox = loadStoredInbox(scopeKey);
    const storedSeen = loadSeenKeys(scopeKey);
    seenKeysRef.current = storedSeen;
    hydratedScopeRef.current = '';
    hydrationGraceUntilRef.current = Date.now() + 2500;
    setItems(storedInbox);
  }, [scopeKey]);

  // React to existing real-time Firestore/demo streams (0 extra Firestore reads!)
  useEffect(() => {
    if (!audience || !scopeKey) return;

    const rawIncoming =
      audience === 'admin'
        ? buildAdminSnapshotNotifications({
            alerts,
            renewalRequests,
            supportTickets,
            invoices,
            agentHeartbeat,
            mode: 'firebase',
          })
        : buildCustomerSnapshotNotifications({
            profile: customerProfile,
            announcements,
            renewalRequest: customerRenewalRequest,
            supportTicket: customerSupportTicket,
            controlOrder: customerControlOrder,
          });

    const incoming =
      audience === 'admin'
        ? rawIncoming.filter((item) => {
            if (!item.targetTab) return true;
            const mappedTab: ActiveTab =
              item.targetTab === 'devices' ? 'overview' : (item.targetTab as ActiveTab);
            return canUserViewTab(user, mappedTab);
          })
        : rawIncoming;

    const isInitialHydration =
      hydratedScopeRef.current !== scopeKey || Date.now() < hydrationGraceUntilRef.current;
    hydratedScopeRef.current = scopeKey;

    setItems((prev) => {
      const merged = mergeIncomingNotifications({
        existing: prev,
        incoming,
        seenKeys: seenKeysRef.current,
        isInitialHydration,
        prefs: prefsRef.current,
      });

      seenKeysRef.current = merged.nextSeenKeys;
      saveSeenKeys(scopeKey, merged.nextSeenKeys);
      saveStoredInbox(scopeKey, merged.nextItems);

      if (merged.newlyTriggered.length > 0) {
        // Fire live channels for up to 3 freshest events at once to stay clean & pleasant
        const batch = merged.newlyTriggered.slice(0, 3);
        for (const ev of batch) {
          deliverChannels({
            title: ev.title,
            body: ev.body,
            severity: ev.severity,
            category: ev.category,
            tag: ev.dedupKey,
            targetTab: ev.targetTab,
            targetId: ev.targetId,
          });
        }
      }

      return merged.nextItems;
    });
  }, [
    audience,
    scopeKey,
    mode,
    alerts,
    renewalRequests,
    supportTickets,
    invoices,
    agentHeartbeat,
    customerProfile,
    announcements,
    customerRenewalRequest,
    customerSupportTicket,
    customerControlOrder,
    deliverChannels,
    user,
  ]);

  // Listen for foreground Firebase Cloud Messaging push messages when app is open
  useEffect(() => {
    if (!audience || !scopeKey) return;
    return subscribeForegroundFcmMessages((payload) => {
      const nowIso = new Date().toISOString();
      const dedupKey = `fcm:${payload.data?.alertId || payload.data?.tag || Date.now()}`;
      const severity =
        payload.data?.severity === 'critical' ||
        payload.data?.severity === 'warning' ||
        payload.data?.severity === 'success'
          ? payload.data.severity
          : 'info';
      const newItem: AppNotificationItem = {
        id: `notif_fcm_${Date.now().toString(36)}`,
        dedupKey,
        audience,
        category: 'network',
        severity,
        title: payload.title,
        body: payload.body,
        createdAt: nowIso,
        read: false,
        targetTab: audience === 'admin' ? 'alerts' : 'usage',
      };
      setItems((prev) => {
        const next = [newItem, ...prev.filter((i) => i.dedupKey !== dedupKey)].slice(0, 60);
        saveStoredInbox(scopeKey, next);
        return next;
      });
      if (isCategoryEnabled(prefsRef.current, 'network')) {
        deliverChannels({
          title: newItem.title,
          body: newItem.body,
          severity: newItem.severity,
          category: newItem.category,
          tag: dedupKey,
          targetTab: newItem.targetTab,
        });
      }
    });
  }, [audience, scopeKey, mode, deliverChannels]);

  const notify = useCallback(
    (input: PushNoticeInput) => {
      const severity: NotificationSeverity = input.severity || 'info';
      const category: NotificationCategory = input.category || 'system';
      const nowIso = new Date().toISOString();
      const id = `notif_act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

      if (input.persistInInbox && audience && scopeKey) {
        const entry: AppNotificationItem = {
          id,
          dedupKey: id,
          audience,
          category,
          severity,
          title: input.title,
          body: input.body,
          createdAt: nowIso,
          read: false,
          targetTab: input.targetTab,
          targetId: input.targetId,
        };
        setItems((prev) => {
          const next = [entry, ...prev].slice(0, 60);
          saveStoredInbox(scopeKey, next);
          return next;
        });
      }

      deliverChannels({
        title: input.title,
        body: input.body,
        severity,
        category,
        tag: id,
        targetTab: input.targetTab,
        targetId: input.targetId,
        triggerOs: input.triggerOs ?? false,
        playSound: input.playSound ?? true,
      });
    },
    [audience, scopeKey, deliverChannels]
  );

  const markRead = useCallback(
    (id: string) => {
      setItems((prev) => {
        const next = markNotificationRead(prev, id);
        if (scopeKey) saveStoredInbox(scopeKey, next);
        return next;
      });
    },
    [scopeKey]
  );

  const markAllRead = useCallback(() => {
    setItems((prev) => {
      const next = markAllNotificationsRead(prev);
      if (scopeKey) saveStoredInbox(scopeKey, next);
      return next;
    });
  }, [scopeKey]);

  const clearRead = useCallback(() => {
    setItems((prev) => {
      const next = clearReadNotifications(prev);
      if (scopeKey) saveStoredInbox(scopeKey, next);
      return next;
    });
  }, [scopeKey]);

  const updatePrefs = useCallback((patch: Partial<NotificationPrefs>) => {
    setPrefs((prev) => {
      const next: NotificationPrefs = {
        ...prev,
        ...patch,
        categories: patch.categories
          ? { ...prev.categories, ...patch.categories }
          : prev.categories,
      };
      saveNotificationPrefs(next);
      return next;
    });
  }, []);

  const toggleCategory = useCallback((category: NotificationCategory) => {
    setPrefs((prev) => {
      const next: NotificationPrefs = {
        ...prev,
        categories: {
          ...prev.categories,
          [category]: !prev.categories[category],
        },
      };
      saveNotificationPrefs(next);
      return next;
    });
  }, []);

  const enableOsNotifications = useCallback(async (): Promise<UnifiedNotificationPermission> => {
    const perm = await requestUnifiedNotificationPermission();
    setOsPermission(perm);
    if (perm === 'granted') {
      updatePrefs({ osEnabled: true });
      notify({
        title: 'تم تفعيل إشعارات الجهاز بنجاح',
        body: 'ستصلك الآن تنبيهات الأعطال وطلبات التجديد وتحديثات الباقة فوراً.',
        severity: 'success',
        category: 'system',
        persistInInbox: false,
        triggerOs: true,
      });
    }
    return perm;
  }, [notify, updatePrefs]);

  const unreadCount = useMemo(() => countUnreadNotifications(items), [items]);

  const value = useMemo<NotificationContextValue>(
    () => ({
      audience,
      items,
      unreadCount,
      toasts,
      prefs,
      osPermission,
      notify,
      markRead,
      markAllRead,
      clearRead,
      dismissToast,
      updatePrefs,
      toggleCategory,
      enableOsNotifications,
    }),
    [
      audience,
      items,
      unreadCount,
      toasts,
      prefs,
      osPermission,
      notify,
      markRead,
      markAllRead,
      clearRead,
      dismissToast,
      updatePrefs,
      toggleCategory,
      enableOsNotifications,
    ]
  );

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
};

export function useNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    throw new Error('useNotifications must be used inside NotificationProvider');
  }
  return ctx;
}
