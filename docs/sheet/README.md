# On-call sheet → Worker

The on-call Google Sheet sits on a shared drive that can't be shared outside Conquest, so the Worker never reads Google.
Instead the sheet sends its schedule to the Worker with a small Apps Script (`apps-script.gs`), running as a Conquest user.

## Set up (once)
1. Open the on-call sheet → **Extensions → Apps Script**. Replace the editor's contents with `apps-script.gs`. Save.
2. Pick **setup** in the function list and click **Run**. Approve Google's prompt: read this spreadsheet and
   connect to an external service (the Worker).
3. Open **Execution log**. Copy the long token it printed.
4. Cloudflare dashboard → **Workers → after-hours-oncall → Settings → Variables and Secrets → Add**: type **Secret**,
   name `SCHEDULE_TOKEN`, value = the token. Save. (Don't accept the "update Wrangler config" prompt.)
5. Back in Apps Script, pick **pushSchedule** → **Run**. The log should show `200` and `"ok":true` with the row count.

6. Watchdog email: Apps Script → **Project Settings → Script Properties → Add**: `ALERT_EMAIL` = who gets an email if the
   Worker itself goes down (it can't alert Slack about itself). Then **Run → pushSchedule** once more: Google asks to
   allow sending email.

After that the sheet sends itself on every change and hourly. The token lives in the script's properties
(Project Settings → Script Properties), not in the sheet.

## Rules for the sheet
- One tab per year, named with the year (`2026`, `2027`). The script sends this year's tab and next year's if it exists.
- Row 1: names. Field techs on the left, a blank column, then help desk techs. Both on-call techs ring (ring group 8010).
- Column A: `Jan 3-4`, `Jan 31-Feb 1`, `Memorial Day - May 25`, `Thanksgiving - Nov 26-27`, `New Years Day`.
- One `x` per row in each group. "Open" in the field group means no field tech that row.
  Names map to extensions in `worker/src/schedule.ts` (`FIELD_EXT`, `TECH_EXT`). A new tech needs a line there.
- Shifts: each listed date 8 AM–10 PM; the Friday before a Saturday row, 5–10 PM.
