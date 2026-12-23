/* Mossad Net Firebase Cloud Messaging Service Worker for critical WISP alerts */
self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { notification: { title: 'تنبيه Mossad Net', body: event.data.text() } };
  }
  const title = payload.notification?.title || 'تنبيه حرج — Mossad Net';
  const options = {
    body: payload.notification?.body || 'حدث انقطاع أو تجاوز حد حرج في الشبكة.',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    dir: 'rtl',
    lang: 'ar',
    tag: payload.data?.alertId || 'mossadnet-critical',
    data: payload.data || {},
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsArr) => {
      if (clientsArr.length > 0) {
        return clientsArr[0].focus();
      }
      return self.clients.openWindow('/');
    })
  );
});
