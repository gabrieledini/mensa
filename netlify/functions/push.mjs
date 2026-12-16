// Gestione iscrizioni push e stato "prenotato" del giorno (Netlify Blobs).
import { store, subKey, oggiRoma, isPrenotato, inviaATutti } from "../lib/push.mjs";

const json = (b, status = 200) => new Response(JSON.stringify(b), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});

export default async (req) => {
  if (req.method === "GET") return json({ publicKey: process.env.VAPID_PUBLIC_KEY || null });
  if (req.method !== "POST") return json({ error: "Metodo non ammesso" }, 405);

  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(req.url).host) return json({ error: "Origine non ammessa" }, 403);

  let p; try { p = await req.json(); } catch { return json({ error: "JSON non valido" }, 400); }
  const s = store();
  const data = /^\d{4}-\d{2}-\d{2}$/.test(p.data || "") ? p.data : oggiRoma();

  switch (p.action) {
    case "subscribe":
      if (!p.sub?.endpoint) return json({ error: "Iscrizione mancante" }, 400);
      await s.setJSON(subKey(p.sub.endpoint), p.sub);
      return json({ ok: true });
    case "unsubscribe":
      if (p.endpoint) await s.delete(subKey(p.endpoint));
      return json({ ok: true });
    case "stato":
      return json({ data, prenotato: await isPrenotato(data) });
    case "prenotato":
      if (p.valore === false) await s.delete("prenotato/" + data);
      else await s.set("prenotato/" + data, "1");
      return json({ ok: true, data, prenotato: p.valore !== false });
    case "test":
      return json(await inviaATutti({ title: "Mensa – prova", body: "Le notifiche push funzionano ✓", tag: "mensa-test" }));
    default:
      return json({ error: "Azione sconosciuta" }, 400);
  }
};
