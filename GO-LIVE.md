# Going live: checklist

Everything here needs your own accounts. Nothing below is done yet.
The brief's deadline was 13 Dec, so do this first, today.

## 1. Mailbox (the pilot sends from it and reads it)
Pick one address the system will send from AND read. Karthik's test emails go to it, so this is the address you give in the submission form.
- Gmail: turn on 2-Step Verification, then Google Account → Security → App passwords → create one (16 characters).
- School account: only works if it allows SMTP/IMAP with an app password. Check before relying on it.
Values you will need: `SMTP_USER` (the address) and `SMTP_PASS` (the app password).

## 2. Push the repo to GitHub (public)
This folder is not a git repo yet. Create an empty public repo on github.com first, then:

```powershell
git init -b main
git add -A
git status
```
Check `git status`: there must be no `.env`, no `node_modules`, no `SUBMISSION.md` (it is now in `.gitignore`). Then:

```powershell
git commit -m "Anchorline pilot"
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```

## 3. Repository secrets
GitHub repo → Settings → Secrets and variables → Actions → New repository secret:

| Secret | Value |
| --- | --- |
| `ALPACA_API_KEY_ID` | your Alpaca PAPER key id |
| `ALPACA_API_SECRET_KEY` | your Alpaca PAPER secret (from your vault) |
| `SMTP_USER` | the mailbox address from step 1 |
| `SMTP_PASS` | its app password |

Optional: `GOOGLE_API_KEY`, `VERCEL_DEPLOY_HOOK`.

## 4. Turn the scheduler on and test it once
- Actions tab → enable workflows if asked.
- Run "anchorline-pilot" manually (Run workflow): mode `report`, dry_run `false`. Check the run log says `sent "Anchorline pilot — ..."` and not `SMTP not configured`.
- Cron (UTC): 13:45 pre-open (19:15 IST, sends the report), 15:30 / 17:30 / 19:30 intraday, 21:15 after the close. GitHub can delay scheduled runs by several minutes; the 19:15 IST slot leaves 45 minutes of slack before the open.
- Scheduled runs only fire from the default branch (`main`).

## 5. Host the dashboard
Easiest: Settings → Pages → Deploy from branch `main`, folder `/ (root)`. The dashboard URL is
`https://<you>.github.io/<repo>/dashboard/` (the root `index.html` redirects there).
Open it in a private window and confirm it shows 5 open positions and `PAPER ACCOUNT · live prices`. A link that does not open scores zero.

## 6. Prove the email loop
From the allowlisted address (`squad_1@pg27.mesaschool.co`, or a test address you add to `config/pilot.json` `inbox_allowlist` temporarily) send the pilot a message such as "Set the cash floor to 25%". Run workflow mode `inbox`. Expect a confirmation reply and a new line in the dashboard's conditions log. Revert any test condition afterwards.

## 7. Submit
Form needs: dashboard link, GitHub link, Alpaca paper key id + secret, and the mailbox address from step 1. Share the secret only in the form, never in the repo.

## Known open items (not credentials)
- Reasons for BA, BKR and DELL are weak triggers; decide whether to keep them.
- `pilot_end` (18 Dec) is not enforced: positions opened on 17-18 Dec exit after the window and will not count as completed trades.
- 20 completed trades by Friday needs roughly 5-6 new entries per session.
