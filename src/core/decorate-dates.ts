import { tzlib_get_offset, tzlib_get_timezones } from 'timezones-ical-library';
import { translate_via_time_zone, format_datetime, map_special_time_zones } from './dates';
import { decodeHTMLStrict } from 'entities/decode';
import { description_html, htmlBreak, rewrite_html_elements, secure_content } from './text';
import { generate_uuid, apply_transformation } from './pure-util';
import { decorate_data_rrule, decorate_data_recurring_events } from './decorate-recurrence';
import type { ATCBConfig, ATCBInputConfig, ATCBDateEntry } from '../types';

// optimize date and time information
function decorate_data_dates(data: ATCBConfig | ATCBInputConfig): ATCBConfig {
  // if there is no dates array, we create one with the name of the event (will be filled further afterwards)
  if (!data.dates || !Array.isArray(data.dates)) {
    data.dates = [{ name: data.name }];
  }
  let cfg = data as ATCBConfig;
  if (cfg.recurrence) cfg = decorate_data_rrule(cfg);
  // process each date entry and decorate it
  for (let i = 0; i < cfg.dates!.length; i++) {
    cfg = move_root_values_into_dates(cfg, i);
    cfg = dates_cleanup(cfg, i);
    cfg = generate_unique_uid(cfg, i);
    cfg = transform_strings(cfg, i);
    cfg = replace_custom_variables(cfg, i);
    cfg = decorate_data_description(cfg, i);
    cfg = set_online_event_flag(cfg, i);
  }
  // the root date values have been moved into the dates entries at this point (except
  // "name", which doubles as the series title) - drop the root copies so the dates array
  // is the single source of truth from here on
  const movedRootProperties = ['description', 'startDate', 'startTime', 'endDate', 'endTime', 'timeZone', 'useUserTZ', 'location', 'status', 'sequence', 'availability', 'organizer', 'attendee', 'icsCreated', 'icsUpdated'];
  movedRootProperties.forEach((prop) => {
    delete cfg[`${prop}`];
  });
  // check for past events
  cfg = decorate_data_button_status_handling(cfg);
  // calculate current time
  const now = new Date();
  // set icsCreated/icsUpdated defaults per date entry (root values already moved into
  // the entries at this point; entries without any value get the generation timestamp)
  for (const dateEntry of cfg.dates!) {
    if (!dateEntry.icsCreated || dateEntry.icsCreated === '') {
      dateEntry.icsCreated = format_datetime(now, 'clean', true);
    }
    if (!dateEntry.icsUpdated || dateEntry.icsUpdated === '') {
      dateEntry.icsUpdated = format_datetime(now, 'clean', true);
    }
  }
  // last but not least, we sort any subEvent by start date ascending
  if (cfg.dates!.length > 1) {
    cfg.dates!.sort((a, b) => (a.timestamp as number) - (b.timestamp as number));
  }
  return cfg;
}

// override the dates information with values on the root level
function move_root_values_into_dates(data: ATCBConfig, i: number): ATCBConfig {
  const dateEntry = data.dates![`${i}`]!;
  const properties = [
    'description',
    'startDate',
    'startTime',
    'endDate',
    'endTime',
    'timeZone',
    'useUserTZ',
    'location',
    'status',
    'sequence',
    'availability',
    'organizer',
    'attendee',
    'icsReminder',
    'icsUrl',
    'icsCategories',
    'icsClass',
    'icsPriority',
    'icsGeo',
    'icsAttach',
    'icsCreated',
    'icsUpdated',
  ];
  // do it for name only if data.dates is not >1 as in this case, name would be used for the event series title
  if (data.dates!.length === 1) {
    properties.unshift('name');
  }
  properties.forEach((prop) => {
    // only override if value is given on root level (mind sequence, where 0 is a valid value)
    if ((data[`${prop}`] && data[`${prop}`] !== '') || (prop === 'sequence' && data[`${prop}`] === 0)) {
      dateEntry[`${prop}`] = data[`${prop}`];
    }
  });
  // (the root copies get deleted after all date entries were processed - see decorate_data_dates)
  return data;
}

// cleanup different date-time formats
function dates_cleanup(data: ATCBConfig, i: number): ATCBConfig {
  const dateEntry = data.dates![`${i}`]!;
  if (i === 0 && data.recurrence) {
    // Normalize once. Reapplying root fields after rebasing would convert visitor times twice.
    normalize_date_values(dateEntry);
    const { startDate, startTime, timeZone, useUserTZ } = dateEntry;
    const source = useUserTZ && startDate && startTime && timeZone && timeZone !== 'currentBrowser' ? { date: startDate, time: startTime, zone: timeZone } : undefined;
    apply_date_time_zone(dateEntry);
    decorate_data_recurring_events(data, source);
    if (data.recurrence) dateEntry.recurrence = data.recurrence;
  } else {
    date_cleanup(dateEntry);
  }
  // calculating more special meta information
  dateEntry.timestamp = date_specials_calculation('timestamp', dateEntry.startDate, dateEntry.startTime, dateEntry.timeZone);
  dateEntry.overdue = date_specials_calculation('overdue', dateEntry.endDate, dateEntry.endTime, dateEntry.timeZone) as boolean;
  return data;
}

// generate unique UID for date entry
function generate_unique_uid(data: ATCBConfig, i: number): ATCBConfig {
  const dateEntry = data.dates![`${i}`]!;
  if (!dateEntry.uid) {
    if (i === 0 && data.uid && data.uid !== '') {
      // first entry gets the base UID
      dateEntry.uid = data.uid;
    } else if (data.uid && data.uid !== '') {
      // subsequent entries get incremented UID
      dateEntry.uid = `${data.uid}-${i + 1}`;
    } else {
      // no global UID, generate new one
      dateEntry.uid = generate_uuid();
    }
  }
  return data;
}

// transform strings
function transform_strings(data: ATCBConfig, i: number): ATCBConfig {
  const dateEntry = data.dates![`${i}`]!;
  // status and icsClass are normalized to the official lowercase form (input is case-insensitive)
  // (the ics generator uppercases them again for the RFC-canonical file output)
  dateEntry.status = apply_transformation(dateEntry.status, 'lower') as string | undefined;
  dateEntry.availability = apply_transformation(dateEntry.availability, 'lower');
  dateEntry.icsClass = apply_transformation(dateEntry.icsClass, 'lower') as string | undefined;
  return data;
}

// clean up the description and create copies for different formats
function decorate_data_description(data: ATCBConfig, i: number): ATCBConfig {
  let description = data.dates![`${i}`]!.description;
  if (description) {
    // Legacy raw breaks remain supported; other raw tags stay literal text.
    description = description.replace(htmlBreak, '[br]');
    // store a clean description copy without the URL magic for Yahoo, MS Teams, ...
    const descriptionHtmlFree = decodeHTMLStrict(rewrite_html_elements(description, true, false, true));
    // ... and iCal
    const descriptionHtmlFreeICal = decodeHTMLStrict(rewrite_html_elements(description, true, true, true));
    // ...and transform pseudo elements for the regular one
    description = description_html(description);
    data.dates![`${i}`] = { ...data.dates![`${i}`], description, descriptionHtmlFree, descriptionHtmlFreeICal };
  } else {
    data.dates![`${i}`]!.descriptionHtmlFree = data.dates![`${i}`]!.descriptionHtmlFreeICal = data.dates![`${i}`]!.description = '';
  }
  return data;
}

// set online event flag based on location URL
function set_online_event_flag(data: ATCBConfig, i: number): ATCBConfig {
  const dateEntry = data.dates![`${i}`]!;
  if (dateEntry.location && (dateEntry.location as string).startsWith('http')) {
    dateEntry.onlineEvent = true;
  } else {
    dateEntry.onlineEvent = false;
  }
  return data;
}

// replace custom variable placeholders in name and location
function replace_custom_variables(data: ATCBConfig, i: number): ATCBConfig {
  if (!data.customVar) return data;
  const dateEntry = data.dates![`${i}`]!;
  for (const key in data.customVar) {
    const value = data.customVar[`${key}`];
    const cleanValue = secure_content(String(value), false);
    dateEntry.name = replace_placeholder(dateEntry.name, key, cleanValue);
    dateEntry.location = replace_placeholder(dateEntry.location, key, cleanValue);
    dateEntry.description = replace_placeholder(dateEntry.description as string | undefined, key, value);
  }
  return data;
}

// replace placeholder in text with value
function replace_placeholder(text: string | undefined, key: string, value: unknown): string | undefined {
  const placeholder = '%%' + key.replace(/[^\w\-.]/g, '') + '%%';
  if (!text) return text;
  // eslint-disable-next-line security/detect-non-literal-regexp
  return text.replace(new RegExp(placeholder, 'gi'), () => String(value));
}

// CALCULATE AND CLEAN UP THE ACTUAL DATES
function date_cleanup(dateTimeData: ATCBDateEntry): ATCBDateEntry {
  return apply_date_time_zone(normalize_date_values(dateTimeData));
}

function normalize_date_values(dateTimeData: ATCBDateEntry): ATCBDateEntry {
  // Utility function to validate date format
  function isValidDateFormat(dateStr: unknown): boolean {
    return /^\d\d\d\d-\d\d-\d\d(?:T\d\d:\d\d)?(?::\d\d)?(?:.\d\d\d)?Z?(?:\+(?:\d|\d\d|\d\d\d|\d\d\d\d))?$/i.test(dateStr as string);
  }
  // Utility function to validate 'today' format
  function isValidTodayFormat(dateStr: unknown): boolean {
    return /^today(?:\+(?:\d|\d\d|\d\d\d|\d\d\d\d))?$/i.test(dateStr as string);
  }
  const endDateWasProvided = !!dateTimeData.endDate;
  const endTimeWasProvided = !!dateTimeData.endTime || (endDateWasProvided && /T\d\d:\d\d/.test(dateTimeData.endDate!));
  // set endDate = startDate, if not provided
  if (!endDateWasProvided) {
    dateTimeData.endDate = dateTimeData.startDate;
  }
  // parse date+time format (unofficial alternatives to the main implementation); also calculate any dynamic dates
  const endpoints = ['start', 'end'];
  endpoints.forEach(function (point) {
    const dateStr = dateTimeData[`${point}Date`] as string;
    // validate first (we set some text instead, so the later validation picks it up as an error)
    if (!isValidDateFormat(dateStr) && !isValidTodayFormat(dateStr)) {
      dateTimeData[`${point}Date`] = 'badly-formed';
    } else {
      // dynamic date replacement (if dateStr includes a + or is today format)
      if (/\+/.test(dateStr) || isValidTodayFormat(dateStr)) {
        const timeZone = dateTimeData.timeZone === 'currentBrowser' || dateTimeData.useUserTZ ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'GMT' : map_special_time_zones(dateTimeData.timeZone || 'GMT');
        dateTimeData[`${point}Date`] = date_calculation(dateStr, timeZone);
      }
      // second, if valid, clean up
      if (dateTimeData[`${point}Date`]) {
        // identify a possible time information within the date string
        const tmpSplitStartDate = (dateTimeData[`${point}Date`] as string).split('T');
        if (tmpSplitStartDate[1]) {
          dateTimeData[`${point}Date`] = tmpSplitStartDate[0];
          dateTimeData[`${point}Time`] = tmpSplitStartDate[1];
        }
      }
      // remove any seconds and more from time information
      if (dateTimeData[`${point}Time`] && (dateTimeData[`${point}Time`] as string).length > 5) {
        dateTimeData[`${point}Time`] = (dateTimeData[`${point}Time`] as string).substring(0, 5);
      }
    }
  });
  // A timed event without an explicit end time defaults to one hour on the same
  // day. For a multi-day event, keep the configured date span and use the same
  // wall-clock time on the end date.
  if (dateTimeData.startTime && !endTimeWasProvided && /^\d\d:\d\d$/.test(dateTimeData.startTime)) {
    if (dateTimeData.endDate !== dateTimeData.startDate) {
      dateTimeData.endTime = dateTimeData.startTime;
    } else {
      const [startHour, startMinute] = dateTimeData.startTime.split(':').map(Number);
      const endMinutes = startHour! * 60 + startMinute! + 60;
      dateTimeData.endTime = `${String(Math.floor((endMinutes % 1440) / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}`;
      if (endMinutes >= 1440) {
        dateTimeData.endDate = date_calculation(`${dateTimeData.startDate}+1`, 'GMT') || dateTimeData.endDate;
      }
    }
  }
  return dateTimeData;
}

function apply_date_time_zone(dateTimeData: ATCBDateEntry): ATCBDateEntry {
  // update time zone, if special case set to go for the user's browser
  if (dateTimeData.timeZone === 'currentBrowser' || dateTimeData.useUserTZ) {
    let browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'GMT';
    const validTimeZones = tzlib_get_timezones() as string[];
    if (!validTimeZones.includes(browserTimezone)) {
      browserTimezone = map_special_time_zones(browserTimezone); // manual mapping of special cases
      if (!validTimeZones.includes(browserTimezone)) browserTimezone = 'GMT';
    }
    // for the useUserTZ, we also recalculate the start and end date (and time) to the user's time zone based on the given time zone
    if (dateTimeData.useUserTZ && dateTimeData.startTime && dateTimeData.startTime !== '' && dateTimeData.endTime && dateTimeData.endTime !== '') {
      const newStartDateTime = translate_via_time_zone(dateTimeData.startDate!, dateTimeData.startTime, dateTimeData.timeZone!, browserTimezone);
      const newEndDateTime = translate_via_time_zone(dateTimeData.endDate!, dateTimeData.endTime, dateTimeData.timeZone!, browserTimezone);
      dateTimeData.startDate = newStartDateTime[0];
      dateTimeData.startTime = newStartDateTime[1];
      dateTimeData.endDate = newEndDateTime[0];
      dateTimeData.endTime = newEndDateTime[1];
    }
    // in both cases, the time zone is set to the user's time zone
    dateTimeData.timeZone = browserTimezone;
  }
  dateTimeData.timeZoneDisplay = dateTimeData.timeZone;
  dateTimeData.timeZone = map_special_time_zones(dateTimeData.timeZone!);
  return dateTimeData;
}

function date_specials_calculation(type: string, dateString: string | undefined, timeString: string | undefined | null = null, timeZone: string | undefined): number | boolean {
  try {
    const tmpDate = (function () {
      if (timeString) {
        const offsetEnd = tzlib_get_offset(timeZone as string, dateString as string, timeString);
        return new Date(dateString + ' ' + timeString + ':00 GMT' + offsetEnd);
      }
      return new Date(dateString as string);
    })();
    if (type === 'timestamp') {
      // create timestamps (for sorting and rrule calculations)
      return tmpDate.getTime();
    }
    // determine whether a date is overdue or not
    if (!timeString) {
      tmpDate.setDate(tmpDate.getDate() + 1);
    }
    const currentUtcDate = new Date().toISOString();
    return tmpDate.getTime() < new Date(currentUtcDate).getTime();
  } catch {
    // we will catch the detailed problem on validation at the next step
    return false;
  }
}

function date_calculation(dateString: string, timeZone: string): string | false {
  // Replace "today" with the current calendar date in the event's effective
  // time zone. The same instant can belong to different dates across zones.
  if (/today/i.test(dateString)) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((entry) => entry.type === type)?.value || '';
      dateString = dateString.replace(/today/gi, `${part('year')}-${part('month')}-${part('day')}`);
    } catch {
      return false;
    }
  }
  // check for any dynamic additions and adjust
  const dateStringParts = dateString.split('+');
  const dateParts = dateStringParts[0]!.split('-');
  const newDate = new Date(Date.UTC(dateParts[0] as unknown as number, (dateParts[1] as unknown as number) - 1, dateParts[2]!.substring(0, 2) as unknown as number));
  if (dateStringParts[1] && (dateStringParts[1] as unknown as number) > 0) {
    newDate.setDate(newDate.getDate() + parseInt(dateStringParts[1]));
  }
  try {
    return newDate.toISOString().replace(/T(\d{2}:\d{2}:\d{2}\.\d{3})Z/g, '');
  } catch {
    // we will catch the detailed problem on validation at the next step
    return false;
  }
}

// Adjust for past events
function decorate_data_button_status_handling(data: ATCBConfig): ATCBConfig {
  // first, check for how we should handle the behavior on overdue events
  if (!data.pastDateHandling || (data.pastDateHandling !== 'disable' && data.pastDateHandling !== 'hide')) {
    data.pastDateHandling = 'none';
  }
  data.allOverdue = (function () {
    for (let i = 0; i < data.dates!.length; i++) {
      if (!data.dates![`${i}`]!.overdue) {
        // we return false if at least one event is not overdue
        return false;
      }
    }
    // in other cases, all dates would be overdue and therefore also the overall event
    return true;
  })();
  if (data.allOverdue) {
    if (data.pastDateHandling === 'disable') {
      data.disabled = true;
    } else if (data.pastDateHandling === 'hide') {
      data.hidden = true;
    }
  } else {
    // if there are >1 dates, we drop those that are overdue, if the handling is set to hide
    if (data.pastDateHandling === 'hide' && data.dates!.length > 1) {
      const filteredDates: ATCBDateEntry[] = [];
      for (let i = 0; i < data.dates!.length; i++) {
        if (!data.dates![`${i}`]!.overdue) {
          filteredDates.push(data.dates![`${i}`]!);
        }
      }
      data.dates = filteredDates;
    }
  }
  // second, check whether all dates are status "cancelled"
  data.allCancelled = (function () {
    for (let i = 0; i < data.dates!.length; i++) {
      if (!data.dates![`${i}`]!.status || data.dates![`${i}`]!.status !== 'cancelled') {
        return false;
      }
    }
    return true;
  })();
  // third, block interaction if disabled or hidden
  if (data.disabled || data.hidden) {
    data.blockInteraction = true;
  }
  return data;
}

export {
  decorate_data_dates,
  move_root_values_into_dates,
  dates_cleanup,
  generate_unique_uid,
  transform_strings,
  decorate_data_description,
  set_online_event_flag,
  replace_custom_variables,
  replace_placeholder,
  date_cleanup,
  date_specials_calculation,
  date_calculation,
  decorate_data_button_status_handling,
};
