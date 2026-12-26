/* Mossad Net Firebase Cloud Messaging & PWA Notification Service Worker */
self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { notification: { title: 'تنبيه Mossad Net', body: event.data.text() } };
  }
  const severity = payload.data?.severity || 'critical';
  const title = payload.notification?.title || payload.data?.title || 'تنبيه حرج — Mossad Net';
  const options = {
    body: payload.notification?.body || payload.data?.body || 'حدث تنبيه أو طلب جديد في الشبكة.',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    dir: 'rtl',
    lang: 'ar',
    tag: payload.data?.alertId || payload.data?.tag || 'mossadnet-push',
    renotify: true,
    requireInteraction: severity === 'critical',
    vibrate: severity === 'critical' ? [180, 90, 180, 90, 220] : [120, 60, 120],
    data: payload.data || {},
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsArr) => {
      for (const client of clientsArr) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
