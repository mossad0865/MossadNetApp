import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import {
  buildMonthlyInvoicesFromProfiles,
  resolveInvoiceStatus,
} from '../lib/wispBilling';
import {
  deleteLocalRouterSecrets,
  loadActiveRouterId,
  loadLocalRouterSecretsMap,
  routerProfileToAdminVault,
  sanitizeRouterProfileForCloud,
  saveActiveRouterId,
  saveLocalRouterSecrets,
  type LocalRouterSecrets,
} from '../lib/multiRouter';
import { useNetWatch } from './NetWatchContext';
import { isAdminVaultConfigured } from '../lib/adminVault';
import { buildPortalProfileFromUserMan } from '../lib/customerPortal';
import {
  computeEndTimeFromDuration,
  isUnlimitedExpiryLiteral,
  pickEffectiveValidity,
} from '../lib/packageExpiry';
import { renewSubscriberOnMikrotik } from '../lib/usermanSync';
import type {
  BillingInvoice,
  ExpenseRecord,
  NetworkAnnouncement,
  PaymentMethod,
  RenewalExecutionStatus,
  RenewalRequest,
  RouterProfile,
  SupportTicket,
  TicketCategory,
  TicketStatus,
} from '../types/netwatch';

const LS_INVOICES = 'mossad_wisp_invoices_v1';
const LS_EXPENSES = 'mossad_wisp_expenses_v1';
const LS_RENEWALS = 'mossad_wisp_renewals_v1';
const LS_TICKETS = 'mossad_wisp_tickets_v1';
const LS_ANNOUNCEMENTS = 'mossad_wisp_announcements_v1';
const LS_ROUTERS = 'mossad_wisp_routers_v1';

function readLs<T>(key: string, fallback: T): T {
  try {
    if (typeof window === 'undefined') return fallback;
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const lsWriteTimers = new Map<string, ReturnType<typeof setTimeout>>();

function writeLs<T>(key: string, value: T): void {
  if (typeof window === 'undefined') return;
  const existingTimer = lsWriteTimers.get(key);
  if (existingTimer) clearTimeout(existingTimer);
  const timer = setTimeout(() => {
    lsWriteTimers.delete(key);
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // ignore quota errors
    }
  }, 800);
  lsWriteTimers.set(key, timer);
}

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function getCurrentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

const THIS_MONTH = getCurrentMonth();

const DEMO_INVOICES: BillingInvoice[] = [
  {
    id: 'inv_demo_1',
    customerName: 'أحمد محمود حسن',
    phone: '01012345678',
    umUsername: 'ahmed_5678',
    packageName: 'باقة 20 ميجا',
    amountEgp: 220,
    paidAmountEgp: 220,
    status: 'paid',
    paymentMethod: 'vodafone_cash',
    referenceNumber: 'VFC-994128',
    collectedByUid: 'demo-admin',
    collectedByName: 'مدير الشبكة',
    collectorZone: 'شارع الجمهورية - برج 1',
    settledToAdmin: true,
    settledAt: new Date().toISOString(),
    dueDate: `${THIS_MONTH}-05`,
    paidAt: `${THIS_MONTH}-04T14:20:00.000Z`,
    createdAt: `${THIS_MONTH}-01T08:00:00.000Z`,
  },
  {
    id: 'inv_demo_2',
    customerName: 'سارة علي محمد',
    phone: '01122334455',
    umUsername: 'sara_4455',
    packageName: 'باقة 10 ميجا',
    amountEgp: 150,
    paidAmountEgp: 150,
    status: 'paid',
    paymentMethod: 'cash',
    collectedByUid: 'demo-collector-1',
    collectedByName: 'محمد (محصّل المنطقة الشرقية)',
    collectorZone: 'شارع المحطة',
    settledToAdmin: false,
    dueDate: `${THIS_MONTH}-05`,
    paidAt: `${THIS_MONTH}-06T11:15:00.000Z`,
    createdAt: `${THIS_MONTH}-01T08:00:00.000Z`,
  },
  {
    id: 'inv_demo_3',
    customerName: 'كريم طارق إبراهيم',
    phone: '01233445566',
    umUsername: 'kareem_net',
    packageName: 'باقة 30 ميجا',
    amountEgp: 300,
    paidAmountEgp: 150,
    status: 'partial',
    paymentMethod: 'instapay',
    referenceNumber: 'IPN-44210',
    collectedByUid: 'demo-collector-1',
    collectedByName: 'محمد (محصّل المنطقة الشرقية)',
    collectorZone: 'الميدان الغربي',
    settledToAdmin: false,
    dueDate: `${THIS_MONTH}-05`,
    paidAt: `${THIS_MONTH}-07T19:00:00.000Z`,
    notes: 'متبقي 150 ج.م الأسبوع القادم',
    createdAt: `${THIS_MONTH}-01T08:00:00.000Z`,
  },
  {
    id: 'inv_demo_4',
    customerName: 'محمود سعيد عبدالله',
    phone: '01555667788',
    umUsername: 'mahmoud_7788',
    packageName: 'باقة 20 ميجا',
    amountEgp: 220,
    paidAmountEgp: 0,
    status: 'overdue',
    paymentMethod: 'cash',
    collectorZone: 'برج النيل',
    settledToAdmin: false,
    dueDate: '2026-11-28',
    createdAt: `${THIS_MONTH}-01T08:00:00.000Z`,
  },
];

const DEMO_EXPENSES: ExpenseRecord[] = [
  {
    id: 'exp_demo_1',
    category: 'bandwidth',
    title: 'اشتراك خط الإنترنت الرئيسي (WE Business)',
    amountEgp: 4200,
    date: `${THIS_MONTH}-01`,
    notes: 'خط 200 ميجا + IP ثابت',
    createdBy: 'demo-admin',
    createdAt: `${THIS_MONTH}-01T10:00:00.000Z`,
  },
  {
    id: 'exp_demo_2',
    category: 'electricity',
    title: 'كهرباء وشحن بطاريات برج 1 و 2',
    amountEgp: 850,
    date: `${THIS_MONTH}-05`,
    createdBy: 'demo-admin',
    createdAt: `${THIS_MONTH}-05T10:00:00.000Z`,
  },
];

const DEMO_ANNOUNCEMENTS: NetworkAnnouncement[] = [
  {
    id: 'ann_demo_1',
    title: 'ترقية خط الإنترنت الرئيسي — سرعات أعلى!',
    message: 'تم رفع سعة الخط الرئيسي للشبكة لتحسين استقرار البث والمباريات مساءً. في حالة وجود أي ملاحظة يمكنك إرسال بلاغ دعم فني من البوابة.',
    severity: 'info',
    affectedSite: 'الكل',
    active: true,
    createdAt: new Date().toISOString(),
  },
];

const DEMO_RENEWALS: RenewalRequest[] = [
  {
    id: 'ren_demo_ahmed',
    accessKey: '000000000000000000000000000000000000000000000001',
    customerName: 'أحمد محمود حسن',
    phone: '01012345678',
    umUsername: 'ahmed_5678',
    requestedProfile: '30M-Monthly',
    amountEgp: 300,
    paymentMethod: 'vodafone_cash',
    paymentReference: 'VFC-884120',
    receiptNote: 'تم التحويل من رقم 01012345678 الساعة 8 مساءً',
    status: 'pending',
    executionStatus: 'idle',
    createdAt: new Date().toISOString(),
  },
];

const DEMO_ROUTERS: RouterProfile[] = [
  {
    id: 'router_main_core',
    name: 'الميكروتيك الرئيسي — المركز',
    site: 'المقر الرئيسي',
    host: '10.10.10.1',
    port: 8728,
    protocol: 'api',
    username: 'admin',
    usermanUrl: 'http://10.10.10.1/userman',
    usermanVersion: 'auto',
    isDefault: true,
    enabled: true,
    notes: 'CCR1009 — PPPoE + User Manager',
  },
  {
    id: 'router_north_branch',
    name: 'فرع البرج الشمالي',
    site: 'البرج الشمالي',
    host: '10.10.20.1',
    port: 8728,
    protocol: 'api',
    username: 'admin',
    usermanUrl: 'http://10.10.20.1/userman',
    usermanVersion: 'v7',
    isDefault: false,
    enabled: true,
    notes: 'RB4011 — Hotspot + Sector APs',
  },
];

export interface WispOpsContextValue {
  invoices: BillingInvoice[];
  expenses: ExpenseRecord[];
  renewalRequests: RenewalRequest[];
  supportTickets: SupportTicket[];
  announcements: NetworkAnnouncement[];
  routerProfiles: RouterProfile[];
  activeRouterId: string;
  customerRenewalRequest: RenewalRequest | null;
  customerSupportTicket: SupportTicket | null;
  isCollector: boolean;
  isStaff: boolean;

  saveInvoice: (invoice: Omit<BillingInvoice, 'id' | 'createdAt'> & { id?: string }) => Promise<void>;
  recordInvoicePayment: (
    invoiceId: string,
    paidAmountEgp: number,
    paymentMethod: PaymentMethod,
    referenceNumber?: string,
    notes?: string
  ) => Promise<void>;
  settleCollectorCustody: (collectorUid: string) => Promise<number>;
  deleteInvoice: (invoiceId: string) => Promise<void>;
  generateCurrentMonthInvoices: () => Promise<number>;

  saveExpense: (expense: Omit<ExpenseRecord, 'id' | 'createdAt'> & { id?: string }) => Promise<void>;
  deleteExpense: (expenseId: string) => Promise<void>;

  submitCustomerRenewal: (input: {
    requestedProfile: string;
    amountEgp: number;
    paymentMethod: PaymentMethod;
    paymentReference: string;
    receiptNote: string;
  }) => Promise<void>;
  reviewRenewalRequest: (
    requestId: string,
    decision: 'approved' | 'rejected',
    adminNote?: string,
    overrideProfile?: string
  ) => Promise<{ executionStatus?: RenewalExecutionStatus; message: string }>;
  retryRenewalExecution: (
    requestId: string,
    overrideProfile?: string
  ) => Promise<{ executionStatus: RenewalExecutionStatus; message: string }>;
  executeAdminCustomerPackageOrder: (input: {
    profile: import('../types/netwatch').PortalProfile;
    targetProfileName: string;
    amountEgp: number;
    paymentMethod: PaymentMethod;
    note?: string;
    recordInvoice?: boolean;
  }) => Promise<{
    requestId: string;
    executionStatus: RenewalExecutionStatus;
    message: string;
  }>;

  submitCustomerTicket: (input: { category: TicketCategory; description: string }) => Promise<void>;
  updateSupportTicket: (
    ticketId: string,
    patch: { status: TicketStatus; adminReply?: string }
  ) => Promise<void>;

  saveAnnouncement: (
    ann: Omit<NetworkAnnouncement, 'id' | 'createdAt'> & { id?: string }
  ) => Promise<void>;
  deleteAnnouncement: (announcementId: string) => Promise<void>;

  saveRouterProfile: (
    profile: Omit<RouterProfile, 'id'> & { id?: string },
    secrets?: Partial<LocalRouterSecrets>
  ) => Promise<void>;
  deleteRouterProfile: (routerId: string) => Promise<void>;
  selectActiveRouter: (routerId: string) => Promise<void>;

  updateDeviceGps: (deviceId: string, lat: number, lng: number) => Promise<void>;
  updateSubscriberGps: (accessKey: string, lat: number, lng: number) => Promise<void>;
}

const WispOpsContext = createContext<WispOpsContextValue | null>(null);

export const WispOpsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    mode,
    user,
    isAdmin,
    portalConfig,
    portalPackages,
    portalProfiles,
    customerProfile,
    isDemoCustomer,
    adminVault,
    autoSyncSupported,
    saveAdminVault,
    devices,
    saveDevice,
    savePortalProfile,
    dispatchCommand,
  } = useNetWatch();

  const reviewingRenewalsRef = useRef<Set<string>>(new Set());

  const isCollector = user?.role === 'collector';
  const isTechnician = user?.role === 'technician';
  const isStaff = isAdmin || isCollector || isTechnician;

  const [invoices, setInvoices] = useState<BillingInvoice[]>(() =>
    mode === 'demo' ? DEMO_INVOICES : readLs<BillingInvoice[]>(LS_INVOICES, [])
  );
  const [expenses, setExpenses] = useState<ExpenseRecord[]>(() =>
    mode === 'demo' ? DEMO_EXPENSES : readLs<ExpenseRecord[]>(LS_EXPENSES, [])
  );
  const [renewalRequests, setRenewalRequests] = useState<RenewalRequest[]>(() =>
    mode === 'demo' ? DEMO_RENEWALS : readLs<RenewalRequest[]>(LS_RENEWALS, [])
  );
  const [supportTickets, setSupportTickets] = useState<SupportTicket[]>(() =>
    mode === 'demo' ? [] : readLs<SupportTicket[]>(LS_TICKETS, [])
  );
  const [announcements, setAnnouncements] = useState<NetworkAnnouncement[]>(() =>
    mode === 'demo' ? DEMO_ANNOUNCEMENTS : readLs<NetworkAnnouncement[]>(LS_ANNOUNCEMENTS, [])
  );
  const [routerProfiles, setRouterProfiles] = useState<RouterProfile[]>(() =>
    mode === 'demo' ? DEMO_ROUTERS : readLs<RouterProfile[]>(LS_ROUTERS, [])
  );
  const [activeRouterId, setActiveRouterId] = useState<string>(() => loadActiveRouterId());

  const [customerRenewalRequest, setCustomerRenewalRequest] = useState<RenewalRequest | null>(null);
  const [customerSupportTicket, setCustomerSupportTicket] = useState<SupportTicket | null>(null);

  // Switch cleanly into demo data when entering demo mode
  useEffect(() => {
    if (mode === 'demo') {
      setInvoices((prev) => (prev.length ? prev : DEMO_INVOICES));
      setExpenses((prev) => (prev.length ? prev : DEMO_EXPENSES));
      setRenewalRequests((prev) => (prev.length ? prev : DEMO_RENEWALS));
      setAnnouncements((prev) => (prev.length ? prev : DEMO_ANNOUNCEMENTS));
      setRouterProfiles((prev) => (prev.length ? prev : DEMO_ROUTERS));
    }
  }, [mode]);

  // Public active announcements listener (works in both customer portal & admin)
  useEffect(() => {
    if (mode === 'demo') return;
    if (mode !== 'customer' && mode !== 'firebase') return;

    const q = isStaff
      ? query(collection(db, 'announcements'), limit(50))
      : query(collection(db, 'announcements'), where('active', '==', true), limit(20));

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: NetworkAnnouncement[] = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            title: String(data.title ?? ''),
            message: String(data.message ?? ''),
            severity:
              data.severity === 'outage' || data.severity === 'warning' ? data.severity : 'info',
            affectedSite: data.affectedSite ? String(data.affectedSite) : undefined,
            active: data.active !== false,
            createdAt: toIso(data.createdAt),
            expiresAt: data.expiresAt ? String(data.expiresAt) : undefined,
            updatedAt: data.updatedAt ? toIso(data.updatedAt) : undefined,
          };
        });
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setAnnouncements(list);
        writeLs(LS_ANNOUNCEMENTS, list);
      },
      () => {
        // Offline / rules not yet deployed -> keep local cache gracefully
      }
    );
    return () => unsub();
  }, [mode, isStaff]);

  // Customer-scoped listeners for own renewal request & latest support ticket
  useEffect(() => {
    if (mode !== 'customer' || isDemoCustomer || !customerProfile?.accessKey) {
      if (mode !== 'customer' || !customerProfile?.accessKey) {
        setCustomerRenewalRequest(null);
        setCustomerSupportTicket(null);
      }
      return;
    }
    const key = customerProfile.accessKey;

    const unsubRen = onSnapshot(
      doc(db, 'renewalRequests', key),
      (snap) => {
        if (!snap.exists()) {
          setCustomerRenewalRequest(null);
          return;
        }
        const d = snap.data() as Record<string, unknown>;
        const rawExec = String(d.executionStatus ?? 'idle');
        const executionStatus: RenewalExecutionStatus =
          rawExec === 'queued' ||
          rawExec === 'executing' ||
          rawExec === 'completed' ||
          rawExec === 'failed'
            ? rawExec
            : 'idle';
        setCustomerRenewalRequest({
          id: snap.id,
          accessKey: String(d.accessKey ?? key),
          customerName: String(d.customerName ?? customerProfile.fullName),
          phone: d.phone ? String(d.phone) : undefined,
          umUsername: String(d.umUsername ?? customerProfile.umUsername),
          requestedProfile: String(d.requestedProfile ?? ''),
          amountEgp: Number(d.amountEgp ?? 0),
          paymentMethod: (d.paymentMethod as PaymentMethod) || 'vodafone_cash',
          paymentReference: d.paymentReference ? String(d.paymentReference) : undefined,
          receiptNote: d.receiptNote ? String(d.receiptNote) : undefined,
          status:
            d.status === 'approved' || d.status === 'rejected' ? d.status : 'pending',
          reviewedBy: d.reviewedBy ? String(d.reviewedBy) : undefined,
          adminNote: d.adminNote ? String(d.adminNote) : undefined,
          executionStatus,
          executionNote: d.executionNote ? String(d.executionNote) : undefined,
          createdAt: toIso(d.createdAt),
          reviewedAt: d.reviewedAt ? toIso(d.reviewedAt) : undefined,
        });
      },
      () => {}
    );

    const unsubTic = onSnapshot(
      doc(db, 'supportTickets', key),
      (snap) => {
        if (!snap.exists()) {
          setCustomerSupportTicket(null);
          return;
        }
        const d = snap.data() as Record<string, unknown>;
        setCustomerSupportTicket({
          id: snap.id,
          accessKey: String(d.accessKey ?? key),
          customerName: String(d.customerName ?? customerProfile.fullName),
          phone: d.phone ? String(d.phone) : undefined,
          umUsername: String(d.umUsername ?? customerProfile.umUsername),
          category: (d.category as TicketCategory) || 'other',
          description: String(d.description ?? ''),
          status:
            d.status === 'in_progress' || d.status === 'resolved' ? d.status : 'open',
          adminReply: d.adminReply ? String(d.adminReply) : undefined,
          assignedTo: d.assignedTo ? String(d.assignedTo) : undefined,
          createdAt: toIso(d.createdAt),
          updatedAt: d.updatedAt ? toIso(d.updatedAt) : undefined,
        });
      },
      () => {}
    );

    return () => {
      unsubRen();
      unsubTic();
    };
  }, [mode, isDemoCustomer, customerProfile?.accessKey, customerProfile?.fullName, customerProfile?.umUsername]);

  // Staff (Admin & Collector) real-time Firestore listeners (deferred slightly after initial paint for snappier boot)
  useEffect(() => {
    if (mode !== 'firebase' || !isStaff) return;
    let cancelled = false;
    const unsubs: Array<() => void> = [];

    const startTimer = window.setTimeout(() => {
      if (cancelled) return;

      unsubs.push(
        onSnapshot(
          query(collection(db, 'billingInvoices'), limit(500)),
          (snap) => {
            const list: BillingInvoice[] = snap.docs.map((d) => {
              const x = d.data() as Record<string, unknown>;
              const amountEgp = Number(x.amountEgp ?? 0);
              const paidAmountEgp = Number(x.paidAmountEgp ?? 0);
              const dueDate = String(x.dueDate ?? getTodayIso());
              return {
                id: d.id,
                accessKey: x.accessKey ? String(x.accessKey) : undefined,
                customerName: String(x.customerName ?? ''),
                phone: x.phone ? String(x.phone) : undefined,
                umUsername: String(x.umUsername ?? ''),
                packageName: x.packageName ? String(x.packageName) : undefined,
                amountEgp,
                paidAmountEgp,
                status:
                  x.status === 'paid' || x.status === 'partial' || x.status === 'overdue' || x.status === 'unpaid'
                    ? x.status
                    : resolveInvoiceStatus(amountEgp, paidAmountEgp, dueDate),
                paymentMethod: (x.paymentMethod as PaymentMethod) || 'cash',
                referenceNumber: x.referenceNumber ? String(x.referenceNumber) : undefined,
                collectedByUid: x.collectedByUid ? String(x.collectedByUid) : undefined,
                collectedByName: x.collectedByName ? String(x.collectedByName) : undefined,
                collectorZone: x.collectorZone ? String(x.collectorZone) : undefined,
                settledToAdmin: Boolean(x.settledToAdmin),
                settledAt: x.settledAt ? toIso(x.settledAt) : undefined,
                dueDate,
                paidAt: x.paidAt ? toIso(x.paidAt) : undefined,
                notes: x.notes ? String(x.notes) : undefined,
                createdAt: toIso(x.createdAt),
                updatedAt: x.updatedAt ? toIso(x.updatedAt) : undefined,
              };
            });
            list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
            setInvoices(list);
            writeLs(LS_INVOICES, list);
          },
          (err) => {
            console.warn('[WispOps] billingInvoices listener error:', err.message);
          }
        )
      );

      if (isAdmin) {
        unsubs.push(
          onSnapshot(
            query(collection(db, 'expenses'), limit(300)),
            (snap) => {
              const list: ExpenseRecord[] = snap.docs.map((d) => {
                const x = d.data() as Record<string, unknown>;
                return {
                  id: d.id,
                  category: (x.category as ExpenseRecord['category']) || 'other',
                  title: String(x.title ?? ''),
                  amountEgp: Number(x.amountEgp ?? 0),
                  date: String(x.date ?? getTodayIso()),
                  notes: x.notes ? String(x.notes) : undefined,
                  createdBy: x.createdBy ? String(x.createdBy) : undefined,
                  createdAt: toIso(x.createdAt),
                  updatedAt: x.updatedAt ? toIso(x.updatedAt) : undefined,
                };
              });
              list.sort((a, b) => b.date.localeCompare(a.date));
              setExpenses(list);
              writeLs(LS_EXPENSES, list);
            },
            (err) => {
              console.warn('[WispOps] expenses listener error:', err.message);
            }
          )
        );
      }

      unsubs.push(
        onSnapshot(
          query(collection(db, 'renewalRequests'), limit(200)),
          (snap) => {
            const list: RenewalRequest[] = snap.docs.map((d) => {
              const x = d.data() as Record<string, unknown>;
              const rawExec = String(x.executionStatus ?? 'idle');
              const executionStatus: RenewalExecutionStatus =
                rawExec === 'queued' ||
                rawExec === 'executing' ||
                rawExec === 'completed' ||
                rawExec === 'failed'
                  ? rawExec
                  : 'idle';
              return {
                id: d.id,
                accessKey: String(x.accessKey ?? d.id),
                customerName: String(x.customerName ?? ''),
                phone: x.phone ? String(x.phone) : undefined,
                umUsername: String(x.umUsername ?? ''),
                requestedProfile: String(x.requestedProfile ?? ''),
                amountEgp: Number(x.amountEgp ?? 0),
                paymentMethod: (x.paymentMethod as PaymentMethod) || 'vodafone_cash',
                paymentReference: x.paymentReference ? String(x.paymentReference) : undefined,
                receiptNote: x.receiptNote ? String(x.receiptNote) : undefined,
                status: x.status === 'approved' || x.status === 'rejected' ? x.status : 'pending',
                reviewedBy: x.reviewedBy ? String(x.reviewedBy) : undefined,
                adminNote: x.adminNote ? String(x.adminNote) : undefined,
                executionStatus,
                executionNote: x.executionNote ? String(x.executionNote) : undefined,
                createdAt: toIso(x.createdAt),
                reviewedAt: x.reviewedAt ? toIso(x.reviewedAt) : undefined,
              };
            });
            list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
            setRenewalRequests(list);
            writeLs(LS_RENEWALS, list);
          },
          (err) => {
            console.warn('[WispOps] renewalRequests listener error:', err.message);
          }
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'supportTickets'), limit(200)),
          (snap) => {
            const list: SupportTicket[] = snap.docs.map((d) => {
              const x = d.data() as Record<string, unknown>;
              return {
                id: d.id,
                accessKey: String(x.accessKey ?? d.id),
                customerName: String(x.customerName ?? ''),
                phone: x.phone ? String(x.phone) : undefined,
                umUsername: String(x.umUsername ?? ''),
                category: (x.category as TicketCategory) || 'other',
                description: String(x.description ?? ''),
                status: x.status === 'in_progress' || x.status === 'resolved' ? x.status : 'open',
                adminReply: x.adminReply ? String(x.adminReply) : undefined,
                assignedTo: x.assignedTo ? String(x.assignedTo) : undefined,
                createdAt: toIso(x.createdAt),
                updatedAt: x.updatedAt ? toIso(x.updatedAt) : undefined,
              };
            });
            list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
            setSupportTickets(list);
            writeLs(LS_TICKETS, list);
          },
          (err) => {
            console.warn('[WispOps] supportTickets listener error:', err.message);
          }
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'routerProfiles'), limit(50)),
          (snap) => {
            const list: RouterProfile[] = snap.docs.map((d) => {
              const x = d.data() as Record<string, unknown>;
              return {
                id: d.id,
                name: String(x.name ?? d.id),
                site: x.site ? String(x.site) : undefined,
                host: String(x.host ?? '10.10.10.1'),
                port: Number(x.port ?? 8728),
                protocol:
                  x.protocol === 'api-ssl' || x.protocol === 'rest-https' || x.protocol === 'rest-http'
                    ? x.protocol
                    : 'api',
                username: String(x.username ?? 'admin'),
                usermanUrl: String(x.usermanUrl ?? `http://${x.host ?? '10.10.10.1'}/userman`),
                usermanVersion:
                  x.usermanVersion === 'v7' || x.usermanVersion === 'v6' ? x.usermanVersion : 'auto',
                isDefault: Boolean(x.isDefault),
                enabled: x.enabled !== false,
                notes: x.notes ? String(x.notes) : undefined,
                updatedAt: x.updatedAt ? toIso(x.updatedAt) : undefined,
              };
            });
            setRouterProfiles(list);
            writeLs(LS_ROUTERS, list);
          },
          (err) => {
            console.warn('[WispOps] routerProfiles listener error:', err.message);
          }
        )
      );
    }, 800);

    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
      for (const u of unsubs) u();
    };
  }, [mode, isStaff, isAdmin]);

  const saveInvoice = useCallback(
    async (input: Omit<BillingInvoice, 'id' | 'createdAt'> & { id?: string }) => {
      const id = input.id || makeId('inv');
      const nowIso = new Date().toISOString();
      const status = resolveInvoiceStatus(input.amountEgp, input.paidAmountEgp, input.dueDate);
      const isUpdate = Boolean(input.id && invoices.some((i) => i.id === input.id));
      const record: BillingInvoice = {
        ...input,
        id,
        status,
        collectedByUid:
          !isAdmin
            ? user?.uid
            : input.collectedByUid || (input.paidAmountEgp > 0 ? user?.uid : undefined),
        collectedByName:
          input.collectedByName ||
          (!isAdmin || input.paidAmountEgp > 0 ? user?.displayName || user?.email : undefined),
        settledToAdmin: isAdmin ? Boolean(input.settledToAdmin) : false,
        paidAt: input.paidAmountEgp > 0 ? input.paidAt || nowIso : undefined,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setInvoices((prev) => {
        const next = [record, ...prev.filter((i) => i.id !== id)];
        writeLs(LS_INVOICES, next);
        return next;
      });
      if (mode === 'firebase' && isStaff) {
        const payload: Record<string, unknown> = {
          customerName: record.customerName.slice(0, 120),
          umUsername: record.umUsername.slice(0, 80),
          amountEgp: Math.max(0, Math.min(1000000, Math.round(record.amountEgp))),
          paidAmountEgp: Math.max(0, Math.min(1000000, Math.round(record.paidAmountEgp))),
          status: record.status,
          paymentMethod: record.paymentMethod,
          dueDate: record.dueDate.slice(0, 32),
          settledToAdmin: record.settledToAdmin,
          updatedAt: serverTimestamp(),
        };
        if (record.accessKey) payload.accessKey = record.accessKey;
        if (record.phone) payload.phone = record.phone.slice(0, 32);
        if (record.packageName) payload.packageName = record.packageName.slice(0, 80);
        if (record.referenceNumber) payload.referenceNumber = record.referenceNumber.slice(0, 80);
        if (record.collectedByUid) payload.collectedByUid = record.collectedByUid;
        if (record.collectedByName) payload.collectedByName = record.collectedByName.slice(0, 120);
        if (record.collectorZone) payload.collectorZone = record.collectorZone.slice(0, 80);
        if (record.paidAt) payload.paidAt = record.paidAt.slice(0, 64);
        if (record.notes) payload.notes = record.notes.slice(0, 300);
        if (isUpdate) {
          await updateDoc(doc(db, 'billingInvoices', id), payload);
        } else {
          payload.createdAt = serverTimestamp();
          await setDoc(doc(db, 'billingInvoices', id), payload);
        }
      }
    },
    [mode, isStaff, isAdmin, user, invoices]
  );

  const recordInvoicePayment = useCallback(
    async (
      invoiceId: string,
      paidAmountEgp: number,
      paymentMethod: PaymentMethod,
      referenceNumber?: string,
      notes?: string
    ) => {
      const existing = invoices.find((i) => i.id === invoiceId);
      if (!existing) return;
      const clampedPaid = Math.max(0, Math.min(existing.amountEgp, Math.round(paidAmountEgp)));
      const nowIso = new Date().toISOString();
      const nextStatus = resolveInvoiceStatus(existing.amountEgp, clampedPaid, existing.dueDate);
      const updated: BillingInvoice = {
        ...existing,
        paidAmountEgp: clampedPaid,
        status: nextStatus,
        paymentMethod,
        referenceNumber: referenceNumber?.trim() || existing.referenceNumber,
        notes: notes?.trim() || existing.notes,
        collectedByUid: user?.uid || existing.collectedByUid,
        collectedByName: user?.displayName || user?.email || existing.collectedByName,
        settledToAdmin: isAdmin ? existing.settledToAdmin : false,
        paidAt: clampedPaid > 0 ? nowIso : undefined,
        updatedAt: nowIso,
      };
      setInvoices((prev) => {
        const next = prev.map((i) => (i.id === invoiceId ? updated : i));
        writeLs(LS_INVOICES, next);
        return next;
      });
      if (mode === 'firebase' && isStaff) {
        // Use updateDoc WITHOUT createdAt so Firestore Timestamp immutability rule (incoming().createdAt == existing().createdAt) passes
        const patch: Record<string, unknown> = {
          paidAmountEgp: updated.paidAmountEgp,
          status: updated.status,
          paymentMethod: updated.paymentMethod,
          updatedAt: serverTimestamp(),
        };
        if (isAdmin) {
          patch.settledToAdmin = updated.settledToAdmin;
        }
        if (updated.referenceNumber !== undefined) patch.referenceNumber = updated.referenceNumber.slice(0, 80);
        if (updated.collectedByUid) patch.collectedByUid = updated.collectedByUid;
        if (updated.collectedByName) patch.collectedByName = updated.collectedByName.slice(0, 120);
        if (updated.collectorZone) patch.collectorZone = updated.collectorZone.slice(0, 80);
        if (updated.paidAt) patch.paidAt = updated.paidAt;
        if (updated.notes !== undefined) patch.notes = updated.notes.slice(0, 300);
        await updateDoc(doc(db, 'billingInvoices', invoiceId), patch);
      }
    },
    [invoices, mode, isStaff, isAdmin, user]
  );

  const settleCollectorCustody = useCallback(
    async (collectorUid: string): Promise<number> => {
      if (!isAdmin) return 0;
      const targets = invoices.filter(
        (i) => i.collectedByUid === collectorUid && !i.settledToAdmin && i.paidAmountEgp > 0
      );
      const nowIso = new Date().toISOString();
      setInvoices((prev) => {
        const next = prev.map((i) =>
          i.collectedByUid === collectorUid && !i.settledToAdmin && i.paidAmountEgp > 0
            ? { ...i, settledToAdmin: true, settledAt: nowIso, updatedAt: nowIso }
            : i
        );
        writeLs(LS_INVOICES, next);
        return next;
      });
      if (mode === 'firebase') {
        for (const inv of targets) {
          await updateDoc(doc(db, 'billingInvoices', inv.id), {
            settledToAdmin: true,
            settledAt: nowIso,
            updatedAt: serverTimestamp(),
          });
        }
      }
      return targets.reduce((s, i) => s + i.paidAmountEgp, 0);
    },
    [invoices, isAdmin, mode]
  );

  const deleteInvoice = useCallback(
    async (invoiceId: string) => {
      setInvoices((prev) => {
        const next = prev.filter((i) => i.id !== invoiceId);
        writeLs(LS_INVOICES, next);
        return next;
      });
      if (mode === 'firebase' && isAdmin) {
        await deleteDoc(doc(db, 'billingInvoices', invoiceId));
      }
    },
    [mode, isAdmin]
  );

  const generateCurrentMonthInvoices = useCallback(async (): Promise<number> => {
    const monthPrefix = new Date().toISOString().slice(0, 7);
    const dueDate = `${monthPrefix}-05`;
    const created = buildMonthlyInvoicesFromProfiles(portalProfiles, invoices, monthPrefix, dueDate);
    if (created.length === 0) return 0;
    for (const inv of created) {
      await saveInvoice(inv);
    }
    return created.length;
  }, [portalProfiles, invoices, saveInvoice]);

  const saveExpense = useCallback(
    async (input: Omit<ExpenseRecord, 'id' | 'createdAt'> & { id?: string }) => {
      const id = input.id || makeId('exp');
      const isUpdate = Boolean(input.id && expenses.some((e) => e.id === input.id));
      const nowIso = new Date().toISOString();
      const rec: ExpenseRecord = {
        ...input,
        id,
        createdBy: user?.uid || 'admin',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setExpenses((prev) => {
        const next = [rec, ...prev.filter((e) => e.id !== id)];
        writeLs(LS_EXPENSES, next);
        return next;
      });
      if (mode === 'firebase' && isAdmin) {
        const payload: Record<string, unknown> = {
          category: rec.category,
          title: rec.title.slice(0, 120),
          amountEgp: Math.max(0, Math.min(10000000, Math.round(rec.amountEgp))),
          date: rec.date.slice(0, 32),
          createdBy: rec.createdBy,
          updatedAt: serverTimestamp(),
        };
        if (rec.notes) payload.notes = rec.notes.slice(0, 300);
        if (isUpdate) {
          await updateDoc(doc(db, 'expenses', id), payload);
        } else {
          payload.createdAt = serverTimestamp();
          await setDoc(doc(db, 'expenses', id), payload);
        }
      }
    },
    [mode, isAdmin, user, expenses]
  );

  const deleteExpense = useCallback(
    async (expenseId: string) => {
      setExpenses((prev) => {
        const next = prev.filter((e) => e.id !== expenseId);
        writeLs(LS_EXPENSES, next);
        return next;
      });
      if (mode === 'firebase' && isAdmin) {
        await deleteDoc(doc(db, 'expenses', expenseId));
      }
    },
    [mode, isAdmin]
  );

  const submitCustomerRenewal = useCallback(
    async (input: {
      requestedProfile: string;
      amountEgp: number;
      paymentMethod: PaymentMethod;
      paymentReference: string;
      receiptNote: string;
    }) => {
      if (!customerProfile?.accessKey) return;
      const nowIso = new Date().toISOString();
      const reqObj: RenewalRequest = {
        id: customerProfile.accessKey,
        accessKey: customerProfile.accessKey,
        customerName: customerProfile.fullName,
        phone: customerProfile.phone,
        umUsername: customerProfile.umUsername,
        requestedProfile: input.requestedProfile.trim().slice(0, 80) || customerProfile.profile || 'باقة شهرية',
        amountEgp: Math.max(0, Math.min(1000000, Math.round(Number(input.amountEgp) || 0))),
        paymentMethod: input.paymentMethod,
        paymentReference: input.paymentReference.trim().slice(0, 80) || undefined,
        receiptNote: input.receiptNote.trim().slice(0, 400) || undefined,
        status: 'pending',
        executionStatus: 'idle',
        executionNote: '',
        createdAt: nowIso,
      };
      const isResubmit = Boolean(customerRenewalRequest);
      setCustomerRenewalRequest(reqObj);
      setRenewalRequests((prev) => [reqObj, ...prev.filter((r) => r.id !== reqObj.id)]);
      if (mode === 'customer' && !isDemoCustomer) {
        const updatePatch: Record<string, unknown> = {
          requestedProfile: reqObj.requestedProfile,
          amountEgp: reqObj.amountEgp,
          paymentMethod: reqObj.paymentMethod,
          paymentReference: reqObj.paymentReference || '',
          receiptNote: reqObj.receiptNote || '',
          status: 'pending',
          executionStatus: 'idle',
          executionNote: '',
          createdAt: serverTimestamp(),
        };
        if (isResubmit) {
          await updateDoc(doc(db, 'renewalRequests', reqObj.id), updatePatch);
        } else {
          const payload: Record<string, unknown> = {
            accessKey: reqObj.accessKey,
            customerName: reqObj.customerName.slice(0, 120),
            umUsername: reqObj.umUsername.slice(0, 80),
            requestedProfile: reqObj.requestedProfile,
            amountEgp: reqObj.amountEgp,
            paymentMethod: reqObj.paymentMethod,
            status: 'pending',
            executionStatus: 'idle',
            executionNote: '',
            createdAt: serverTimestamp(),
          };
          if (reqObj.phone) payload.phone = reqObj.phone.slice(0, 32);
          if (reqObj.paymentReference) payload.paymentReference = reqObj.paymentReference;
          if (reqObj.receiptNote) payload.receiptNote = reqObj.receiptNote;
          try {
            await setDoc(doc(db, 'renewalRequests', reqObj.id), payload);
          } catch {
            // Document may already exist from a prior reviewed submission -> use allowed update fields
            await updateDoc(doc(db, 'renewalRequests', reqObj.id), updatePatch);
          }
        }
      }
    },
    [customerProfile, customerRenewalRequest, mode, isDemoCustomer]
  );

  const executeApprovedRenewal = useCallback(
    async (
      target: RenewalRequest,
      effectiveProfile: string,
      patchLocalRequest: (patch: Partial<RenewalRequest>) => void
    ): Promise<{ executionStatus: RenewalExecutionStatus; message: string }> => {
      const nowIso = new Date().toISOString();
      const matchedProfile = portalProfiles.find(
        (p) =>
          p.accessKey === target.accessKey ||
          (p.umUsername && p.umUsername.toLowerCase() === target.umUsername.toLowerCase())
      );
      const matchedCatalogPkg = portalPackages.find(
        (pkg) => pkg.profileName.trim().toLowerCase() === effectiveProfile.trim().toLowerCase()
      );
      const catalogOrPrevValidity =
        pickEffectiveValidity(matchedCatalogPkg?.validityLabel, matchedProfile?.validity, '30d') || '30d';

      if (mode === 'demo') {
        if (matchedProfile) {
          const demoEnd = isUnlimitedExpiryLiteral(catalogOrPrevValidity)
            ? undefined
            : computeEndTimeFromDuration(catalogOrPrevValidity, Date.now()) ||
              computeEndTimeFromDuration('30d', Date.now()) ||
              undefined;
          await savePortalProfile({
            ...matchedProfile,
            profile: effectiveProfile,
            validity: catalogOrPrevValidity,
            endTime: demoEnd,
            status: 'active',
            customerPaused: false,
            downloadUsed: 0,
            uploadUsed: 0,
            uptimeUsed: '00:00:00',
            lastSyncedAt: nowIso,
          });
        }
        const doneNote = `تم تجديد الباقة (${effectiveProfile}) وتصفير العدادات وتفعيل الاشتراك تلقائياً.`;
        patchLocalRequest({ executionStatus: 'completed', executionNote: doneNote });
        return { executionStatus: 'completed', message: doneNote };
      }

      // Firebase mode: Always route execution directly through the 24/7 OpenWrt LAN agent
      // (works identically from 4G, Wi-Fi, mobile, or desktop without hanging on phone LAN timeouts).
      try {
        const primaryDevice = devices.find((d) => d.type === 'mikrotik' && d.enabled) || devices[0];
        const targetDeviceId = primaryDevice?.id || 'primary-mikrotik';
        const activeKey =
          matchedProfile && /^[a-f0-9]{48}$/.test(matchedProfile.accessKey)
            ? matchedProfile.accessKey
            : target.accessKey;
        const cmdParams: Record<string, string | number | boolean> = {
          clientName: target.umUsername.slice(0, 128),
          profile: effectiveProfile.slice(0, 80),
          renewalId: target.id.slice(0, 128),
        };
        if (/^[a-f0-9]{48}$/.test(activeKey)) {
          cmdParams.accessKey = activeKey;
        }
        await dispatchCommand(
          targetDeviceId,
          'renew_package',
          cmdParams,
          `أمر تفعيل/تجديد الباقة (${effectiveProfile}) للمشترك ${target.customerName} (${target.umUsername}) عبر OpenWrt`
        );
        const queuedNote = `تم إرسال أمر تفعيل الباقة (${effectiveProfile}) إلى سيرفر OpenWrt — جاري حذف الباقات القديمة وتصفير العدادات وتفعيل الباقة على الميكروتيك.`;
        patchLocalRequest({ executionStatus: 'queued', executionNote: queuedNote });
        await updateDoc(doc(db, 'renewalRequests', target.id), {
          executionStatus: 'queued',
          executionNote: queuedNote.slice(0, 300),
        }).catch(() => undefined);
        return { executionStatus: 'queued', message: queuedNote };
      } catch (err) {
        const errMsg =
          err instanceof Error
            ? `تعذر إرسال أمر التجديد إلى OpenWrt: ${err.message}`
            : 'تعذر إرسال أمر التجديد إلى سيرفر OpenWrt.';
        patchLocalRequest({ executionStatus: 'failed', executionNote: errMsg.slice(0, 300) });
        await updateDoc(doc(db, 'renewalRequests', target.id), {
          executionStatus: 'failed',
          executionNote: errMsg.slice(0, 300),
        }).catch(() => undefined);
        return { executionStatus: 'failed', message: errMsg };
      }
    },
    [
      portalProfiles,
      portalPackages,
      mode,
      savePortalProfile,
      devices,
      dispatchCommand,
    ]
  );

  const reviewRenewalRequest = useCallback(
    async (
      requestId: string,
      decision: 'approved' | 'rejected',
      adminNote?: string,
      overrideProfile?: string
    ): Promise<{ executionStatus?: RenewalExecutionStatus; message: string }> => {
      if (mode === 'firebase' && !isAdmin) {
        return {
          executionStatus: 'failed',
          message: 'الموافقة والتجديد التلقائي متاحان لحساب المدير العام فقط.',
        };
      }
      const target = renewalRequests.find((r) => r.id === requestId);
      if (!target) return { message: 'لم يُعثر على طلب التجديد.' };

      if (reviewingRenewalsRef.current.has(requestId)) {
        return {
          executionStatus: target.executionStatus,
          message: 'جاري معالجة هذا الطلب بالفعل...',
        };
      }

      if (
        decision === 'approved' &&
        target.status === 'approved' &&
        (target.executionStatus === 'executing' ||
          target.executionStatus === 'queued' ||
          target.executionStatus === 'completed')
      ) {
        return {
          executionStatus: target.executionStatus,
          message: 'تمت الموافقة على هذا الطلب بالفعل — لا حاجة لإعادة الاعتماد.',
        };
      }

      reviewingRenewalsRef.current.add(requestId);
      try {
        const nowIso = new Date().toISOString();
        const reviewer = user?.displayName || user?.email || 'الإدارة';
        const effectiveProfile =
          (overrideProfile || '').trim().slice(0, 80) || target.requestedProfile;

        const patchLocalRequest = (patch: Partial<RenewalRequest>) => {
          setRenewalRequests((prev) => {
            const next = prev.map((r) => (r.id === requestId ? { ...r, ...patch } : r));
            writeLs(LS_RENEWALS, next);
            return next;
          });
        };

        if (decision === 'rejected') {
          patchLocalRequest({
            status: 'rejected',
            reviewedBy: reviewer,
            adminNote,
            executionStatus: 'idle',
            executionNote: '',
            reviewedAt: nowIso,
          });
          if (mode === 'firebase' && isAdmin) {
            await updateDoc(doc(db, 'renewalRequests', requestId), {
              status: 'rejected',
              reviewedBy: reviewer.slice(0, 120),
              adminNote: (adminNote || '').slice(0, 200),
              executionStatus: 'idle',
              executionNote: '',
              reviewedAt: serverTimestamp(),
            });
          }
          return { executionStatus: 'idle', message: 'تم رفض طلب التجديد وإبلاغ المشترك.' };
        }

        // Approved: mark executing immediately, record single deterministic paid invoice, then auto-renew
        const initialExecNote = `جاري تفعيل الباقة (${effectiveProfile}) وتصفير عدادات الاستهلاك على الميكروتيك...`;
        patchLocalRequest({
          requestedProfile: effectiveProfile,
          status: 'approved',
          reviewedBy: reviewer,
          adminNote,
          executionStatus: 'executing',
          executionNote: initialExecNote,
          reviewedAt: nowIso,
        });

        if (mode === 'firebase' && isAdmin) {
          await updateDoc(doc(db, 'renewalRequests', requestId), {
            requestedProfile: effectiveProfile.slice(0, 80),
            status: 'approved',
            reviewedBy: reviewer.slice(0, 120),
            adminNote: (adminNote || '').slice(0, 200),
            executionStatus: 'executing',
            executionNote: initialExecNote.slice(0, 300),
            reviewedAt: serverTimestamp(),
          });
        }

        // Deterministic invoice ID per renewal submission prevents duplicate invoices on double-clicks/retries
        const createdStamp = target.createdAt.replace(/[^0-9]/g, '').slice(0, 14) || '0';
        const safeReqSlug = target.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
        const detInvoiceId = `inv_ren_${safeReqSlug}_${createdStamp}`;
        if (!invoices.some((inv) => inv.id === detInvoiceId)) {
          await saveInvoice({
            id: detInvoiceId,
            accessKey: target.accessKey,
            customerName: target.customerName,
            phone: target.phone,
            umUsername: target.umUsername,
            packageName: effectiveProfile,
            amountEgp: target.amountEgp,
            paidAmountEgp: target.amountEgp,
            status: 'paid',
            paymentMethod: target.paymentMethod,
            referenceNumber: target.paymentReference,
            collectedByUid: user?.uid,
            collectedByName: reviewer,
            settledToAdmin: isAdmin,
            dueDate: getTodayIso(),
            paidAt: nowIso,
            notes: adminNote || target.receiptNote || 'تجديد من بوابة العميل',
          });
        }

        return await executeApprovedRenewal(target, effectiveProfile, patchLocalRequest);
      } finally {
        reviewingRenewalsRef.current.delete(requestId);
      }
    },
    [renewalRequests, invoices, user, mode, isAdmin, saveInvoice, executeApprovedRenewal]
  );

  const retryRenewalExecution = useCallback(
    async (
      requestId: string,
      overrideProfile?: string
    ): Promise<{ executionStatus: RenewalExecutionStatus; message: string }> => {
      if (mode === 'firebase' && !isAdmin) {
        return {
          executionStatus: 'failed',
          message: 'إعادة تنفيذ التجديد التلقائي متاحة لحساب المدير العام فقط.',
        };
      }
      const target = renewalRequests.find((r) => r.id === requestId);
      if (!target) {
        return { executionStatus: 'failed', message: 'لم يُعثر على طلب التجديد لإعادة التنفيذ.' };
      }
      if (target.status !== 'approved') {
        return {
          executionStatus: target.executionStatus || 'idle',
          message: 'يمكن إعادة التنفيذ فقط للطلبات التي تمت الموافقة عليها.',
        };
      }
      if (reviewingRenewalsRef.current.has(requestId)) {
        return { executionStatus: 'executing', message: 'جاري إعادة التنفيذ بالفعل...' };
      }

      reviewingRenewalsRef.current.add(requestId);
      try {
        const effectiveProfile =
          (overrideProfile || '').trim().slice(0, 80) || target.requestedProfile;

        const patchLocalRequest = (patch: Partial<RenewalRequest>) => {
          setRenewalRequests((prev) => {
            const next = prev.map((r) => (r.id === requestId ? { ...r, ...patch } : r));
            writeLs(LS_RENEWALS, next);
            return next;
          });
        };

        const retryNote = `جاري إعادة محاولة تفعيل الباقة (${effectiveProfile}) على الميكروتيك (بدون إصدار فاتورة جديدة)...`;
        patchLocalRequest({
          requestedProfile: effectiveProfile,
          executionStatus: 'executing',
          executionNote: retryNote,
        });

        if (mode === 'firebase' && isAdmin) {
          await updateDoc(doc(db, 'renewalRequests', requestId), {
            requestedProfile: effectiveProfile.slice(0, 80),
            executionStatus: 'executing',
            executionNote: retryNote.slice(0, 300),
          }).catch(() => undefined);
        }

        return await executeApprovedRenewal(target, effectiveProfile, patchLocalRequest);
      } finally {
        reviewingRenewalsRef.current.delete(requestId);
      }
    },
    [renewalRequests, mode, isAdmin, executeApprovedRenewal]
  );

  const executeAdminCustomerPackageOrder = useCallback(
    async (input: {
      profile: import('../types/netwatch').PortalProfile;
      targetProfileName: string;
      amountEgp: number;
      paymentMethod: PaymentMethod;
      note?: string;
      recordInvoice?: boolean;
    }): Promise<{
      requestId: string;
      executionStatus: RenewalExecutionStatus;
      message: string;
    }> => {
      if (mode === 'firebase' && !isAdmin) {
        return {
          requestId: '',
          executionStatus: 'failed',
          message: 'تنفيذ أوامر تجديد أو تغيير الباقة متاح لحساب المدير العام فقط.',
        };
      }
      const cleanProfileName = input.targetProfileName.trim().slice(0, 80);
      if (!cleanProfileName) {
        return {
          requestId: '',
          executionStatus: 'failed',
          message: 'يرجى اختيار الباقة المطلوبة أولاً.',
        };
      }
      const targetKey = input.profile.accessKey;
      const nowIso = new Date().toISOString();
      const reviewer = user?.displayName || user?.email || 'الإدارة';
      const safeAmount = Math.max(0, Number(input.amountEgp) || 0);
      const isChange =
        Boolean(input.profile.profile) &&
        input.profile.profile.trim().toLowerCase() !== cleanProfileName.toLowerCase();
      const defaultNote = isChange
        ? `تغيير/ترقية الباقة من الإدارة إلى (${cleanProfileName})`
        : `تجديد الباقة من الإدارة (${cleanProfileName})`;
      const adminNote = (input.note || '').trim().slice(0, 200) || defaultNote;

      // Use subscriber's accessKey as renewalRequests doc ID in Firebase (consistent with customer portal schema)
      // or a unique slug in demo mode so history is visible.
      const requestId =
        mode === 'firebase' && /^[a-f0-9]{48}$/.test(targetKey)
          ? targetKey
          : makeId('ord');

      const orderRecord: RenewalRequest = {
        id: requestId,
        accessKey: targetKey,
        customerName: input.profile.fullName,
        phone: input.profile.phone,
        umUsername: input.profile.umUsername,
        requestedProfile: cleanProfileName,
        amountEgp: safeAmount,
        paymentMethod: input.paymentMethod,
        receiptNote: adminNote,
        status: 'approved',
        reviewedBy: reviewer,
        adminNote,
        executionStatus: 'executing',
        executionNote: `جاري إرسال أمر (${cleanProfileName}) إلى سيرفر OpenWrt...`,
        createdAt: nowIso,
        reviewedAt: nowIso,
      };

      const upsertLocalRequest = (patch: Partial<RenewalRequest>) => {
        setRenewalRequests((prev) => {
          const mergedRec = { ...orderRecord, ...patch };
          const exists = prev.some((r) => r.id === requestId);
          const next = exists
            ? prev.map((r) => (r.id === requestId ? { ...r, ...patch } : r))
            : [mergedRec, ...prev];
          writeLs(LS_RENEWALS, next);
          return next;
        });
      };

      upsertLocalRequest({});

      if (mode === 'firebase' && isAdmin && /^[a-f0-9]{48}$/.test(requestId)) {
        try {
          await setDoc(doc(db, 'renewalRequests', requestId), {
            accessKey: targetKey,
            customerName: input.profile.fullName.slice(0, 120),
            phone: (input.profile.phone || '').slice(0, 32),
            umUsername: input.profile.umUsername.slice(0, 80),
            requestedProfile: cleanProfileName,
            amountEgp: safeAmount,
            paymentMethod: input.paymentMethod,
            receiptNote: adminNote,
            status: 'approved',
            reviewedBy: reviewer.slice(0, 120),
            adminNote,
            executionStatus: 'executing',
            executionNote: `جاري إرسال أمر (${cleanProfileName}) إلى سيرفر OpenWrt...`,
            createdAt: serverTimestamp(),
            reviewedAt: serverTimestamp(),
          });
        } catch (err) {
          console.warn('executeAdminCustomerPackageOrder renewalRequests write warning:', err);
        }
      }

      if (input.recordInvoice !== false && safeAmount > 0) {
        await saveInvoice({
          accessKey: targetKey,
          customerName: input.profile.fullName,
          phone: input.profile.phone,
          umUsername: input.profile.umUsername,
          packageName: cleanProfileName,
          amountEgp: safeAmount,
          paidAmountEgp: safeAmount,
          status: 'paid',
          paymentMethod: input.paymentMethod,
          collectedByUid: user?.uid,
          collectedByName: reviewer,
          settledToAdmin: isAdmin,
          dueDate: getTodayIso(),
          paidAt: nowIso,
          notes: adminNote,
        });
      }

      const execRes = await executeApprovedRenewal(orderRecord, cleanProfileName, upsertLocalRequest);
      return {
        requestId,
        executionStatus: execRes.executionStatus,
        message: execRes.message,
      };
    },
    [mode, isAdmin, user, saveInvoice, executeApprovedRenewal]
  );

  const submitCustomerTicket = useCallback(
    async (input: { category: TicketCategory; description: string }) => {
      if (!customerProfile?.accessKey) return;
      const desc = input.description.trim().slice(0, 500);
      if (desc.length < 2) return;
      const nowIso = new Date().toISOString();
      const ticket: SupportTicket = {
        id: customerProfile.accessKey,
        accessKey: customerProfile.accessKey,
        customerName: customerProfile.fullName,
        phone: customerProfile.phone,
        umUsername: customerProfile.umUsername,
        category: input.category,
        description: desc,
        status: 'open',
        createdAt: customerSupportTicket?.createdAt || nowIso,
        updatedAt: nowIso,
      };
      const isUpdate = Boolean(customerSupportTicket);
      setCustomerSupportTicket(ticket);
      setSupportTickets((prev) => [ticket, ...prev.filter((t) => t.id !== ticket.id)]);
      if (mode === 'customer' && !isDemoCustomer) {
        const updatePatch = {
          category: ticket.category,
          description: ticket.description,
          status: 'open',
          updatedAt: serverTimestamp(),
        };
        if (isUpdate) {
          await updateDoc(doc(db, 'supportTickets', ticket.id), updatePatch);
        } else {
          const payload: Record<string, unknown> = {
            accessKey: ticket.accessKey,
            customerName: ticket.customerName.slice(0, 120),
            umUsername: ticket.umUsername.slice(0, 80),
            category: ticket.category,
            description: ticket.description,
            status: 'open',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (ticket.phone) payload.phone = ticket.phone.slice(0, 32);
          try {
            await setDoc(doc(db, 'supportTickets', ticket.id), payload);
          } catch {
            // Document may already exist from a prior ticket -> use allowed update fields
            await updateDoc(doc(db, 'supportTickets', ticket.id), updatePatch);
          }
        }
      }
    },
    [customerProfile, customerSupportTicket, mode, isDemoCustomer]
  );

  const updateSupportTicket = useCallback(
    async (ticketId: string, patch: { status: TicketStatus; adminReply?: string }) => {
      const nowIso = new Date().toISOString();
      const actor = user?.displayName || user?.email || 'الدعم الفني';
      setSupportTickets((prev) => {
        const next = prev.map((t) =>
          t.id === ticketId
            ? {
                ...t,
                status: patch.status,
                adminReply: patch.adminReply !== undefined ? patch.adminReply : t.adminReply,
                assignedTo: actor,
                updatedAt: nowIso,
              }
            : t
        );
        writeLs(LS_TICKETS, next);
        return next;
      });
      if (mode === 'firebase' && isStaff) {
        await updateDoc(doc(db, 'supportTickets', ticketId), {
          status: patch.status,
          adminReply: (patch.adminReply || '').slice(0, 500),
          assignedTo: actor.slice(0, 120),
          updatedAt: serverTimestamp(),
        });
      }
    },
    [user, mode, isStaff]
  );

  const saveAnnouncement = useCallback(
    async (input: Omit<NetworkAnnouncement, 'id' | 'createdAt'> & { id?: string }) => {
      const id = input.id || makeId('ann');
      const isUpdate = Boolean(input.id && announcements.some((a) => a.id === input.id));
      const nowIso = new Date().toISOString();
      const rec: NetworkAnnouncement = {
        ...input,
        id,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setAnnouncements((prev) => {
        const next = [rec, ...prev.filter((a) => a.id !== id)];
        writeLs(LS_ANNOUNCEMENTS, next);
        return next;
      });
      if (mode === 'firebase' && isAdmin) {
        const payload: Record<string, unknown> = {
          title: rec.title.slice(0, 120),
          message: rec.message.slice(0, 600),
          severity: rec.severity,
          active: rec.active,
          updatedAt: serverTimestamp(),
        };
        if (rec.affectedSite) payload.affectedSite = rec.affectedSite.slice(0, 80);
        if (rec.expiresAt) payload.expiresAt = rec.expiresAt.slice(0, 64);
        if (isUpdate) {
          await updateDoc(doc(db, 'announcements', id), payload);
        } else {
          payload.createdAt = serverTimestamp();
          await setDoc(doc(db, 'announcements', id), payload);
        }
      }
    },
    [mode, isAdmin, announcements]
  );

  const deleteAnnouncement = useCallback(
    async (announcementId: string) => {
      setAnnouncements((prev) => {
        const next = prev.filter((a) => a.id !== announcementId);
        writeLs(LS_ANNOUNCEMENTS, next);
        return next;
      });
      if (mode === 'firebase' && isAdmin) {
        await deleteDoc(doc(db, 'announcements', announcementId));
      }
    },
    [mode, isAdmin]
  );

  const saveRouterProfile = useCallback(
    async (
      input: Omit<RouterProfile, 'id'> & { id?: string },
      secrets?: Partial<LocalRouterSecrets>
    ) => {
      const id = input.id || makeId('rtr');
      const rec: RouterProfile = { ...input, id, updatedAt: new Date().toISOString() };
      if (secrets) {
        const prev = loadLocalRouterSecretsMap()[id];
        saveLocalRouterSecrets(id, {
          mikrotikPassword: secrets.mikrotikPassword ?? prev?.mikrotikPassword ?? '',
          usermanPassword: secrets.usermanPassword ?? prev?.usermanPassword ?? '',
          usermanUseSameCreds: secrets.usermanUseSameCreds ?? prev?.usermanUseSameCreds ?? true,
          usermanUsername: secrets.usermanUsername ?? prev?.usermanUsername ?? rec.username,
        });
      }
      setRouterProfiles((prev) => {
        const next = [rec, ...prev.filter((r) => r.id !== id)];
        writeLs(LS_ROUTERS, next);
        return next;
      });
      if (mode === 'firebase' && isAdmin) {
        await setDoc(
          doc(db, 'routerProfiles', id),
          sanitizeRouterProfileForCloud(rec, serverTimestamp()),
          { merge: true }
        );
      }
    },
    [mode, isAdmin]
  );

  const deleteRouterProfile = useCallback(
    async (routerId: string) => {
      deleteLocalRouterSecrets(routerId);
      setRouterProfiles((prev) => {
        const next = prev.filter((r) => r.id !== routerId);
        writeLs(LS_ROUTERS, next);
        return next;
      });
      if (mode === 'firebase' && isAdmin) {
        await deleteDoc(doc(db, 'routerProfiles', routerId));
      }
    },
    [mode, isAdmin]
  );

  const selectActiveRouter = useCallback(
    async (routerId: string) => {
      const found = routerProfiles.find((r) => r.id === routerId);
      if (!found) return;
      setActiveRouterId(routerId);
      saveActiveRouterId(routerId);
      const localSecrets = loadLocalRouterSecretsMap()[routerId];
      const nextVault = routerProfileToAdminVault(found, localSecrets, adminVault);
      await saveAdminVault(nextVault);
    },
    [routerProfiles, adminVault, saveAdminVault]
  );

  const updateDeviceGps = useCallback(
    async (deviceId: string, lat: number, lng: number) => {
      const dev = devices.find((d) => d.id === deviceId);
      if (!dev) return;
      const safeLat = Math.max(-90, Math.min(90, Number(lat.toFixed(6))));
      const safeLng = Math.max(-180, Math.min(180, Number(lng.toFixed(6))));
      if (mode === 'firebase' && isAdmin) {
        // Single atomic Firestore update; NetWatchContext's live devices listener updates local state automatically
        await updateDoc(doc(db, 'devices', deviceId), {
          lat: safeLat,
          lng: safeLng,
          updatedAt: serverTimestamp(),
        });
        return;
      }
      await saveDevice(
        {
          name: dev.name,
          ip: dev.ip,
          type: dev.type,
          role: dev.role,
          site: dev.site,
          parentId: dev.parentId ?? null,
          pollMode: dev.pollMode,
          enabled: dev.enabled,
          maintenanceMode: dev.maintenanceMode,
          notes: dev.notes,
        },
        deviceId
      );
    },
    [devices, mode, isAdmin, saveDevice]
  );

  const updateSubscriberGps = useCallback(
    async (accessKey: string, lat: number, lng: number) => {
      const prof = portalProfiles.find((p) => p.accessKey === accessKey);
      if (!prof) return;
      const safeLat = Math.max(-90, Math.min(90, Number(lat.toFixed(6))));
      const safeLng = Math.max(-180, Math.min(180, Number(lng.toFixed(6))));
      await savePortalProfile({ ...prof, lat: safeLat, lng: safeLng });
    },
    [portalProfiles, savePortalProfile]
  );

  const value = useMemo<WispOpsContextValue>(
    () => ({
      invoices,
      expenses,
      renewalRequests,
      supportTickets,
      announcements,
      routerProfiles,
      activeRouterId,
      customerRenewalRequest,
      customerSupportTicket,
      isCollector,
      isStaff,
      saveInvoice,
      recordInvoicePayment,
      settleCollectorCustody,
      deleteInvoice,
      generateCurrentMonthInvoices,
      saveExpense,
      deleteExpense,
      submitCustomerRenewal,
      reviewRenewalRequest,
      retryRenewalExecution,
      executeAdminCustomerPackageOrder,
      submitCustomerTicket,
      updateSupportTicket,
      saveAnnouncement,
      deleteAnnouncement,
      saveRouterProfile,
      deleteRouterProfile,
      selectActiveRouter,
      updateDeviceGps,
      updateSubscriberGps,
    }),
    [
      invoices,
      expenses,
      renewalRequests,
      supportTickets,
      announcements,
      routerProfiles,
      activeRouterId,
      customerRenewalRequest,
      customerSupportTicket,
      isCollector,
      isStaff,
      saveInvoice,
      recordInvoicePayment,
      settleCollectorCustody,
      deleteInvoice,
      generateCurrentMonthInvoices,
      saveExpense,
      deleteExpense,
      submitCustomerRenewal,
      reviewRenewalRequest,
      retryRenewalExecution,
      executeAdminCustomerPackageOrder,
      submitCustomerTicket,
      updateSupportTicket,
      saveAnnouncement,
      deleteAnnouncement,
      saveRouterProfile,
      deleteRouterProfile,
      selectActiveRouter,
      updateDeviceGps,
      updateSubscriberGps,
    ]
  );

  return <WispOpsContext.Provider value={value}>{children}</WispOpsContext.Provider>;
};

export function useWispOps(): WispOpsContextValue {
  const ctx = useContext(WispOpsContext);
  if (!ctx) throw new Error('useWispOps must be used inside WispOpsProvider');
  return ctx;
}
