# Personal Tutor on your phone

The phone does **reviews**: multiple choice and one- or two-sentence answers about ideas, never
code or calculations. Everything else (lessons, new topics, code, projects, the Obsidian vault)
stays on the Mac.

"The Mac" below is whichever computer runs Personal Tutor; a Windows PC works the same way. Its
differences: the vault must be in a folder your phone's Obsidian can open (on an iPhone, iCloud
Drive, which iCloud for Windows keeps in `C:\Users\<you>\iCloudDrive`: set `TUTOR_VAULT_DIR` to the
vault's folder there), and conflict copies from OneDrive (`Name-PCNAME.md`) and Dropbox are listed
as well as iCloud's (`vault/conflicts.py`).

## How it fits together

```
iPhone (Home Screen app) ──► Vercel (London): the same app, TUTOR_MODE=cloud ──┐
                                                                                ├─► Supabase Postgres (London)
Mac: `uv run tutor` (the full app, as before) ─────────────────────────────────┘
  └─► writes the Obsidian vault in iCloud ──► Obsidian on the iPhone
```

- **One database.** The Mac and the phone share a Supabase Postgres, so a review done on either
  counts the same (same scheduling, same mastery). The Mac needs internet now. A connection that
  died while the Mac slept is noticed within a minute (`db/base.py`), and a database that has stopped
  answering holds up quitting the app by about half a minute at most (`STOP_WAIT_S`, `LAST_WRITE_S`).
- **The phone's deployment** (`index.py`, `vercel.json`, `src/swe_tutor/api/cloud.py`):
  - Its API is an allowlist (`capabilities.CLOUD_ROUTES`); everything else answers 403.
  - Every call needs the sign-in cookie (`api/auth.py`): one password, a year per device.
  - It never runs code, writes the vault or migrates the database. The Mac migrates; the phone
    waits for that (503 "start your Mac") when its code is newer than the database.
  - It opens with the code of the page you're on, and fetches the other pages' once that has settled
    (`frontend/src/pageCode.ts`), so a slow connection waits for one page rather than all of them.
  - `make test-ui` runs it beside the Mac's app, on made-up data: it signs in and does a review
    (`frontend/e2e/phone.spec.ts`).
- **Phone sessions** are their own session kind (`pocket`):
  - They take due reviews the phone can do: Python, DSA, tooling, codebase and maths up to L2;
    other tracks up to L4. Deeper levels stay due for the Mac.
  - They're filled to 5, 10 or 15 minutes, then with early reviews of what comes due within two
    days.
  - A level reviewed on one device drops out of an open session on the other.
  - They review only the subject the phone is in ([SUBJECTS.md](SUBJECTS.md)): the same switcher
    as the Mac's sits above every tab, kept in the phone's own storage and sent with every request
    (`X-Tutor-Subject`), so the phone and the Mac can be in different subjects. Today lists the
    reviews waiting in the others. Switching subjects on or off, and adding one, are done on the
    Mac. A theory subject's study critiques and arguments stay for the Mac.
- **Phone questions** (`generate.phone_fit`, `PHONE_RULES`): existing questions are used when
  they have no code or maths to read, short options and at most two marking points; new ones
  are written for the phone and tagged `format: phone`. They're written:
  - overnight by the Mac's batch, for reviews due in the next three days (half price);
  - after each answer on the phone (background, up to a minute);
  - every 10 minutes by Supabase pg_cron calling `/api/cron/tick`. A tick plans only when
    something changed since the last one (new answers, questions or sessions) or a new three-hour
    part of the day began; otherwise it makes four tiny queries and stops.

  Leases (`db/leases.py`) stop the Mac and the phone writing the same thing. The phone spends at
  most `cloud_daily_generation_usd` ($2) a day on writing questions.
- **Obsidian.** Only the Mac writes the vault. It now lives in Obsidian's iCloud folder, so the
  iPhone's Obsidian opens it. Its git history stays outside iCloud (`TUTOR_VAULT_GIT_DIR`). When
  it starts, and every 10 minutes, the Mac rewrites the notes for whatever changed on the phone
  (`vault/catchup_sync.py`). If iCloud keeps two copies of a note (you edited it on the phone
  while the Mac rewrote it), Settings → Obsidian lists the copy; nothing is ever deleted for you.
- **Egress.** Supabase's free plan meters every byte the database sends back (5 GB a month), and
  the Mac reads the same database too. Going over never costs money on the free plan, but Supabase
  restricts the project until the next month (the phone and the Mac stop reaching your data), and
  it allows only one month's grace. So:
  - What's asked over and over reads only small columns, or nothing when nothing changed: the
    menu's `/api/pulse`, `/api/status`, the preparation poll, the tick, and the Mac's catch-up
    (which redoes only what the phone changed).
  - What doesn't change is read once and kept in the app: the curriculum's topics
    (`engine/graph.py`), the question bank's wording (`llm/generate.load_bank`), past study days.
  - What several parts of one job need is read once and passed on: planning a session asks what you
    know in five places (`mastery.mastery_map`).
  - During a session the topic note is rewritten after each answer; Mistakes and the dashboard every
    five minutes and when the session ends.
  - `tests/test_egress_budget.py` replays a day (`db/egress.py`) and fails when it reads too much.
    `uv run python scripts/egress_profile.py` shows where a day's bytes go, on a copy of your
    latest backup.
  - The app keeps its own count (`db/meter.py`, the `egress_meter` setting): the Mac adds what it read
    every ten minutes, the phone after its requests. Settings → About (Shared database) shows it. It's an
    estimate, so copy the figure from Supabase's Usage page there now and then, and it counts on from it.
  - **Saver mode** starts by itself at 80% until the billing month resets: backups wait, the Mac
    writes notes for phone changes only when it opens, and pages ask for status and pulse less often.
    Studying never stops. From 95% the app also suggests quitting it between sessions.
- **Backups.** Supabase's free tier has none to download, so the Mac snapshots the database
  every three days into `data/backups/tutor-YYYYMMDD.db` (two weeks, plus six month-starts; not
  daily, as each copy reads the whole database). Any snapshot is a database the Mac can run on.

## Setting it up

1. **Supabase** (supabase.com, free):
   1. New project, region **West EU (London)**, with a strong database password (save it in your
      password manager).
   2. Database → Extensions: enable **pg_cron** and **pg_net**.
   3. Project Settings → Data API: turn it **off** (the app connects directly; every table also
      has row-level security on with no policies, so the public API sees nothing either way).
   4. Connect (top bar): copy the **Session pooler** URI (port 5432) and the **Transaction
      pooler** URI (port 6543), with your password filled in.
   5. In `.env` on the Mac, add `SUPABASE_SESSION_URL=<session pooler URI>`. Keep the
      transaction one for step 3.
2. **Move the data** (quit Personal Tutor first):
   ```
   uv run python scripts/copy_to_postgres.py --switch
   ```
   It backs up `data/tutor.db`, copies everything, checks the counts, and points the app at
   Supabase (`TUTOR_DATABASE_URL` in `.env`). Start Personal Tutor: it should look exactly as before.
3. **Vercel** (`vercel link` in the repo, a new project called `swe-tutor`). In Project
   Settings → Environment Variables (Production), add:

   | Name | Value |
   |---|---|
   | `ANTHROPIC_API_KEY` | your key |
   | `TUTOR_DATABASE_URL` | the **Transaction pooler** URI |
   | `TUTOR_AUTH_PASSWORD_HASH` | from `uv run python scripts/hash_password.py` |
   | `TUTOR_MODE` | `cloud` |
   | `TUTOR_SESSION_SECRET`, `CRON_SECRET` | long random strings (`openssl rand -hex 32`) |

   Then deploy (`vercel deploy --prod`). The function runs in London (`vercel.json`).
4. **Scheduled preparation**: in Supabase's SQL editor, store the cron secret and schedule the
   tick:
   ```sql
   select vault.create_secret('<CRON_SECRET>', 'tutor_cron_secret');
   select cron.schedule('tutor-tick', '*/10 * * * *', $$
     select net.http_post(
       url := 'https://<your-app>.vercel.app/api/cron/tick',
       headers := jsonb_build_object('Authorization', 'Bearer ' ||
         (select decrypted_secret from vault.decrypted_secrets where name = 'tutor_cron_secret')),
       timeout_milliseconds := 5000) $$);
   ```
   Vercel's own daily cron (`/api/cron/daily`) keeps the free database from pausing.
5. **The vault into iCloud** (quit Personal Tutor and Obsidian first):
   ```
   # (Installed before the rename? Your vault is "SWE Brain": use that name in these lines.)
   V="$HOME/Library/Mobile Documents/iCloud~md~obsidian/Documents/Personal Tutor Brain"
   rsync -a --exclude .git "$HOME/Documents/Obsidian/Personal Tutor Brain/" "$V/"
   mv "$HOME/Documents/Obsidian/Personal Tutor Brain/.git" data/vault.git
   mv "$HOME/Documents/Obsidian/Personal Tutor Brain" "$HOME/Documents/Obsidian/Personal Tutor Brain (moved)"
   ```
   Add to `.env`: `TUTOR_VAULT_DIR=$V` (the expanded path) and
   `TUTOR_VAULT_GIT_DIR=<repo>/data/vault.git`. Open the vault in Obsidian on the Mac (Open folder
   as vault), and on the iPhone (Obsidian → it appears under iCloud). In Finder, right-click the
   vault folder → Keep Downloaded. Delete "Personal Tutor Brain (moved)" after a week.
6. **The iPhone**: open the Vercel URL in Safari → Share → **Add to Home Screen**. Open it from
   the Home Screen, sign in (username `me`), and let Keychain save the password: Face ID fills it
   from then on.

## Going back

- **Phone off:** delete the Vercel deployment, and run `select cron.unschedule('tutor-tick');`.
- **Data back on the Mac:** quit Personal Tutor, copy the newest `data/backups/tutor-*.db` to
  `data/tutor.db`, and remove `TUTOR_DATABASE_URL` from `.env`.
- **Vault back:** move the folder back to `~/Documents/Obsidian/`, then
  `mv data/vault.git "<vault>/.git"`, and remove the two `TUTOR_VAULT_*` lines.
