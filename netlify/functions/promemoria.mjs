// Funzione pianificata: lun–ven alle 9:00, 9:30, 9:50 (ora di Roma) se non hai ancora prenotato.
// Il cron è in UTC e copre sia l'ora solare sia l'ora legale; lo slot giusto lo sceglie il codice.
import { store, oggiRoma, oraRoma, isPrenotato, inviaATutti } from "../lib/push.mjs";

const SLOT = ["09:00", "09:30", "09:50"];
const min = hm => { const [h, m] = hm.split(":").map(Number); return h * 60 + m; };

export default async () => {
  const d = oggiRoma(), ora = min(oraRoma());
  const slot = SLOT.find(s => ora >= min(s) && ora < min(s) + 10);
  if (!slot) return new Response("fuori slot");
  if (await isPrenotato(d)) return new Response("già prenotato");

  const s = store(), k = `inviato/${d}/${slot}`;
  if (await s.get(k)) return new Response("già inviato");
  await s.set(k, "1");

  const mancano = 600 - ora;
  const r = await inviaATutti({
    title: slot === "09:50" ? "⚠️ Ultimi 10 minuti per la mensa!" : "🍽️ Prenota la mensa",
    body: `Mancano ${mancano} minuti alle 10:00.`,
    tag: "mensa", url: "/", requireInteraction: true,
  });
  console.log(d, slot, r);
  return new Response(JSON.stringify(r));
};

export const config = { schedule: "*/10 7-8 * * 1-5" };
