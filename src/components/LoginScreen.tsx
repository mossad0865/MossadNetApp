import React, { useEffect, useState } from 'react';
import {
  Eye,
  EyeOff,
  Lock,
  Mail,
  Phone,
  PlayCircle,
  Radio,
  Shield,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useNetWatch } from '../context/NetWatchContext';
import { loadSavedAuth, loadSavedAuthSync } from '../lib/authPersistence';

type LoginTab = 'customer' | 'admin';

export const LoginScreen: React.FC = () => {
  const {
    loginWithEmail,
    loginWithGoogle,
    enterDemoMode,
    loginAsCustomer,
    enterDemoCustomerMode,
    authError,
    firebaseReachable,
  } = useNetWatch();

  const initialSaved = loadSavedAuthSync();
  const [tab, setTab] = useState<LoginTab>(initialSaved.lastTab);

  // Customer login state
  const [phoneOrUser, setPhoneOrUser] = useState(initialSaved.customer.identifier);
  const [customerPass, setCustomerPass] = useState(initialSaved.customer.password);
  const [rememberCustomer, setRememberCustomer] = useState<boolean>(initialSaved.customer.remember);
  const [showCustomerPass, setShowCustomerPass] = useState(false);

  // Admin login state
  const [email, setEmail] = useState(initialSaved.admin.email);
  const [password, setPassword] = useState(initialSaved.admin.password);
  const [rememberAdmin, setRememberAdmin] = useState<boolean>(initialSaved.admin.remember);
  const [showAdminPass, setShowAdminPass] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Hydrate remembered credentials from Windows DPAPI or Android SharedPreferences when available
  useEffect(() => {
    let active = true;
    void loadSavedAuth().then((saved) => {
      if (!active) return;
      if (saved.lastTab) setTab(saved.lastTab);
      if (saved.admin.email) setEmail((prev) => prev || saved.admin.email);
      if (saved.admin.password) setPassword((prev) => prev || saved.admin.password);
      setRememberAdmin(saved.admin.remember);
      if (saved.customer.identifier) setPhoneOrUser((prev) => prev || saved.customer.identifier);
      if (saved.customer.password) setCustomerPass((prev) => prev || saved.customer.password);
      setRememberCustomer(saved.customer.remember);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleCustomerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!phoneOrUser.trim()) {
      setLocalError('يرجى إدخال رقم الهاتف أو اسم المستخدم.');
      return;
    }
    if (!customerPass.trim()) {
      setLocalError('يرجى إدخال كلمة مرور الدخول (مثال: 0000).');
      return;
    }
    setSubmitting(true);
    try {
      await loginAsCustomer(phoneOrUser, customerPass, rememberCustomer);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'تعذر الدخول إلى حساب العميل.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!email.trim() || !password) {
      setLocalError('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
      return;
    }
    setSubmitting(true);
    try {
      await loginWithEmail(email, password, rememberAdmin);
    } catch {
      // handled in context
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogle = async () => {
    setLocalError(null);
    setSubmitting(true);
    try {
      await loginWithGoogle();
    } catch {
      // handled in context
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4" dir="rtl">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-6 shadow-sm">
        <div className="space-y-2 text-center">
          <div className="mx-auto w-12 h-12 rounded-xl bg-slate-900 dark:bg-sky-600 text-white flex items-center justify-center">
            <Radio className="w-6 h-6" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-50">
            Mossad Net
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {tab === 'customer'
              ? 'بوابة المشتركين — تابع استهلاكك وباقتك برقم تليفونك'
              : 'لوحة الإدارة — مراقبة الشبكة والميكروتيك واليوزر مانجر'}
          </p>
        </div>

        {/* Role Switcher Tabs */}
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => {
              setTab('customer');
              setLocalError(null);
            }}
            className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              tab === 'customer'
                ? 'bg-white dark:bg-slate-800 text-sky-600 dark:text-sky-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <UserCheck className="w-4 h-4 shrink-0" />
            دخول المشتركين
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('admin');
              setLocalError(null);
            }}
            className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              tab === 'admin'
                ? 'bg-white dark:bg-slate-800 text-sky-600 dark:text-sky-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Shield className="w-4 h-4 shrink-0" />
            دخول الإدارة
          </button>
        </div>

        {!firebaseReachable && (
          <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
            يتعذر الاتصال حالياً بخادم Firebase. يمكنك المتابعة عبر الوضع التجريبي أو الشبكة المحلية.
          </div>
        )}

        {(localError || authError) && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-200 leading-relaxed"
          >
            {localError || authError}
          </div>
        )}

        {tab === 'customer' ? (
          /* Customer Login Form */
          <div className="space-y-4">
            <form onSubmit={handleCustomerSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="customer-phone"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200"
                >
                  رقم التليفون أو اسم المستخدم
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="customer-phone"
                    type="text"
                    dir="ltr"
                    inputMode="tel"
                    autoComplete="username"
                    value={phoneOrUser}
                    onChange={(e) => setPhoneOrUser(e.target.value)}
                    placeholder="01012345678"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pr-10 pl-3 py-2.5 text-sm font-mono-num text-left text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="customer-pass"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200"
                >
                  كلمة مرور الدخول
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="customer-pass"
                    type={showCustomerPass ? 'text' : 'password'}
                    dir="ltr"
                    autoComplete="current-password"
                    value={customerPass}
                    onChange={(e) => setCustomerPass(e.target.value)}
                    placeholder="0000"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pr-10 pl-10 py-2.5 text-sm font-mono-num text-left text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCustomerPass((s) => !s)}
                    aria-label={showCustomerPass ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showCustomerPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  أدخل كلمة المرور الموحّدة من الشبكة (مثل <span dir="ltr" className="font-mono-num font-bold">0000</span>) أو اسم المستخدم الخاص بك.
                </p>
              </div>

              <label
                htmlFor="remember-customer-login"
                className="flex items-center gap-2.5 text-xs sm:text-sm text-slate-700 dark:text-slate-300 cursor-pointer select-none"
              >
                <input
                  id="remember-customer-login"
                  type="checkbox"
                  checked={rememberCustomer}
                  onChange={(e) => setRememberCustomer(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 dark:border-slate-700 text-sky-600 focus:ring-sky-500 cursor-pointer"
                />
                <span>حفظ بيانات الدخول والدخول تلقائياً على هذا الجهاز</span>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-sm font-bold transition-colors cursor-pointer"
              >
                {submitting ? 'جاري فتح حسابك...' : 'دخول لحسابي ومتابعة الاستهلاك'}
              </button>
            </form>

            <div className="relative flex items-center py-0.5">
              <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
              <span className="mx-3 text-xs text-slate-400">أو</span>
              <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
            </div>

            <button
              type="button"
              onClick={enterDemoCustomerMode}
              className="w-full py-2.5 px-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <PlayCircle className="w-4 h-4 text-sky-500" />
              معاينة بوابة العميل (تجريبي)
            </button>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                يفتح لك التطبيق استهلاكك وباقتك تلقائياً ويربطك مباشرة بصفحة الراوتر{' '}
                <span dir="ltr" className="font-mono-num">10.10.10.1/user</span> مع الحفاظ التام على خصوصية حسابك.
              </span>
            </div>
          </div>
        ) : (
          /* Admin Login Form */
          <div className="space-y-4">
            <form onSubmit={handleAdminSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="login-email"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200"
                >
                  البريد الإلكتروني للمدير
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="login-email"
                    type="email"
                    dir="ltr"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@wisp.net"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pr-10 pl-3 py-2.5 text-sm text-left text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="login-password"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200"
                >
                  كلمة المرور
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="login-password"
                    type={showAdminPass ? 'text' : 'password'}
                    dir="ltr"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pr-10 pl-10 py-2.5 text-sm text-left text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAdminPass((s) => !s)}
                    aria-label={showAdminPass ? 'إخفاء كلمة مرور المدير' : 'إظهار كلمة مرور المدير'}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showAdminPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <label
                htmlFor="remember-admin-login"
                className="flex items-center gap-2.5 text-xs sm:text-sm text-slate-700 dark:text-slate-300 cursor-pointer select-none"
              >
                <input
                  id="remember-admin-login"
                  type="checkbox"
                  checked={rememberAdmin}
                  onChange={(e) => setRememberAdmin(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 dark:border-slate-700 text-sky-600 focus:ring-sky-500 cursor-pointer"
                />
                <span>حفظ بيانات الدخول والدخول تلقائياً على هذا الجهاز</span>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                {submitting ? 'جاري تسجيل الدخول...' : 'تسجيل الدخول للوحة الإدارة'}
              </button>
            </form>

            <div className="relative flex items-center py-0.5">
              <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
              <span className="mx-3 text-xs text-slate-400">أو</span>
              <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={handleGoogle}
                disabled={submitting}
                className="w-full py-2.5 px-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-sm font-medium transition-colors cursor-pointer"
              >
                تسجيل الدخول بحساب Google
              </button>

              <button
                type="button"
                onClick={enterDemoMode}
                className="w-full py-2.5 px-4 rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white text-sm font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <PlayCircle className="w-4 h-4" />
                معاينة لوحة الإدارة بالوضع التجريبي (Demo)
              </button>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                إعدادات الإدارة والراوتر معزولة تماماً داخل صلاحيات المدير فقط في Firebase ولا يمكن لأي عميل الوصول إليها.
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
