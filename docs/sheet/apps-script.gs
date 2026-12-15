/**
 * On-call schedule → after-hours Worker.
 *
 * Paste into the on-call sheet: Extensions → Apps Script. Then run `setup` once (see docs/sheet/README.md).
 * It sends this year's and next year's tabs (e.g. "2026", "2027") to the Worker when the sheet changes,
 * and every hour as a backup. It only reads this spreadsheet; it changes nothing in it.
 */

const WORKER_URL = 'https://after-hours-oncall.conquest-solutions8334.workers.dev/schedule';

/** Run once. Creates the shared token (shown in the log) and two triggers: on any change, and hourly. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('SCHEDULE_TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('SCHEDULE_TOKEN', token);
  }
  for (const t of ScriptApp.getProjectTriggers()) {
    if (t.getHandlerFunction() === 'pushSchedule') ScriptApp.deleteTrigger(t);
  }
  const ss = SpreadsheetApp.getActive();
  ScriptApp.newTrigger('pushSchedule').forSpreadsheet(ss).onChange().create();
  ScriptApp.newTrigger('pushSchedule').timeBased().everyHours(1).create();
  Logger.log('Copy this into Cloudflare as the Worker secret SCHEDULE_TOKEN:\n' + token);
}

/** Sends the year tabs to the Worker. Safe to run by hand: Run → pushSchedule. */
function pushSchedule() {
  const token = PropertiesService.getScriptProperties().getProperty('SCHEDULE_TOKEN');
  if (!token) throw new Error('Run setup first.');
  const ss = SpreadsheetApp.getActive();
  const year = new Date().getFullYear();
  const tabs = [];
  for (const name of [String(year), String(year + 1)]) {
    const sheet = ss.getSheetByName(name);
    if (sheet) tabs.push({ name: name, values: sheet.getDataRange().getDisplayValues() });
  }
  if (!tabs.length) throw new Error('No tab named ' + year + '.');
  let res;
  try {
    res = UrlFetchApp.fetch(WORKER_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ tabs: tabs }),
      muteHttpExceptions: true,
    });
  } catch (e) {
    watchdog('The after-hours Worker is unreachable: ' + e);
    throw e;
  }
  Logger.log(res.getResponseCode() + ' ' + res.getContentText());
  if (res.getResponseCode() !== 200) {
    watchdog('The after-hours Worker rejected the schedule: HTTP ' + res.getResponseCode() + ' ' + res.getContentText());
    throw new Error('Worker said ' + res.getResponseCode() + ': ' + res.getContentText());
  }
  // The Worker reports when its ticket sweep last ran (every minute). If that's stale, the Worker's cron has stopped,
  // and it can't alert Slack about itself, so this script emails instead.
  const health = JSON.parse(res.getContentText()).health || {};
  const age = health.sweepAt ? (Date.now() - new Date(health.sweepAt).getTime()) / 60000 : Infinity;
  if (age > 15) watchdog('The after-hours Worker\'s ticket sweep last ran ' + (isFinite(age) ? Math.round(age) + ' minutes ago' : 'never') + '. After-hours calls are not becoming tickets or Slack alerts.');
}

/**
 * Emails ALERT_EMAIL (a script property; set it under Project Settings → Script Properties) at most every 3 hours.
 * This is the backstop for when the Worker itself is down and can't post to Slack.
 */
function watchdog(message) {
  const props = PropertiesService.getScriptProperties();
  const to = props.getProperty('ALERT_EMAIL');
  const last = Number(props.getProperty('WATCHDOG_LAST') || 0);
  Logger.log('WATCHDOG: ' + message);
  if (!to || Date.now() - last < 3 * 3600 * 1000) return;
  MailApp.sendEmail(to, 'After-hours system problem', message +
    '\n\nCheck: Cloudflare → Workers → after-hours-oncall (Logs, Triggers). This email repeats every 3 hours while it lasts.');
  props.setProperty('WATCHDOG_LAST', String(Date.now()));
}
