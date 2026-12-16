// Service worker: installabilità + notifiche push.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});

self.addEventListener("push", e => {
  let d = {}; try { d = e.data.json(); } catch { d = { title: "Mensa", body: e.data?.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "Mensa", {
    body: d.body || "", tag: d.tag || "mensa", renotify: true,
    requireInteraction: !!d.requireInteraction, icon: "icon.svg", badge: "icon.svg",
    data: { url: d.url || "/" },
    actions: d.tag === "mensa" ? [{ action: "apri", title: "Prenota" }, { action: "fatto", title: "Ho già prenotato" }] : [],
  }));
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  if (e.action === "fatto") {
    e.waitUntil(fetch("/.netlify/functions/push", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "prenotato" }),
    }));
    return;
  }
  e.waitUntil((async () => {
    const all = await clients.matchAll({ type: "window", includeUncontrolled: true });
    const c = all.find(w => new URL(w.url).origin === location.origin);
    if (c) return c.focus();
    return clients.openWindow(e.notification.data?.url || "/");
  })());
});
