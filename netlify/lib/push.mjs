import { getStore } from "@netlify/blobs";
import webpush from "web-push";
import { createHash } from "node:crypto";

export const store = () => getStore("mensa");
export const oggiRoma = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome" }).format(new Date());
export const oraRoma = () => new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
export const subKey = endpoint => "sub/" + createHash("sha256").update(endpoint).digest("hex");

export const isPrenotato = async d => (await store().get("prenotato/" + d)) === "1";

export async function inviaATutti(payload) {
  webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const s = store();
  const { blobs } = await s.list({ prefix: "sub/" });
  let ok = 0, rimossi = 0;
  for (const b of blobs) {
    const sub = await s.get(b.key, { type: "json" });
    if (!sub) continue;
    try { await webpush.sendNotification(sub, JSON.stringify(payload), { TTL: 1800, urgency: "high" }); ok++; }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { await s.delete(b.key); rimossi++; }
      else console.error("push", e.statusCode, e.body);
    }
  }
  return { inviati: ok, rimossi, totali: blobs.length };
}
