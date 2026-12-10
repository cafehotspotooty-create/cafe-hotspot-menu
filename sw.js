self.addEventListener('push', event => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (_) {
    data = { body: event.data?.text() || 'A new order has arrived.' };
  }

  const title = data.title || 'Café Hotspot · New order';

  const options = {
    body: data.body || 'A customer has placed a new order.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag || 'cafe-hotspot-new-order',
    renotify: true,
    data: { url: data.url || '/staff.html' },
    vibrate: [250, 120, 250, 120, 400]
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();

  const target = new URL(
    event.notification.data?.url || '/staff.html',
    self.location.origin
  ).href;

  event.waitUntil(
    clients.matchAll({
      type: 'window',
      includeUncontrolled: true
    }).then(list => {
      for (const client of list) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          return client.focus();
        }
      }

      return clients.openWindow ? clients.openWindow(target) : undefined;
    })
  );
});
