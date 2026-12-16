// Proxy stateless verso RistoCloud: non salva nulla, riceve le credenziali a ogni chiamata.
const BASE = "https://citypost.ristocloud.it";

// ===================================================================
// ADAPTER RistoCloud — DA COMPLETARE con i dati del file HAR.
// Tutto ciò che dipende dalle API reali è qui dentro.
// ===================================================================
const RC = {
  async login(user, pass) {
    // TODO: path, formato del corpo (JSON o form) e nomi dei campi dal HAR
    const r = await fetch(BASE + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ username: user, password: pass }),
      redirect: "manual",
    });
    if (r.status >= 400) throw new Error("Login fallito (" + r.status + ")");
    const cookies = (r.headers.getSetCookie?.() || [r.headers.get("set-cookie")].filter(Boolean))
      .map(c => c.split(";")[0]).join("; ");
    let token = null;
    try {
      const j = await r.json();
      token = j.token || j.access_token || j.accessToken || j.jwt || j.data?.token || null;
    } catch {}
    if (!token && !cookies) throw new Error("Login: nessun token né cookie in risposta");
    return { token, cookies };
  },

  headers(s, extra = {}) {
    const h = { Accept: "application/json", ...extra };
    if (s.token) h.Authorization = "Bearer " + s.token;
    if (s.cookies) h.Cookie = s.cookies;
    return h;
  },

  // Deve restituire: { prenotato: bool, portate: [{ nome, piatti: [{ id, nome, note? }] }] }
  async menu(s, data) {
    // TODO: endpoint del menu del giorno e mappatura della risposta
    const r = await fetch(`${BASE}/api/menu?data=${data}`, { headers: this.headers(s) });
    if (!r.ok) throw new Error("Menu: " + r.status);
    const raw = await r.json();
    return { prenotato: false, portate: [], raw };
  },

  // piatti = array di id scelti
  async prenota(s, data, piatti) {
    // TODO: endpoint e corpo della prenotazione
    const r = await fetch(`${BASE}/api/prenotazioni`, {
      method: "POST",
      headers: this.headers(s, { "Content-Type": "application/json" }),
      body: JSON.stringify({ data, piatti }),
    });
    if (!r.ok) throw new Error("Prenotazione: " + r.status + " " + (await r.text()).slice(0, 200));
    return { ok: true };
  },
};
// ===================================================================

const json = (code, body) => ({
  statusCode: code,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  body: JSON.stringify(body),
});

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Solo POST" });

  // Accetta solo chiamate dalla pagina stessa
  const origin = event.headers.origin || "";
  const host = event.headers.host || "";
  if (origin && new URL(origin).host !== host) return json(403, { error: "Origine non ammessa" });

  let p;
  try { p = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "JSON non valido" }); }
  const { action, user, pass, data, piatti, path, method, body } = p;
  if (!user || !pass) return json(400, { error: "Credenziali mancanti" });

  try {
    const s = await RC.login(user, pass);
    switch (action) {
      case "login": return json(200, { ok: true, auth: s.token ? "bearer" : "cookie" });
      case "menu": return json(200, await RC.menu(s, data));
      case "prenota": return json(200, await RC.prenota(s, data, piatti || []));
      case "raw": {
        // Esplorazione API: solo path relativi su citypost.ristocloud.it
        if (!path || !path.startsWith("/")) return json(400, { error: "path relativo richiesto" });
        const r = await fetch(BASE + path, {
          method: method || "GET",
          headers: RC.headers(s, body ? { "Content-Type": "application/json" } : {}),
          body: body ? JSON.stringify(body) : undefined,
        });
        const text = await r.text();
        let out; try { out = JSON.parse(text); } catch { out = text.slice(0, 5000); }
        return json(200, { status: r.status, body: out });
      }
      default: return json(400, { error: "Azione sconosciuta" });
    }
  } catch (e) {
    return json(502, { error: e.message });
  }
};
