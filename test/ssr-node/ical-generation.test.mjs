import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundled = await build({
  stdin: {
    contents: "export { decorate_data } from './src/core/decorate.ts'; export { validate } from './src/core/validate.ts'; export { generate_ical, determine_ical_filename } from './src/generators/ical.ts'; export { atcb_action } from './src/action/index.ts';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { decorate_data, validate, generate_ical, determine_ical_filename, atcb_action } = await import('data:text/javascript,' + encodeURIComponent(bundled.outputFiles[0].text));

async function calendar(extra = {}) {
  const data = await decorate_data({ name: 'Weekly sync', startDate: '2030-05-20', startTime: '10:15', endTime: '11:00', timeZone: 'Etc/GMT+5', options: ['ical'], recurrence: 'RRULE:FREQ=WEEKLY;COUNT=3', icsExdate: '2030-05-27', ...extra });
  await validate(data);
  return generate_ical(null, data, 'ical', 'all', false, true).content.replace(/\r\n /g, '').split('\r\n');
}

// Test EXDATE independently of the property parameter bug.
test('UTC-routed exclusions use the same converted instant as recurrence starts', async () => {
  const lines = await calendar();
  assert.equal(lines.find((line) => line.startsWith('EXDATE')).split(':')[1], '20300527T151500Z');
});

test('UTC DATE-TIME properties omit TZID and unnecessary VTIMEZONE blocks', async () => {
  const lines = await calendar();
  assert.ok(lines.includes('DTSTART:20300520T151500Z'));
  assert.ok(lines.includes('DTEND:20300520T160000Z'));
  assert.ok(lines.includes('EXDATE:20300527T151500Z'));
  assert.ok(!lines.includes('BEGIN:VTIMEZONE'));
});

test('sub-event filenames increment numeric and string indices before concatenation', () => {
  for (const config of [{}, { iCalFileName: 'meeting' }, { icsFile: 'https://example.com/meeting.ics' }]) {
    const base = config.iCalFileName || (config.icsFile ? 'meeting' : 'event');
    for (const index of [1, '1', 2, '2', 10, '10']) {
      assert.equal(determine_ical_filename(config, index), `${base}-${Number(index) + 1}`);
    }
    for (const index of ['all', 0, '0']) assert.equal(determine_ical_filename(config, index), base);
  }
});

for (const [timeZone, startTime, endTime, expectedStart, expectedEnd, expectedExdates] of [
  ['Etc/GMT+5', '23:15', '23:45', '20300521T041500Z', '20300521T044500Z', '20300528T041500Z,20300604T041500Z'],
  ['Etc/GMT-14', '00:15', '01:00', '20300519T101500Z', '20300519T110000Z', '20300526T101500Z,20300602T101500Z'],
  ['UTC', '10:15', '11:00', '20300520T101500Z', '20300520T110000Z', '20300527T101500Z,20300603T101500Z'],
  ['Zulu', '10:15', '11:00', '20300520T101500Z', '20300520T110000Z', '20300527T101500Z,20300603T101500Z'],
]) {
  test(`UTC routing preserves offset and date rollover for ${timeZone}`, async () => {
    const lines = await calendar({ timeZone, startTime, endTime, icsExdate: ['2030-05-27', '2030-06-03'] });
    assert.ok(lines.includes('DTSTART:' + expectedStart));
    assert.ok(lines.includes('DTEND:' + expectedEnd));
    assert.ok(lines.includes('EXDATE:' + expectedExdates));
    assert.ok(!lines.includes('BEGIN:VTIMEZONE'));
  });
}

test('named zones retain local times and matching TZID for exclusions', async () => {
  const lines = await calendar({ timeZone: 'America/New_York' });
  assert.ok(lines.includes('DTSTART;TZID=America/New_York:20300520T101500'));
  assert.ok(lines.includes('DTEND;TZID=America/New_York:20300520T110000'));
  assert.ok(lines.includes('EXDATE;TZID=America/New_York:20300527T101500'));
  assert.ok(lines.includes('BEGIN:VTIMEZONE'));
});

test('all-day exclusions remain DATE values without offset conversion', async () => {
  const lines = await calendar({ startTime: '', endTime: '' });
  assert.ok(lines.includes('DTSTART;VALUE=DATE:20300520'));
  assert.ok(lines.includes('DTEND;VALUE=DATE:20300521'));
  assert.ok(lines.includes('EXDATE;VALUE=DATE:20300527'));
  assert.ok(!lines.includes('BEGIN:VTIMEZONE'));
});

test('recurring all-day ICS retains its inclusive span before and after DST rebasing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-11-03T12:00:00Z') });
  const config = { startDate: '2027-11-04', endDate: '2027-11-06', startTime: '', endTime: '', timeZone: 'America/New_York', icsExdate: '2027-11-18' };
  const range = async (extra) => (await calendar({ ...config, ...extra })).filter((line) => /^(?:DTSTART|DTEND|RRULE|EXDATE)[:;]/.test(line));
  await t.test('original occurrence and nonrecurring control', async () => {
    assert.deepEqual(await range(), ['DTSTART;VALUE=DATE:20271104', 'DTEND;VALUE=DATE:20271107', 'RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE;VALUE=DATE:20271118']);
    assert.deepEqual(await range({ recurrence: undefined, icsExdate: undefined }), ['DTSTART;VALUE=DATE:20271104', 'DTEND;VALUE=DATE:20271107']);
  });
  t.mock.timers.setTime(Date.parse('2027-11-08T12:00:00Z'));
  await t.test('next occurrence after DST ends', async () => {
    assert.deepEqual(await range(), ['DTSTART;VALUE=DATE:20271111', 'DTEND;VALUE=DATE:20271114', 'RRULE:FREQ=WEEKLY;COUNT=2', 'EXDATE;VALUE=DATE:20271118']);
  });
});

test('floating times retain no TZID or UTC suffix', () => {
  const content = generate_ical(null, { dates: [{ name: 'Floating', startDate: '2030-05-20', endDate: '2030-05-20', startTime: '10:15', endTime: '11:00', timeZone: '' }], recurrence: 'RRULE:FREQ=WEEKLY;COUNT=3', icsExdate: '2030-05-27' }, 'ical', 'all', false, true).content;
  assert.ok(content.includes('DTSTART:20300520T101500\r\n'));
  assert.ok(content.includes('EXDATE:20300527T101500\r\n'));
});

test('makeup date keeps the original weekly ICS series after the displayed event rebases', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-11-08T12:00:00Z') });
  const config = {
    startDate: '2027-11-04',
    timeZone: 'America/New_York',
    icsRdate: '2027-11-13',
    icsExdate: '2027-11-11',
  };
  const lines = await calendar(config);
  assert.ok(lines.includes('RDATE;TZID=America/New_York:20271113T101500'));
  assert.ok(lines.includes('DTSTART;TZID=America/New_York:20271104T101500'));
  assert.ok(lines.includes('RRULE:FREQ=WEEKLY;COUNT=3'));
  assert.ok(lines.includes('EXDATE;TZID=America/New_York:20271111T101500'));
  t.mock.timers.setTime(Date.parse('2027-11-19T12:00:00Z'));
  const afterRule = await calendar({ ...config, icsRdate: '2027-11-20' });
  assert.ok(afterRule.includes('RRULE:FREQ=WEEKLY;COUNT=3'));
  assert.ok(afterRule.includes('RDATE;TZID=America/New_York:20271120T101500'));
});

test('all-day makeup dates keep one inclusive recurrence bound after rebasing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-11-08T12:00:00Z') });
  const config = { startDate: '2027-11-04', endDate: '2027-11-06', startTime: '', endTime: '', timeZone: 'America/New_York', icsExdate: undefined, icsRdate: '2027-11-13' };
  const prefix = 'RRULE:FREQ=WEEKLY;WKST=MO;INTERVAL=1;';
  for (const [extra, expectedRule] of [
    [{ recurrence: 'weekly', recurrence_until: '2027-11-18' }, prefix + 'UNTIL=20271118'],
    [{ recurrence: 'weekly', recurrence_until: '2027-11-18', recurrence_count: 2 }, prefix + 'COUNT=2'],
    [{ recurrence: 'weekly', recurrence_until: '20271118T235959Z', recurrence_count: 4 }, prefix + 'UNTIL=20271118'],
    [{ recurrence: 'RRULE:FREQ=WEEKLY;UNTIL=20271118' }, 'RRULE:FREQ=WEEKLY;UNTIL=20271118'],
  ]) {
    const lines = (await calendar({ ...config, ...extra })).filter((line) => /^(?:DTSTART;VALUE=DATE:|DTEND;VALUE=DATE:|RRULE:FREQ=WEEKLY|RDATE;VALUE=DATE:)/.test(line));
    assert.deepEqual(lines, ['DTSTART;VALUE=DATE:20271104', 'DTEND;VALUE=DATE:20271107', expectedRule, 'RDATE;VALUE=DATE:20271113']);
  }
});

test('biweekly makeup dates respect the configured week boundary when choosing the earlier limit', async () => {
  const config = { startDate: '2030-05-22', startTime: '', endTime: '', recurrence: 'weekly', recurrence_interval: 2, recurrence_byDay: 'MO,WE', recurrence_count: 2, recurrence_until: '2030-05-27', icsRdate: '2030-05-25', icsExdate: undefined };
  // Wednesday May 22 and Monday May 27 fall in different Monday-based weeks.
  const monday = await calendar(config);
  assert.ok(monday.includes('RRULE:FREQ=WEEKLY;WKST=MO;INTERVAL=2;UNTIL=20300527;BYDAY=MO,WE'));
  assert.ok(monday.includes('RDATE;VALUE=DATE:20300525'));
  const wednesday = await calendar({ ...config, recurrence_weekstart: 'WE' });
  assert.ok(wednesday.includes('RRULE:FREQ=WEEKLY;WKST=WE;INTERVAL=2;COUNT=2;BYDAY=MO,WE'));
});

test('rebased Google links and regular ICS files emit one count for the earlier limit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2030-05-23T12:00:00Z') });
  const config = { name: 'Weekly', startDate: '2030-05-22', recurrence: 'weekly', recurrence_count: 7, recurrence_until: '2030-06-05', sink: true };
  const rule = 'RRULE:FREQ=WEEKLY;WKST=MO;INTERVAL=1;COUNT=2';
  const ics = await atcb_action({ ...config, options: ['iCal'] });
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20300529\r\n'));
  assert.ok(ics.includes(rule + '\r\n'));
  const google = await atcb_action({ ...config, options: ['Google'], icsRdate: '2030-05-25' });
  assert.equal(new URL(google).searchParams.get('recur'), rule);
});

test('useUserTZ converts additions and exclusions from the original clock across midnight', async (t) => {
  t.mock.method(Intl.DateTimeFormat.prototype, 'resolvedOptions', () => ({ timeZone: 'Asia/Tokyo' }));
  const config = { startDate: '2027-11-04', startTime: '21:00', endTime: '22:00', timeZone: 'UTC', useUserTZ: true, icsRdate: '2027-11-13', icsExdate: '2027-11-11' };
  const lines = await calendar(config);
  assert.ok(lines.includes('DTSTART;TZID=Asia/Tokyo:20271105T060000'));
  assert.ok(lines.includes('EXDATE;TZID=Asia/Tokyo:20271112T060000'));
  assert.ok(lines.includes('RDATE;TZID=Asia/Tokyo:20271114T060000'));
  const google = await atcb_action({ ...config, name: 'Weekly', options: ['Google'], recurrence: 'weekly', sink: true });
  assert.match(new URL(google).searchParams.get('dates'), /T060000\/\d{8}T070000$/);
  const allDay = await calendar({ ...config, startTime: '', endTime: '' });
  assert.ok(allDay.includes('RDATE;VALUE=DATE:20271113'));
  assert.ok(allDay.includes('EXDATE;VALUE=DATE:20271111'));
});

test('useUserTZ converts each extra date with its own offset across DST', async (t) => {
  t.mock.method(Intl.DateTimeFormat.prototype, 'resolvedOptions', () => ({ timeZone: 'UTC' }));
  const lines = await calendar({ startDate: '2027-11-04T19:30', startTime: '', endTime: '20:00', timeZone: 'America/New_York', useUserTZ: true, icsRdate: ['2027-11-06', '2027-11-11', '2027-11-13'], icsExdate: '2027-11-11' });
  assert.ok(lines.includes('DTSTART:20271104T233000Z'));
  assert.ok(lines.includes('EXDATE:20271111T233000Z'));
  assert.ok(lines.includes('RDATE:20271106T233000Z,20271114T003000Z'));
});

test('timed makeup dates compare the UTC bound against the local weekly start', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-11-08T12:00:00Z') });
  const config = { startDate: '2027-11-04', timeZone: 'America/New_York', icsRdate: '2027-11-13', icsExdate: undefined, recurrence: 'weekly', recurrence_count: 2 };
  const rule = async (until) => (await calendar({ ...config, recurrence_until: until })).find((line) => line.startsWith('RRULE:FREQ=WEEKLY'));
  assert.equal(await rule('20271111T151459Z'), 'RRULE:FREQ=WEEKLY;WKST=MO;INTERVAL=1;UNTIL=20271111T151459Z');
  assert.equal(await rule('20271111T151500Z'), 'RRULE:FREQ=WEEKLY;WKST=MO;INTERVAL=1;COUNT=2');
});

test('simplified ICS rules with makeup dates reject impossible UNTIL dates and times', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-11-08T12:00:00Z') });
  const config = { startDate: '2027-11-04', endDate: '2027-11-06', timeZone: 'America/New_York', icsRdate: '2027-11-13', icsExdate: undefined, recurrence: 'weekly' };
  for (const until of ['2027-11-31', '2027-02-29', '2027-13-01']) {
    await t.test(`all-day ${until}`, async () => {
      await assert.rejects(calendar({ ...config, startTime: '', endTime: '', recurrence_until: until }), /recurrence-until must be a valid UTC date and time/);
    });
  }
  for (const until of ['20271118T256000Z', '20271118T240000Z', '20271118T126000Z', '20271118T101561Z', '20271118T151500Z;COUNT=3']) {
    await t.test(`timed ${until}`, async () => {
      await assert.rejects(calendar({ ...config, recurrence_until: until }), /recurrence-until must be a valid UTC date and time/);
    });
  }
});

test('simplified ICS rules with makeup dates require positive decimal counts and intervals', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-11-08T12:00:00Z') });
  const config = { name: 'Weekly sync', options: ['iCal'], sink: true, startDate: '2027-11-04', endDate: '2027-11-06', timeZone: 'America/New_York', icsRdate: '2027-11-13', recurrence: 'weekly' };
  for (const [label, extra, error] of [
    ['exponent COUNT', { recurrence_count: '2e1' }, /recurrence-count must be a positive decimal integer/],
    ['exponent COUNT with UNTIL', { recurrence_count: '2e1', recurrence_until: '2027-11-18' }, /recurrence-count must be a positive decimal integer/],
    ['exponent INTERVAL', { recurrence_interval: '2e1' }, /recurrence-interval must be a positive decimal integer/],
    ['out-of-range COUNT', { recurrence_count: 2147483648 }, /recurrence-count must be a positive decimal integer/],
  ]) {
    await t.test(label, async () => {
      await assert.rejects(atcb_action({ ...config, ...extra }), error);
    });
  }
  const rule = async (extra) => (await atcb_action({ ...config, ...extra })).split('\r\n').find((line) => line.startsWith('RRULE:'));
  assert.equal(await rule({ recurrence_count: '2', recurrence_interval: '2' }), 'RRULE:FREQ=WEEKLY;WKST=MO;INTERVAL=2;COUNT=2');
  assert.equal(await rule({ recurrence_count: '20', recurrence_until: '2027-11-18' }), 'RRULE:FREQ=WEEKLY;WKST=MO;INTERVAL=1;UNTIL=20271118');
  assert.equal(await rule({ icsRdate: undefined, recurrence_count: '2e1' }), undefined);
});

test('very long ICS rules with makeup dates do not guess which of two limits wins', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-11-03T12:00:00Z') });
  const config = { startDate: '2027-11-04', startTime: '', endTime: '', timeZone: 'UTC', icsRdate: '2027-11-13', icsExdate: undefined, recurrence: 'weekly', recurrence_until: '2228-11-18' };
  await assert.rejects(calendar({ ...config, recurrence_count: 10002 }), /specify just one limit/);
  assert.ok((await calendar(config)).includes('RRULE:FREQ=WEEKLY;WKST=MO;INTERVAL=1;UNTIL=22281118'));
});

test('all-day additions deduplicate and coexist with RRULE and EXDATE', async () => {
  const lines = await calendar({ startTime: '', endTime: '', icsRdate: ['2030-05-25,2030-05-27', '2030-05-25', '2030-06-03'], icsExdate: '2030-05-27' });
  assert.ok(lines.includes('RRULE:FREQ=WEEKLY;COUNT=3'));
  assert.ok(lines.includes('RDATE;VALUE=DATE:20300525,20300527,20300603'));
  assert.ok(lines.includes('EXDATE;VALUE=DATE:20300527'));
  // RFC 5545 recurrence set: union with the three weekly starts, then subtract EXDATE.
  const values = (property) =>
    lines
      .find((line) => line.startsWith(property + ';'))
      .split(':')[1]
      .split(',');
  const occurrences = [...new Set(['20300520', '20300527', '20300603', ...values('RDATE')])].filter((date) => !values('EXDATE').includes(date));
  assert.deepEqual(occurrences.sort(), ['20300520', '20300525', '20300603']);
});

test('UTC-routed additions use the inherited time with date rollover', async () => {
  const lines = await calendar({ startTime: '23:15', endTime: '23:45', icsRdate: '2030-05-25' });
  assert.ok(lines.includes('RDATE:20300526T041500Z'));
  assert.ok(!lines.includes('BEGIN:VTIMEZONE'));
});

test('RDATE rejects invalid dates, rules without recurrence, and nested entries', async () => {
  for (const date of ['2030-02-29', '2030-05-25T10:15:00Z', '2030-05-25/2030-05-26', '2030-05-25\r\nSUMMARY:extra']) {
    await assert.rejects(calendar({ icsRdate: date }), /icsRdate entries.*YYYY-MM-DD/);
  }
  await assert.rejects(calendar({ icsRdate: '2030-05-25', recurrence: undefined, icsExdate: undefined }), /icsRdate requires/);
  await assert.rejects(calendar({ dates: [{ name: 'Weekly sync', startDate: '2030-05-20', icsRdate: '2030-05-25' }] }), /icsRdate.*top level/);
});
