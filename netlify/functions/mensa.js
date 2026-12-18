// Proxy stateless verso RistoCloud: non salva nulla, riceve le credenziali a ogni chiamata.
const BASE = "https://citypost.ristocloud.it";

// ===================================================================
// ADAPTER RistoCloud — DA COMPLETARE con i dati del file HAR.
// Tutto ciò che dipende dalle API reali è qui dentro.
// ===================================================================
const RC = {
  // Login dell'app CodeIgniter: sessione nel cookie citypost_ci_session.
  // 1) GET /auth/basic per ottenere il cookie di sessione
  // 2) POST form-urlencoded a /api/auth/v1/basic/verify
  //    ok  -> 200 { data: { NeedsOTP, RedirectTo } } (+ eventuale nuovo cookie)
  //    no  -> 400 { status: "error", messaggio } (dopo ~10 errori l'account si blocca)
  async login(user, pass) {
    const jar = new Map();
    const take = (r) => {
      const list = r.headers.getSetCookie?.() || [r.headers.get("set-cookie")].filter(Boolean);
      for (const c of list) {
        const [kv] = c.split(";");
        const i = kv.indexOf("=");
        if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
      }
    };
    const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

    take(await fetch(BASE + "/auth/basic", { redirect: "manual" }));

    const r = await fetch(BASE + "/api/auth/v1/basic/verify", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Cookie: cookieHeader(),
      },
      body: new URLSearchParams({ AuthenticateUser: "1", username: user, password: pass }),
      redirect: "manual",
    });
    take(r);
    let j = {};
    try { j = await r.json(); } catch {}
    if (!r.ok) {
      const msg = String(j.messaggio || "Login fallito (" + r.status + ")").replace(/<br\s*\/?>/gi, " ");
      throw new Error(msg);
    }
    if (j.data?.NeedsOTP) throw new Error("Il login richiede un codice OTP: non gestito");
    if (!jar.size) throw new Error("Login: nessun cookie di sessione");
    return { token: null, cookies: cookieHeader(), redirectTo: j.data?.RedirectTo || null };
  },

  headers(s, extra = {}) {
    const h = { Accept: "application/json", ...extra };
    if (s.token) h.Authorization = "Bearer " + s.token;
    if (s.cookies) h.Cookie = s.cookies;
    return h;
  },

  // POST form-urlencoded come le chiamate AJAX della pagina; risposta JSON
  async ajax(s, path, params, referer) {
    const r = await fetch(BASE + path, {
      method: "POST",
      headers: this.headers(s, {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Accept: "application/json, text/javascript, */*; q=0.01",
        "X-Requested-With": "XMLHttpRequest",
        ci_csrf_token: "",
        Origin: BASE,
        Referer: referer,
      }),
      body: params,
      redirect: "manual",
    });
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch {}
    return { status: r.status, j, text };
  },

  // Pagina HTML del menu di un giorno (data = AAAA-MM-GG).
  // GET /prenota/0/1 apre il primo giorno prenotabile e contiene la barra dei
  // giorni (data-day="gg/mm/aaaa" + data-time="<timestamp>"); per un altro
  // giorno si fa la stessa POST del browser, che mostra il menu senza prenotare.
  async pagina(s, data) {
    const get = async (path, body) => {
      const r = await fetch(BASE + path, {
        method: body ? "POST" : "GET",
        headers: this.headers(s, {
          Accept: "text/html",
          Referer: BASE + "/prenota/0/1",
          ...(body ? { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE } : {}),
        }),
        body,
        redirect: "manual",
      });
      if (r.status !== 200) throw new Error(`Pagina ${path}: ${r.status} (sessione scaduta?)`);
      return r.text();
    };
    if (!/^\d{4}-\d\d-\d\d$/.test(data || "")) throw new Error("Data non valida (AAAA-MM-GG)");
    let html = await get("/prenota/0/1");
    const giorno = data.split("-").reverse().join("/");
    const giorni = P.giorni(html);
    const g = giorni.find(x => x.giorno === giorno);
    if (!g) throw new Error(`Il ${giorno} non è tra i giorni prenotabili (${giorni.map(x => x.giorno).join(", ") || "nessuno"})`);
    let path = "/prenota/0/1";
    if (P.var(html, "timestamp_selezionato") !== g.ts) {
      const h = P.hidden(html);
      path = `/prenota/${g.ts}/${h.refettori_id || 1}/${h.tipo_pasto_id || 3}/${h.orari_id || 3}/`;
      const oggi = new Date().toLocaleDateString("it-IT", { timeZone: "Europe/Rome", day: "2-digit", month: "2-digit", year: "numeric" });
      html = await get(path, new URLSearchParams({ dipendente_id: "0", combinazioni_id: "0", inizio_periodo: oggi }));
      if (P.var(html, "timestamp_selezionato") !== g.ts) throw new Error("La pagina del " + giorno + " non è quella attesa");
    }
    return { html, path, giorno };
  },

  // { prenotato, prenotazioneId, scelti: [id], scadenza, portate: [{ nome, piatti: [{ id, nome, note }] }] }
  async menu(s, data) {
    const { html, giorno } = await this.pagina(s, data);
    const prenotazioneId = P.idPrenotazione(html);
    let scelti = [];
    if (prenotazioneId) try { scelti = Object.keys(JSON.parse(P.var(html, "lista_piatti") || "{}")); } catch {}
    return {
      giorno,
      prenotato: !!prenotazioneId,
      prenotazioneId,
      scelti,
      modificabile: P.var(html, "modificabile") !== "'0'",
      scadenza: P.scadenza(html),
      portate: P.portate(html),
    };
  },

  // piatti = array di id scelti. Se esiste già una prenotazione la modifica.
  async prenota(s, data, piatti) {
    if (!piatti.length) throw new Error("Nessun piatto scelto");
    const { html, path } = await this.pagina(s, data);
    const h = P.hidden(html);
    const ts = P.var(html, "timestamp_selezionato");
    const prenotazioneId = P.idPrenotazione(html);
    const ref = BASE + path;
    const comuni = [
      ["refettori_id", h.refettori_id || "1"], ["tipo_menu_id", h.tipo_menu_id || "1"],
      ["tipo_pasto_id", h.tipo_pasto_id || "3"], ["combinazioni_id", "0"], ["modificabile", h.modificabile || "1"],
      ["target_addebito", h.target_addebito ?? "nessun_addebito"], ["fascia_eta_cfp", h.fascia_eta_cfp || "5"],
    ];
    const conPiatti = (base) => { const p = new URLSearchParams(base); for (const x of piatti) p.append(`piatti[${x}]`, "1"); return p; };

    // Gli stessi controlli che fa la pagina mentre si scelgono i piatti
    // (il carrello potrebbe essere tenuto in sessione)
    const costo = await this.ajax(s, "/prenota/controlla_costo_piatti", conPiatti(comuni), ref);
    if (costo.j && costo.j.status && costo.j.status !== "success") throw new Error(P.errore(costo.j, "Controllo piatti fallito"));
    await this.ajax(s, "/prenota/controlla_numero_portate_combinazione", conPiatti(comuni), ref);

    const corpo = conPiatti([
      ["dipendente_id", h.dipendente_id || "0"], ["timestamp_selezionato", ts], ["orari_id", h.orari_id || "3"],
      ["combinazioni_id", "0"], ["with_badge", ""], ["total_cfp", "0"],
      ...(prenotazioneId ? [["prenotazioni_id", prenotazioneId]] : []),
      ...comuni,
    ]);
    corpo.append("richiesta", "");
    const r = await this.ajax(s, "/prenota/conferma_prenotazione", corpo, ref);
    if (r.j?.status !== "success") throw new Error(P.errore(r.j, "Prenotazione non riuscita (" + r.status + "): " + r.text.slice(0, 200)));
    return { ok: true, modificata: !!prenotazioneId };
  },

  // Storico: GET /gestione_prenotazioni/1, tabella con una riga per prenotazione
  async storico(s) {
    const r = await fetch(BASE + "/gestione_prenotazioni/1", {
      headers: this.headers(s, { Accept: "text/html", Referer: BASE + "/area-riservata" }), redirect: "manual",
    });
    if (r.status !== 200) throw new Error("Storico: " + r.status + " (sessione scaduta?)");
    return { prenotazioni: P.storico(await r.text()) };
  },

  async annulla(s, data) {
    const { html, path } = await this.pagina(s, data);
    const id = P.idPrenotazione(html);
    if (!id) throw new Error("Nessuna prenotazione da annullare per questo giorno");
    const r = await this.ajax(s, "/gestione_prenotazioni/annulla", new URLSearchParams({ prenotazioni_id: id }), BASE + path);
    if (r.j?.status !== "success") throw new Error(P.errore(r.j, "Annullamento non riuscito (" + r.status + ")"));
    return { ok: true };
  },
};

// Lettura dell'HTML di RistoCloud (pagina /prenota/...)
const P = {
  txt: (s) => String(s).replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&egrave;/g, "è").replace(/&agrave;/g, "à")
    .replace(/\s+/g, " ").trim(),
  // var nome=valore; negli script della pagina
  var(html, nome) {
    const m = html.match(new RegExp(`var ${nome}=([^;]*);`));
    return m ? m[1].trim() : null;
  },
  // input hidden name/value (vince il primo)
  hidden(html) {
    const out = {};
    for (const m of html.matchAll(/<input[^>]*type=["']hidden["'][^>]*>/gi)) {
      const n = m[0].match(/name=["']([^"']+)["']/), v = m[0].match(/value=["']([^"']*)["']/);
      if (n && !(n[1] in out)) out[n[1]] = v ? v[1] : "";
    }
    return out;
  },
  giorni(html) {
    const out = [];
    for (const m of html.matchAll(/<div class="squared_day(?![^"]*navigation_days)[^"]*"[^>]*data-day="(\d\d\/\d\d\/\d{4})"[^>]*>\s*<a [^>]*data-time="(\d+)"/g))
      out.push({ giorno: m[1], ts: m[2] });
    return out;
  },
  scadenza(html) {
    const i = html.indexOf("Orari per la prenotazione");
    if (i < 0) return null;
    const m = P.txt(html.slice(i, i + 3000)).match(/Prenotazione (\S+ \d+ \S+ \d{4} \d\d:\d\d)/);
    return m ? m[1] : null;
  },
  portate(html) {
    const nomi = {};
    for (const m of html.matchAll(/data-filter="\.(dt_\d+)" class="cbp-filter-item[^"]*">([^<]+)</g)) nomi[m[1]] = P.txt(m[2]);
    const ordine = Object.keys(nomi);
    const gruppi = new Map();
    const pezzi = html.split(/(?=<div data-id="\d+"[^>]*class="[^"]*cbp-item)/).slice(1);
    for (const p of pezzi) {
      const id = p.match(/^<div data-id="(\d+)"/)[1];
      const dt = (p.match(/class="[^"]*\b(dt_\d+)\b/) || [])[1] || "altro";
      const nome = P.txt((p.match(/cbp-l-grid-masonry-projects-title">([\s\S]*?)<\/div>/) || [])[1] || id);
      const note = p.includes("alternativa_fissa_label") ? "alternativa fissa" : "";
      if (!gruppi.has(dt)) gruppi.set(dt, []);
      gruppi.get(dt).push({ id, nome, note });
    }
    return [...gruppi].sort((a, b) => (ordine.indexOf(a[0]) + 1 || 99) - (ordine.indexOf(b[0]) + 1 || 99))
      .map(([dt, piatti]) => ({ nome: nomi[dt] || "Altro", piatti }));
  },
  // Solo un numero positivo indica una prenotazione esistente: la pagina di un
  // giorno senza prenotazione può contenere null, 0, "", '' o false
  idPrenotazione(html) {
    const v = (P.var(html, "prenotazioni_id") || "").replace(/^['"]|['"]$/g, "");
    return /^[1-9]\d*$/.test(v) ? v : null;
  },
  storico(html) {
    const tb = (html.match(/<tbody>([\s\S]*?)<\/tbody>/) || [])[1] || "";
    const out = [];
    for (const [riga] of tb.matchAll(/<tr>[\s\S]*?<\/tr>/g)) {
      const td = [...riga.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1]);
      const d = (td[0] || "").match(/(\d\d)\/(\d\d)\/(\d{4})/);
      if (!d) continue;
      const parti = (x) => (x || "").split(/<br\s*\/?>/i).map(P.txt).filter(Boolean);
      const [codice, ...resto] = parti(td[2]);
      const azioni = td.slice(3).join(" ");
      out.push({
        data: `${d[3]}-${d[2]}-${d[1]}`,
        pasto: parti(td[0])[1] || "",
        turno: parti(td[1]).slice(1).join(" "),
        codice: codice || "",
        id: (riga.match(/dettaglio\/(\d+)/) || [])[1] || null,
        piatti: resto.filter(x => /^Nr\./.test(x)).map(x => x.replace(/^Nr\.\s*(\d+)\s*/, (m, n) => n === "1" ? "" : n + " × ")),
        modificabile: /annulla|modifica/i.test(P.txt(azioni)),
      });
    }
    return out;
  },
  errore(j, def) {
    const m = j && (j.messaggio || j.message || j.msg || j.error || j.errore);
    return m ? P.txt(String(m).replace(/<br\s*\/?>/gi, " ")) : def;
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
      case "login": return json(200, { ok: true, auth: s.token ? "bearer" : "cookie", redirectTo: s.redirectTo });
      case "menu": return json(200, await RC.menu(s, data));
      case "prenota": return json(200, await RC.prenota(s, data, (piatti || []).map(String).filter(x => /^\d+$/.test(x))));
      case "annulla": return json(200, await RC.annulla(s, data));
      case "storico": return json(200, await RC.storico(s));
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

// Solo per i test locali del parser
exports._P = P;
