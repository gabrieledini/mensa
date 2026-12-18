# Mensa – stato del lavoro

Aggiornato: 18/12/2026

App per ricordare e velocizzare la prenotazione giornaliera della mensa su RistoCloud (https://citypost.ristocloud.it/auth), da fare entro le 10:00.

- Sito: https://stalwart-empanada-4323f8.netlify.app/
- Deploy: GitHub → Netlify, senza build step (dipendenze npm installate da Netlify)

## Architettura

| File | Ruolo |
|---|---|
| `index.html` | PWA: setup credenziali, sblocco con PIN, conto alla rovescia, menu, prenotazione, notifiche push, "Esplora API" (debug) |
| `sw.js` | Service worker: installabilità e notifiche push con le azioni "Prenota" / "Ho già prenotato" |
| `manifest.json`, `icon.svg` | Installazione come app |
| `netlify.toml` | Configurazione funzioni e header di sicurezza (CSP) |
| `package.json` | Dipendenze `web-push`, `@netlify/blobs` |
| `netlify/functions/mensa.js` | Proxy stateless verso RistoCloud: login a ogni chiamata, azioni `login`, `menu`, `prenota`, `raw` |
| `netlify/functions/push.mjs` | Iscrizioni push e stato "prenotato" del giorno (Netlify Blobs, store `mensa`) |
| `netlify/functions/promemoria.mjs` | Funzione pianificata: notifica lun–ven alle 9:00, 9:30 e 9:50 (ora di Roma) se il giorno non risulta prenotato |
| `netlify/lib/push.mjs` | Funzioni comuni: Blobs, data e ora di Roma, invio push |

## Scelte fatte

- **Credenziali RistoCloud solo nel browser**: in localStorage, cifrate con AES-GCM e una chiave ricavata dal PIN con PBKDF2 (250.000 iterazioni). Vengono inviate al proxy a ogni chiamata; Netlify non le salva.
- **Promemoria con push VAPID** lato server, così arrivano anche a pagina chiusa. Il cron `*/10 7-8 * * 1-5` è in UTC e copre sia l'ora solare sia l'ora legale; lo slot giusto lo sceglie il codice. Ogni slot viene inviato una sola volta (chiave `inviato/<data>/<slot>` nei Blobs).
- **Stato "prenotato"** salvato nei Blobs (`prenotato/<data>`). Viene impostato da: prenotazione riuscita dalla pagina, pulsante "Ho già prenotato" (pagina o notifica), menu che restituisce `prenotato: true`.

## Variabili d'ambiente Netlify

- `VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY`
- `VAPID_SUBJECT` (es. `mailto:...`)

Le chiavi sono state generate in chat. Non tenerle in questo file né nel repository.

## Login RistoCloud (ricavato dalla pagina pubblica, 16/12/2026)

- App PHP CodeIgniter, sessione nel cookie `citypost_ci_session` (niente token). CSRF vuoto, quindi non serve.
- `GET /auth/basic` dà il cookie, poi `POST /api/auth/v1/basic/verify`, form-urlencoded: `AuthenticateUser=1`, `username`, `password`.
- Se va bene: 200 `{ data: { NeedsOTP, RedirectTo } }`. Se va male: 400 `{ status: "error", messaggio }`.
- **Attenzione**: dopo circa 10 tentativi sbagliati l'account viene bloccato.
- Implementato in `RC.login`.

## Flusso di prenotazione (dal HAR del 16/12/2026, senza corpi delle risposte)

Tutte le POST sono form-urlencoded. Le chiamate AJAX hanno `X-Requested-With: XMLHttpRequest` e l'header `ci_csrf_token` vuoto.

1. `GET /prenota/0/1`: elenco dei giorni prenotabili (HTML).
2. `POST /prenota/<timestamp>/<refettori_id>/<tipo_pasto_id>/<orari_id>/`, es. `/prenota/1797623932/1/3/3/`
   - corpo: `dipendente_id=0&combinazioni_id=0&inizio_periodo=gg/mm/aaaa`
   - restituisce la pagina HTML del menu del giorno; non prenota
   - `1797623932` corrisponde al 18/12/2026
3. Durante la scelta dei piatti il browser chiama `POST /prenota/controlla_costo_piatti` (JSON) e `POST /prenota/controlla_numero_portate_combinazione` (testo). Sono solo controlli, con `piatti[<id>]=1` per ogni piatto scelto.
4. `POST /prenota/conferma_prenotazione` (JSON): conferma la prenotazione
   - `dipendente_id=231&timestamp_selezionato=<ts>&orari_id=3&combinazioni_id=0&with_badge=&total_cfp=0`
   - `&refettori_id=1&tipo_menu_id=1&tipo_pasto_id=3&combinazioni_id=0&modificabile=1`
   - `&target_addebito=nessun_addebito&fascia_eta_cfp=5&piatti[867]=1&piatti[679]=1&...&richiesta=`
5. `GET /gestione_prenotazioni/1`: le mie prenotazioni (HTML).
6. `POST /gestione_prenotazioni/annulla` con `prenotazioni_id=<id>` (JSON): annulla una prenotazione.

## Lettura delle pagine (adapter completato il 16/12/2026)

- Giorni: `div.squared_day[data-day="gg/mm/aaaa"] > a[data-time="<ts>"]`. Il timestamp lo genera il server: va letto dalla pagina, non calcolato.
- Piatti: `div[data-id]` con classe `cbp-item` e `dt_N` (categoria); il titolo è in `.cbp-l-grid-masonry-projects-title`. Le alternative fisse hanno `alternativa_fissa_label`.
- Nomi delle categorie: `data-filter=".dt_N"` (Insalatone, Primi Piatti, Secondi Piatti, Contorni, Frutta, Dessert, Yogurt).
- Prenotazione esistente: `var prenotazioni_id=<id>;` e `var lista_piatti={"<id>":1,...};` nello script della pagina.
- Campi fissi (`dipendente_id`, `orari_id`, `refettori_id`, …): input hidden del form `#form_conferma_prenotazione`.
- Azioni del proxy:
  - `menu`, con `prenotato`, `scelti` e `scadenza`
  - `prenota`, che modifica la prenotazione se esiste già
  - `annulla`
  - `storico`: legge `GET /gestione_prenotazioni/1`, una tabella con data, turno, codice e piatti (circa 40 righe, senza paginazione)
- Prova del parser in locale: un fetch simulato che restituisce le pagine salvate, tramite `exports._P`. Il login è stato provato con credenziali vere tramite `esplora.mjs`.

## Incidente del 18/12/2026

Le notifiche non sono arrivate perché sul server `prenotato/2026-12-18` valeva "1", anche se su RistoCloud non c'era nessuna prenotazione.

- **Causa probabile**: `menu` considerava "prenotato" qualunque valore di `var prenotazioni_id` diverso da `null`, `0` e `''`. Bastava aprire l'app prima delle 9:00 perché il server venisse segnato come prenotato.
- **Correzioni**:
  - ora conta solo un id numerico (`P.idPrenotazione`);
  - quando l'app carica il menu, allinea lo stato del server a RistoCloud nei due sensi, quindi un errore si corregge da solo.

## Da fare

1. **Prova reale su Netlify** (dopo il deploy, dal telefono):
   - menu di domani
   - prenotazione
   - modifica: nel HAR non c'è, quindi l'invio di `prenotazioni_id` è dedotto dalla pagina
   - annullamento
2. Provare le notifiche push: "Attiva notifiche push" → "Prova notifica"; controllare i log di `promemoria` dopo le 9:00.
3. Facoltativo:
   - festivi o giorni di ferie in cui non inviare promemoria
   - protezione con token di `push.mjs`

## Limiti noti

- Il server non sa se hai prenotato direttamente dal sito RistoCloud. Puoi aprire l'app (il menu rileva la prenotazione) oppure premere "Ho già prenotato".
- Le chiamate a `push` non sono autenticate (c'è solo il controllo dell'origine): chi conosce l'URL potrebbe segnare "prenotato" o iscriversi.
- "Esplora API" restituisce al massimo 5000 caratteri, troppo pochi per le pagine HTML.
- Se l'account richiede l'OTP, il login automatico non funziona.
- Se RistoCloud cambia l'HTML, va aggiornato il parser (`P` in `mensa.js`).
