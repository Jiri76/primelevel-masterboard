// The two report watchdogs' logic, used by .github/workflows/check-inbox-report.yml and
// .github/workflows/check-insider-edge-report.yml (actions/github-script, after checkout).
//
// Why it lives here (5 Dec 2026): GitHub starts scheduled runs HOURS late and sometimes skips
// one. The 30 Nov 11:30 UTC inbox check ran at 00:15 UTC on 1 Dec, worked out "due since" from
// the clock's own date, asked for a report six hours before it was due and raised a false alarm
// (issue #5). The Insider Edge check asked "is the newest report at most 8 days old?", which
// stays green when ONE Monday is missed (last week's report is only 7 days old). So:
//   * the deadline comes from the latest CHECK POINT that has already passed, never the date;
//   * the inbox check looks at the last 3 due days (the doorbell lists the days that succeeded),
//     so a late or skipped run hides nothing;
//   * the Insider Edge check asks for a report saved since this week's Monday, and runs daily;
//   * an alarm is raised once per missing day/week: a day already named in a closed issue is not
//     raised again (an open issue collects a comment each run instead).
// ALARM DRILL (copied from opening-page-check.yml): run a workflow by hand with "drill" ticked.
// The check then removes the due day(s) from the doorbell's answer INSIDE ITSELF ONLY (the real
// reports are untouched) and raises the alarm under its own "...-alarm-drill" label, with a
// title starting "ALARM DRILL (test only)", so a drill never mixes with a real alarm.
// Proof: node tools/report-watchdogs.test.mjs (pretend clocks, no network).

const RPC = 'https://kenlhcatkjthhzuaznpg.supabase.co/rest/v1/rpc/';
// Public key: the doorbells reveal only WHEN reports were saved, never their content.
const KEY = 'sb_publishable_-gt5PPGL45s3hRsfOosH6g_q3yP-b-_';
const DAY = 86400000;
const DASH = '—';
const ymd = (d) => d.toISOString().slice(0, 10);

// INBOX: one report a day; the agent may retry until 11:00 UK, so the check point is 11:30 UTC
// (11:30 GMT / 12:30 BST; the UK date and the UTC date are the same then). Returns the UK dates
// that must already have a successful report, newest first.
function inboxDueDates(now, days = 3) {
  const cp = new Date(now.getTime());
  cp.setUTCHours(11, 30, 0, 0);
  if (now < cp) cp.setTime(cp.getTime() - DAY);
  return Array.from({ length: days }, (_, i) => ymd(new Date(cp.getTime() - i * DAY)));
}

// INSIDER EDGE: one report every Monday; the agent may retry until 12:00 UK, so the check point
// is Monday 13:00 UTC. Returns the Monday (YYYY-MM-DD) of the latest check point that has passed.
function insiderDueMonday(now) {
  const cp = new Date(now.getTime());
  cp.setUTCHours(13, 0, 0, 0);
  cp.setTime(cp.getTime() - ((cp.getUTCDay() + 6) % 7) * DAY);
  if (now < cp) cp.setTime(cp.getTime() - 7 * DAY);
  return ymd(cp);
}

async function ring(fetchFn, core, fn) {
  try {
    const res = await fetchFn(RPC + fn, {
      method: 'POST',
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    const text = await res.text();
    core.info(`Doorbell ${fn}: HTTP ${res.status} ${text}`);
    if (!res.ok) return { ok: false, text: `HTTP ${res.status} ${text}` };
    return { ok: true, beat: JSON.parse(text), text };
  } catch (e) {
    core.info(`Doorbell ${fn} gave no answer: ${e.message}`);
    return { ok: false, text: `no answer: ${e.message}` };
  }
}

const DRILL_NOTE = 'ALARM DRILL: a deliberate test of this alert, run on demand. The due report was removed from the doorbell\'s answer inside this check only; the real reports are fine. Close this issue.';

// Opens an issue, or comments on the open one; never raises the same marker twice (drills always
// open one, under their own label, so a drill never hides or answers a real alarm).
async function raise({ github, context, core }, { label, title, markers, note, body, drill = false }) {
  if (drill) {
    label = `${label.replace(/-missing$/, '')}-alarm-drill`;
    title = `ALARM DRILL (test only): ${title}`;
    note = `${DRILL_NOTE}\n\n${note}`;
    body = `${DRILL_NOTE}\n\n${body}`;
  }
  const { owner, repo } = context.repo;
  try {
    await github.rest.issues.createLabel({ owner, repo, name: label, color: 'B60205' });
  } catch (e) { /* the label already exists */ }
  const issues = (await github.rest.issues.listForRepo({ owner, repo, labels: label, state: 'all', per_page: 50 })).data;
  const open = issues.find((i) => i.state === 'open');
  if (open) {
    await github.rest.issues.createComment({ owner, repo, issue_number: open.number, body: note });
    core.info(`Added a comment to open issue #${open.number}.`);
    return 'comment';
  }
  const seen = (m) => issues.some((i) => `${i.title}\n${i.body || ''}`.includes(m));
  if (!drill && markers.every(seen)) {
    core.notice(`Already raised in a closed issue: ${markers.join(' ')}. No new issue.`);
    return 'skip';
  }
  await github.rest.issues.create({ owner, repo, title, body, labels: [label] });
  core.info(`Opened a new issue: ${title}`);
  return 'create';
}

async function checkInbox({ github, context, core, fetch: fetchFn = globalThis.fetch, now = new Date(), drill = false }) {
  const r = await ring(fetchFn, core, 'email_report_heartbeat');
  if (!r.ok) { core.setFailed(`Inbox doorbell failed: ${r.text}`); return 'error'; }
  const beat = r.beat || {};
  if (!beat.last_report_at) {
    core.notice('No inbox report has ever been saved -- agent not started yet, nothing to check.');
    return 'idle';
  }
  if (!Array.isArray(beat.success_dates)) {
    core.setFailed('The inbox doorbell has no success_dates list (email_report_heartbeat v2, 5 Dec 2026).');
    return 'error';
  }
  const due = inboxDueDates(now);
  const successDates = drill ? beat.success_dates.filter((d) => d !== due[0]) : beat.success_dates;
  if (drill) core.notice(`ALARM DRILL: ${due[0]} removed from the doorbell's answer inside this check only.`);
  const missing = due.filter((d) => !successDates.includes(d));
  core.info(`Checked ${now.toISOString()}. Due days: ${due.join(', ')}. Missing: ${missing.join(', ') || 'none'}.`);
  if (missing.length === 0) { core.info('Every due report is present.'); return 'ok'; }
  const markers = missing.map((d) => `[missing ${d}]`);
  const note = `Checked ${now.toISOString()}.\n\nNo successful report for: ${markers.join(' ')}\n\nDoorbell:\n\`\`\`\n${r.text}\n\`\`\``;
  return raise({ github, context, core }, {
    label: 'inbox-report-missing',
    title: `Daily inbox report missing ${DASH} ${missing.join(', ')}`,
    markers,
    note,
    body: `${note}\n\nThe check looks at the last ${due.length} days that are already due (11:30 UTC each day), because GitHub often starts it hours late. Check the Daily Inbox Agent's run history (its scheduled task on claude.ai). This issue collects a comment each time the check still finds a day missing; close it once reports are arriving normally again. A day already named in a closed issue is not raised again.`,
    drill,
  });
}

async function checkInsider({ github, context, core, fetch: fetchFn = globalThis.fetch, now = new Date(), drill = false }) {
  const monday = insiderDueMonday(now);
  const r = await ring(fetchFn, core, 'insider_edge_heartbeat');
  let last = r.ok && r.beat && r.beat.last_report_at ? new Date(r.beat.last_report_at) : null;
  if (drill) {
    last = null;
    core.notice(`ALARM DRILL: this week's report removed from the doorbell's answer inside this check only.`);
  }
  core.info(`Checked ${now.toISOString()}. Due: a report saved since Monday ${monday}. Newest report: ${last ? last.toISOString() : 'none / no answer'}.`);
  if (last && last >= new Date(`${monday}T00:00:00Z`)) { core.info('This week\'s report is present.'); return 'ok'; }
  const marker = `[missing week of ${monday}]`;
  const note = `Checked ${now.toISOString()}: no Insider Edge report saved since Monday ${monday} ${marker}.\n\nDoorbell:\n\`\`\`\n${r.text}\n\`\`\``;
  return raise({ github, context, core }, {
    label: 'insider-edge-missing',
    title: `Insider Edge report missing ${DASH} week of ${monday}`,
    markers: [marker],
    note,
    body: `${note}\n\nA doorbell that gives no answer counts as missing too. Check the Insider Edge scheduled task's run history on claude.ai. This check runs daily (GitHub often starts it hours late); this issue collects a comment each time it still finds this week's report missing. Close it once reports arrive normally again. A week already named in a closed issue is not raised again.`,
    drill,
  });
}

module.exports = { inboxDueDates, insiderDueMonday, checkInbox, checkInsider };
