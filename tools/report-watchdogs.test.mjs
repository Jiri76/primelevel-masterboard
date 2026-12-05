// Proof for tools/report-watchdogs.cjs with PRETEND CLOCKS: no network, no GitHub, no database.
// Run: node tools/report-watchdogs.test.mjs   (prints PASS/FAIL per case, exit code 1 on any FAIL)
// Each case gives a clock, what the doorbell says and which issues exist, and the action the
// watchdog must take: ok / create / comment / skip / error / idle.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const w = require('./report-watchdogs.cjs');

let fails = 0;
const check = (name, got, want) => {
  const good = JSON.stringify(got) === JSON.stringify(want);
  if (!good) fails++;
  console.log(`${good ? 'PASS' : 'FAIL'} ${name}: got ${JSON.stringify(got)}${good ? '' : ` want ${JSON.stringify(want)}`}`);
};
const fakeFetch = (beat, status = 200) => async () => ({ ok: status < 300, status, text: async () => JSON.stringify(beat) });
const deadFetch = async () => { throw new Error('connection refused'); };
// An issue given WITH labels is listed only under those labels (like GitHub); without labels, under any.
function fakeGithub(issues = []) {
  const made = [];
  const labels = [];
  const github = { rest: { issues: {
    createLabel: async () => { throw new Error('exists'); },
    listForRepo: async (a) => ({ data: issues.filter((i) => !i.labels || i.labels.includes(a.labels)) }),
    create: async (a) => { made.push(`create: ${a.title}`); labels.push(...a.labels); return {}; },
    createComment: async (a) => { made.push(`comment #${a.issue_number}`); return {}; },
  } } };
  return { github, made, labels };
}
const quietCore = () => ({ failed: null, info() {}, notice() {}, setFailed(m) { this.failed = m; } });
const context = { repo: { owner: 'Jiri76', repo: 'primelevel-masterboard' } };
const days = (from, to) => { const out = []; for (let d = new Date(`${to}T00:00:00Z`); ymd(d) >= from; d = new Date(d.getTime() - 86400000)) out.push(ymd(d)); return out; };
const ymd = (d) => d.toISOString().slice(0, 10);
const inboxBeat = (successDates, last = '2026-12-05T08:06:32Z') => ({ last_report_at: last, last_success_at: last, last_status: 'success', success_dates: successDates });

async function inbox(name, now, beat, want, { issues = [], status = 200, fetch } = {}) {
  const { github, made } = fakeGithub(issues);
  const core = quietCore();
  const action = await w.checkInbox({ github, context, core, fetch: fetch || fakeFetch(beat, status), now: new Date(now) });
  check(`INBOX ${name}`, { action, made }, want);
}
async function insider(name, now, last, want, { issues = [], fetch } = {}) {
  const { github, made } = fakeGithub(issues);
  const core = quietCore();
  const action = await w.checkInsider({ github, context, core, fetch: fetch || fakeFetch({ last_report_at: last }), now: new Date(now) });
  check(`INSIDER ${name}`, { action, made }, want);
}

// --- the old inbox rule, replayed as a CONTROL: it must reproduce the real false alarm of 1 Dec ---
const oldInboxAlarms = (now, lastSuccess) => { const due = new Date(now); due.setUTCHours(6, 30, 0, 0); return new Date(lastSuccess) < due; };
check('CONTROL old inbox rule, real 1 Dec 00:15 run (false alarm reproduced)', oldInboxAlarms('2026-12-01T00:15:37Z', '2026-11-30T08:06:59Z'), true);
// --- the old Insider Edge rule, as a CONTROL: one missed Monday did NOT ring ---
const oldInsiderAlarms = (now, last) => Math.floor((new Date(now) - new Date(last)) / 86400000) > 8;
check('CONTROL old insider rule, 30 Nov missing, checked Mon 13:00 (no alarm = the blind spot)', oldInsiderAlarms('2026-11-30T13:00:00Z', '2026-11-23T06:30:49Z'), false);

// --- the due-date sums themselves ---
check('due days, real false-alarm moment 1 Dec 00:15', w.inboxDueDates(new Date('2026-12-01T00:15:37Z')), ['2026-11-30', '2026-11-29', '2026-11-28']);
check('due days, 5 Dec 11:29 (today not due yet)', w.inboxDueDates(new Date('2026-12-05T11:29:00Z')), ['2026-12-04', '2026-12-03', '2026-12-02']);
check('due days, 5 Dec 11:30 (today due)', w.inboxDueDates(new Date('2026-12-05T11:30:00Z')), ['2026-12-05', '2026-12-04', '2026-12-03']);
check('due Monday, Mon 30 Nov 12:59', w.insiderDueMonday(new Date('2026-11-30T12:59:00Z')), '2026-11-23');
check('due Monday, Mon 30 Nov 13:00', w.insiderDueMonday(new Date('2026-11-30T13:00:00Z')), '2026-11-30');
check('due Monday, Tue 1 Dec 03:37 (real late run)', w.insiderDueMonday(new Date('2026-12-01T03:37:54Z')), '2026-11-30');
check('due Monday, Sun 6 Dec 23:59', w.insiderDueMonday(new Date('2026-12-06T23:59:00Z')), '2026-11-30');
check('due Monday, summer Mon 5 Jul 2027 13:05', w.insiderDueMonday(new Date('2027-07-05T13:05:00Z')), '2027-07-05');

// --- INBOX, the whole check ---
const all = days('2026-11-25', '2026-12-05');
await inbox('real data, real 1 Dec 00:15 run (was a false alarm)', '2026-12-01T00:15:37Z', inboxBeat(days('2026-11-20', '2026-11-30'), '2026-11-30T08:06:59Z'), { action: 'ok', made: [] });
await inbox('real data today, on time', '2026-12-05T11:30:00Z', inboxBeat(all), { action: 'ok', made: [] });
await inbox('today before its check point, today not saved yet', '2026-12-05T10:00:00Z', inboxBeat(all.filter((d) => d !== '2026-12-05')), { action: 'ok', made: [] });
await inbox('1 Dec missing, check 22 h late after 2 Dec landed (old rule missed this)', '2026-12-02T09:17:47Z', inboxBeat(all.filter((d) => d !== '2026-12-01')), { action: 'create', made: ['create: Daily inbox report missing — 2026-12-01'] });
await inbox('1 Dec missing, two runs skipped, check 3 Dec 13:41', '2026-12-03T13:41:28Z', inboxBeat(all.filter((d) => d !== '2026-12-01')), { action: 'create', made: ['create: Daily inbox report missing — 2026-12-01'] });
await inbox('today missing, on time', '2026-12-05T11:31:00Z', inboxBeat(all.filter((d) => d !== '2026-12-05')), { action: 'create', made: ['create: Daily inbox report missing — 2026-12-05'] });
await inbox('1 Dec missing but already raised in a CLOSED issue', '2026-12-02T09:17:47Z', inboxBeat(all.filter((d) => d !== '2026-12-01')), { action: 'skip', made: [] }, { issues: [{ number: 6, state: 'closed', title: 'Daily inbox report missing — 2026-12-01', body: 'No successful report for: [missing 2026-12-01]' }] });
await inbox('old false-alarm issue #5 mentions 2026-12-01 in text only: a real gap still raises', '2026-12-02T09:17:47Z', inboxBeat(all.filter((d) => d !== '2026-12-01')), { action: 'create', made: ['create: Daily inbox report missing — 2026-12-01'] }, { issues: [{ number: 5, state: 'closed', title: 'Daily inbox report problem — 2026-12-01', body: 'Checked 2026-12-01T00:15:37.384Z. No successful report has been saved since 2026-12-01T06:30:00.000Z.' }] });
await inbox('a day missing while an issue is OPEN: comment', '2026-12-05T11:31:00Z', inboxBeat(all.filter((d) => d !== '2026-12-05')), { action: 'comment', made: ['comment #5'] }, { issues: [{ number: 5, state: 'open', title: 'x', body: 'y' }] });
await inbox('nothing missing while an issue is OPEN: stay quiet', '2026-12-05T11:31:00Z', inboxBeat(all), { action: 'ok', made: [] }, { issues: [{ number: 5, state: 'open', title: 'x', body: 'y' }] });
await inbox('summer: 15 Jul 2027 11:45 UTC (12:45 BST), saved', '2027-07-15T11:45:00Z', inboxBeat(['2027-07-15', '2027-07-14', '2027-07-13']), { action: 'ok', made: [] });
await inbox('summer: 15 Jul 2027 missing', '2027-07-15T11:45:00Z', inboxBeat(['2027-07-14', '2027-07-13']), { action: 'create', made: ['create: Daily inbox report missing — 2027-07-15'] });
await inbox('agent never started', '2026-12-05T11:31:00Z', { last_report_at: null, last_success_at: null, last_status: null, success_dates: [] }, { action: 'idle', made: [] });
await inbox('doorbell HTTP 500', '2026-12-05T11:31:00Z', { error: 'x' }, { action: 'error', made: [] }, { status: 500 });
await inbox('doorbell unreachable', '2026-12-05T11:31:00Z', null, { action: 'error', made: [] }, { fetch: deadFetch });
await inbox('old doorbell without success_dates', '2026-12-05T11:31:00Z', { last_report_at: '2026-12-05T08:06:32Z', last_success_at: '2026-12-05T08:06:32Z', last_status: 'success' }, { action: 'error', made: [] });

// --- INSIDER EDGE, the whole check ---
await insider('real data, real Tue 1 Dec 03:37 run', '2026-12-01T03:37:54Z', '2026-11-30T06:18:35Z', { action: 'ok', made: [] });
await insider('30 Nov missing, on time Mon 13:00 (old rule stayed green)', '2026-11-30T13:00:00Z', '2026-11-23T06:30:49Z', { action: 'create', made: ['create: Insider Edge report missing — week of 2026-11-30'] });
await insider('30 Nov missing, real late moment Tue 03:37', '2026-12-01T03:37:54Z', '2026-11-23T06:30:49Z', { action: 'create', made: ['create: Insider Edge report missing — week of 2026-11-30'] });
await insider('30 Nov missing, Sun 6 Dec, issue open: comment', '2026-12-06T23:00:00Z', '2026-11-23T06:30:49Z', { action: 'comment', made: ['comment #9'] }, { issues: [{ number: 9, state: 'open', title: 'x', body: 'y' }] });
await insider('30 Nov missing, already raised in a CLOSED issue', '2026-12-03T13:00:00Z', '2026-11-23T06:30:49Z', { action: 'skip', made: [] }, { issues: [{ number: 9, state: 'closed', title: 'Insider Edge report missing — week of 2026-11-30', body: '[missing week of 2026-11-30]' }] });
await insider('Mon 7 Dec 12:00, before this week\'s check point', '2026-12-07T12:00:00Z', '2026-11-30T06:18:35Z', { action: 'ok', made: [] });
await insider('Mon 7 Dec 13:30, this week missing', '2026-12-07T13:30:00Z', '2026-11-30T06:18:35Z', { action: 'create', made: ['create: Insider Edge report missing — week of 2026-12-07'] });
await insider('summer Mon 5 Jul 2027, saved 05:20 UTC (06:20 BST)', '2027-07-05T13:05:00Z', '2027-07-05T05:20:00Z', { action: 'ok', made: [] });
await insider('doorbell gives no answer: rings', '2026-12-01T03:37:54Z', null, { action: 'create', made: ['create: Insider Edge report missing — week of 2026-11-30'] }, { fetch: deadFetch });

// --- ALARM DRILL: every report present, yet the alarm must open, under its OWN label only ---
async function drill(name, kind, now, beat, want, { issues = [] } = {}) {
  const { github, made, labels } = fakeGithub(issues);
  const core = quietCore();
  const fn = kind === 'inbox' ? w.checkInbox : w.checkInsider;
  const action = await fn({ github, context, core, fetch: fakeFetch(beat), now: new Date(now), drill: true });
  check(`DRILL ${name}`, { action, made, labels }, want);
}
const realOpen5 = { number: 5, state: 'open', title: 'Daily inbox report problem — 2026-12-01', body: 'x', labels: ['inbox-report-missing'] };
await drill('inbox, all present, real issue #5 still OPEN: opens its own drill issue', 'inbox', '2026-12-05T14:00:00Z', inboxBeat(all), { action: 'create', made: ['create: ALARM DRILL (test only): Daily inbox report missing — 2026-12-05'], labels: ['inbox-report-alarm-drill'] }, { issues: [realOpen5] });
await drill('inbox, before 11:30 the drill removes YESTERDAY (the newest due day)', 'inbox', '2026-12-05T10:00:00Z', inboxBeat(all), { action: 'create', made: ['create: ALARM DRILL (test only): Daily inbox report missing — 2026-12-04'], labels: ['inbox-report-alarm-drill'] });
await drill('inbox, an older CLOSED drill named the same day: a drill still opens', 'inbox', '2026-12-05T14:00:00Z', inboxBeat(all), { action: 'create', made: ['create: ALARM DRILL (test only): Daily inbox report missing — 2026-12-05'], labels: ['inbox-report-alarm-drill'] }, { issues: [{ number: 7, state: 'closed', title: 'ALARM DRILL (test only): Daily inbox report missing — 2026-12-05', body: '[missing 2026-12-05]', labels: ['inbox-report-alarm-drill'] }] });
await drill('insider, this week present: opens its own drill issue', 'insider', '2026-12-05T14:00:00Z', { last_report_at: '2026-11-30T06:18:35Z' }, { action: 'create', made: ['create: ALARM DRILL (test only): Insider Edge report missing — week of 2026-11-30'], labels: ['insider-edge-alarm-drill'] }, { issues: [realOpen5] });
// --- and a drill leaves the REAL alarm's dedup alone: after a closed drill, a real gap still raises ---
await inbox('real gap after a closed DRILL issue for the same day: still raises', '2026-12-05T11:31:00Z', inboxBeat(all.filter((d) => d !== '2026-12-05')), { action: 'create', made: ['create: Daily inbox report missing — 2026-12-05'] }, { issues: [{ number: 7, state: 'closed', title: 'ALARM DRILL (test only): Daily inbox report missing — 2026-12-05', body: '[missing 2026-12-05]', labels: ['inbox-report-alarm-drill'] }] });

console.log(`\n${fails === 0 ? 'ALL PASS' : `FAILURES: ${fails}`}`);
process.exit(fails === 0 ? 0 : 1);
