import { tzlib_get_ical_block } from 'timezones-ical-library';
import { atcbVersion, isIOS, isAndroid, isSafari, isWebView, isProblematicWebView, defaultTarget } from '../core/globals';
import { generate_time, format_datetime, formatOriginalIcsRule, translate_via_time_zone } from '../core/dates';
import { originalIcsSeries } from '../core/decorate-recurrence';
import { ics_option_list, is_ics_calendar_date } from '../core/pure-util';
import { escape_html, secure_url, rewrite_ical_text, format_ical_lines } from '../core/text';
import { save_file, copy_to_clipboard } from '../core/util';
import { resultChannel } from '../core/globals';
import { create_modal } from '../ui/generate';
import { translate_hook, translate_html, translate_text } from '../i18n/index';
import type { ATCBConfig } from '../types';

type ATCBIcsAction = {
  kind: 'dynamic' | 'static' | 'proxy' | 'assistance';
  href: string;
  filename: string;
  target: string;
  content?: string;
};

// FUNCTION TO OPEN THE URL
function open_cal_url(data: ATCBConfig, type: string, url = '', subscribe = false, subEvent: 'all' | number | string | null = null, target = ''): void {
  if (target === '') {
    target = defaultTarget;
  }
  if (data.proxy && data.proKey && data.proKey !== '') {
    url = proxy_url(data, type, subEvent, subscribe);
  }
  if (secure_url(url)) {
    if (resultChannel.active()) {
      resultChannel.push(url);
      return;
    }
    const newTab = window.open(url, target);
    if (newTab) {
      newTab.focus();
    }
  }
}

function proxy_url(data: ATCBConfig, type: string, subEvent: 'all' | number | string | null = null, subscribe = false): string {
  const urlType = subscribe ? 's' : 'o';
  const parts: string[] = [];
  if (data.dates![0]!.attendee && data.dates![0]!.attendee !== '') parts.push('attendee=' + encodeURIComponent(data.dates![0]!.attendee));
  if (data.customVar && typeof data.customVar === 'object' && Object.keys(data.customVar).length > 0) parts.push('customvar=' + encodeURIComponent(JSON.stringify(data.customVar)));
  if (data.dates && data.dates.length > 1 && subEvent !== null && subEvent !== 'all') parts.push('sub-event=' + encodeURIComponent(String(subEvent)));
  const query = parts.length > 0 ? '?' + parts.join('&') : '';
  const host = data.domain ? data.domain : data.dev ? 'dev.caldn.net' : 'caldn.net';
  // A custom domain is a DNS authority, not a URL or a path. Reject URL syntax
  // rather than letting userinfo, ports or delimiters change the destination.
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 2 || !labels.every((label) => label.length > 0 && label.length <= 63 && /^[a-z0-9-]+$/i.test(label) && !label.startsWith('-') && !label.endsWith('-'))) return '';
  // Encode data in its own component; never encode the assembled URL or use
  // HTML entities, which would change the proxy's path and query semantics.
  const url = `https://${host}/${encodeURIComponent(data.proKey as string)}/${urlType}/${encodeURIComponent(type)}${query}`;
  return secure_url(url) ? url : '';
}

function static_ics_file(host: ShadowRoot | null, data: ATCBConfig, subEvent: 'all' | number): string {
  const potentialHostAttendee = (host && host.host && host.host.getAttribute('attendee')) || '';
  const potentialHostCustomVar = (host && host.host && (host.host.getAttribute('customVar') || host.host.getAttribute('custom-var'))) || '';
  if ((data.attendee && data.attendee !== '' && potentialHostAttendee !== '') || (data.customVar && (data.customVar as unknown) !== '' && potentialHostCustomVar !== '')) return '';
  const selectedEntry = subEvent === 'all' ? undefined : data.dates!.find((_entry, index) => index === subEvent);
  const file = selectedEntry?.icsFile || data.icsFile || '';
  // Recheck the configured-file contract at the shared output boundary, including
  // direct generation and the WebView/result-channel paths. Generated calendar
  // data and browser-created blob URLs do not come through this boundary.
  if (typeof file !== 'string' || (file !== '' && (!/^https:\/\//i.test(file) || !secure_url(file, false)))) {
    throw new Error('Add to Calendar Button failed: explicit ics file path not valid');
  }
  // Serialize URL delimiters as percent escapes, not HTML entities. Leave query
  // separators and existing percent escapes intact so signed URLs still work.
  return file.replace(/[<>"]/g, (character) => encodeURIComponent(character));
}

// ICAL SUBSCRIPTION
function subscribe_ical(data: ATCBConfig, fileUrl: string, type: string, host: ShadowRoot | null = null, keyboardTrigger = false): void {
  // for Chrome on iOS, we can not directly open the file, but we can show a modal with instructions
  if (isIOS() && !isSafari()) {
    ical_copy_note(host as unknown as ShadowRoot, fileUrl, data, keyboardTrigger);
    return;
  }
  open_cal_url(data, type, fileUrl, true);
}

// FUNCTION TO GENERATE THE iCAL FILE (also for apple - see above)
// See specs at: https://www.rfc-editor.org/rfc/rfc5545.html
function generate_ical(host: ShadowRoot | null, data: ATCBConfig, type: string, subEvent: 'all' | number | string = 'all', keyboardTrigger = false, resolveOnly = false): ATCBIcsAction | void {
  if (subEvent !== 'all') {
    subEvent = parseInt(subEvent as string);
  }
  // define the right filename
  const filename = determine_ical_filename(data, subEvent);
  // check for a given explicit file...
  const givenIcsFile = static_ics_file(host, data, subEvent as 'all' | number);
  // if we are in proxy mode, we can directly redirect
  if (data.proxy) {
    if (resolveOnly) return { kind: 'proxy', href: proxy_url(data, type, subEvent), filename, target: defaultTarget };
    open_cal_url(data, type, '', false, subEvent);
    return;
  }
  // else, we directly load it (not if iOS and WebView - will be catched further down - except it is explicitely bridged)
  if (givenIcsFile !== '' && ((!isIOS() && !data.fakeIOS) || !isWebView() || data.bypassWebViewCheck)) {
    if (resolveOnly) return { kind: 'static', href: givenIcsFile, filename, target: isMobileTarget() };
    if (resultChannel.active()) {
      resultChannel.push(givenIcsFile);
      return;
    }
    save_file(givenIcsFile, filename);
    return;
  }
  // otherwise, generate one on the fly
  const now = new Date();
  const ics_lines = ['BEGIN:VCALENDAR', 'VERSION:2.0'];
  const icalVersion = atcbVersion.replace(/-next.*$/i, '');
  ics_lines.push('PRODID:-// calendarverse.org // v' + icalVersion + ' //EN');
  ics_lines.push('CALSCALE:GREGORIAN');
  // we set CANCEL, whenever the status says so
  // mind that in the multi-date case (where we create 1 ics file), CANCEL is no option
  if (subEvent === 'all') {
    // we use REQUEST for organized/hosted events, ...
    if (data.dates![0]!.organizer && data.dates![0]!.organizer !== '') {
      ics_lines.push('METHOD:REQUEST');
    } else {
      // and PUBLISH for events without a host
      ics_lines.push('METHOD:PUBLISH');
    }
  } else {
    if (data.dates![`${subEvent}`]!.status && data.dates![`${subEvent}`]!.status === 'cancelled') {
      ics_lines.push('METHOD:CANCEL');
    } else {
      if (data.dates![`${subEvent}`]!.organizer && data.dates![`${subEvent}`]!.organizer !== '') {
        ics_lines.push('METHOD:REQUEST');
      } else {
        ics_lines.push('METHOD:PUBLISH');
      }
    }
  }
  const usedTimeZones: string[] = [];
  const loopStart = (function () {
    if (subEvent != 'all') {
      return subEvent as number;
    }
    return 0;
  })();
  const loopEnd = (function () {
    if (subEvent != 'all') {
      return subEvent as number;
    }
    return data.dates!.length - 1;
  })();
  const originalSeries = originalIcsSeries.get(data);
  const recurrence = originalSeries?.rule || data.recurrence;
  for (let i = loopStart; i <= loopEnd; i++) {
    const entry = data.dates![`${i}`]!;
    const date = i === 0 && originalSeries ? originalSeries.date : entry;
    const formattedDate = generate_time(date, 'clean', 'ical');
    // get the timezone addon string for dates and include time zone information, if set and if not allday (not necessary in that case)
    const timeAddon = (function () {
      if (formattedDate.allday) {
        return ';VALUE=DATE';
      }
      // UTC values must not carry TZID (RFC 5545 section 3.3.5).
      if (formattedDate.start.endsWith('Z')) return '';
      if (date.timeZone) {
        const timeZone = date.timeZone;
        const timeZoneBlock = tzlib_get_ical_block(timeZone);
        if (!usedTimeZones.includes(timeZone)) {
          ics_lines.push(timeZoneBlock[0]!);
        }
        usedTimeZones.push(timeZone);
        return ';' + timeZoneBlock[1];
      }
      return '';
    })();
    ics_lines.push('BEGIN:VEVENT');
    if (data.dates![`${i}`]!.uid && data.dates![`${i}`]!.uid !== '') {
      ics_lines.push('UID:' + data.dates![`${i}`]!.uid);
    }
    ics_lines.push('DTSTAMP:' + format_datetime(now, 'clean', true));
    ics_lines.push('DTSTART' + timeAddon + ':' + formattedDate.start);
    ics_lines.push('DTEND' + timeAddon + ':' + formattedDate.end);
    ics_lines.push('SUMMARY:' + rewrite_ical_text(data.dates![`${i}`]!.name!));
    if (data.dates![`${i}`]!.descriptionHtmlFreeICal && data.dates![`${i}`]!.descriptionHtmlFreeICal !== '') {
      ics_lines.push('DESCRIPTION:' + rewrite_ical_text(data.dates![`${i}`]!.descriptionHtmlFreeICal as string));
    }
    if (data.dates![`${i}`]!.description && data.dates![`${i}`]!.description !== '') {
      ics_lines.push('X-ALT-DESC;FMTTYPE=text/html:\r\n <!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2//EN">\r\n <HTML><BODY>\r\n ' + rewrite_ical_text(data.dates![`${i}`]!.description!) + '\r\n </BODY></HTML>');
    }
    if (data.dates![`${i}`]!.location && data.dates![`${i}`]!.location !== '') {
      ics_lines.push('LOCATION:' + rewrite_ical_text(data.dates![`${i}`]!.location!));
    }
    if (data.dates![`${i}`]!.organizer && data.dates![`${i}`]!.organizer !== '') {
      const organizerParts = (data.dates![`${i}`]!.organizer as string).split('|');
      ics_lines.push('ORGANIZER;CN=' + rewrite_ical_text(organizerParts[0]!, true) + ':MAILTO:' + organizerParts[1]);
    }
    if (data.dates![`${i}`]!.attendee && data.dates![`${i}`]!.attendee !== '') {
      const attendeeParts = (data.dates![`${i}`]!.attendee as string).split('|');
      if (attendeeParts.length === 2) {
        ics_lines.push('ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=' + rewrite_ical_text(attendeeParts[0]!, true) + ';X-NUM-GUESTS=0:mailto:' + attendeeParts[1]);
      } else {
        ics_lines.push('ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=' + rewrite_ical_text(attendeeParts[0]!, true) + ';X-NUM-GUESTS=0:mailto:' + attendeeParts[0]);
      }
    }
    if (recurrence) {
      ics_lines.push(originalSeries && data.recurrence_simplified ? formatOriginalIcsRule(recurrence, date, formattedDate.allday) : recurrence);
    }
    if (data.dates![`${i}`]!.availability && data.dates![`${i}`]!.availability !== '') {
      const transpVal = (function () {
        if (data.dates![`${i}`]!.availability == 'free') {
          return 'TRANSPARENT';
        }
        return 'OPAQUE';
      })();
      ics_lines.push('TRANSP:' + transpVal);
    }
    ics_lines.push('SEQUENCE:' + data.dates![`${i}`]!.sequence);
    // the ics file sticks to the RFC's canonical uppercase form (input/config is lowercase)
    ics_lines.push('STATUS:' + String(data.dates![`${i}`]!.status).toUpperCase());
    ics_lines.push('CREATED:' + data.dates![`${i}`]!.icsCreated);
    ics_lines.push('LAST-MODIFIED:' + data.dates![`${i}`]!.icsUpdated);
    // ics-only extra options (these shape the generated file only - other calendar
    // types ignore them by design, since their generators never read these keys)
    if (entry.icsUrl && entry.icsUrl !== '') {
      ics_lines.push('URL:' + entry.icsUrl);
    }
    const categories = ics_option_list(entry.icsCategories);
    if (categories.length > 0) {
      ics_lines.push('CATEGORIES:' + categories.map((category) => rewrite_ical_text(category)).join(','));
    }
    if (entry.icsClass && String(entry.icsClass) !== '') {
      ics_lines.push('CLASS:' + String(entry.icsClass).toUpperCase());
    }
    if (entry.icsPriority !== undefined && String(entry.icsPriority) !== '') {
      ics_lines.push('PRIORITY:' + parseInt(String(entry.icsPriority), 10));
    }
    if (entry.icsGeo && String(entry.icsGeo) !== '') {
      const [latRaw, lonRaw] = String(entry.icsGeo).split(',');
      const lat = parseFloat(latRaw!.trim());
      const lon = parseFloat(lonRaw!.trim());
      ics_lines.push('GEO:' + lat + ';' + lon);
      // Apple Calendar only renders its map preview when the structured location's
      // title matches the LOCATION property - so it is derived, not configurable
      if (entry.location && entry.location !== '') {
        ics_lines.push('X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-APPLE-RADIUS=100;X-TITLE=' + rewrite_ical_text(entry.location, true) + ':geo:' + lat + ',' + lon);
      }
    }
    for (const attachUrl of ics_option_list(entry.icsAttach)) {
      ics_lines.push('ATTACH:' + attachUrl);
    }
    // Both lists use the value type and time zone of the emitted DTSTART.
    if (i === 0 && recurrence) {
      const source = originalSeries?.source;
      const occurrenceValue = (day: string, time = date.startTime) => {
        if (formattedDate.allday) return day.replace(/-/g, '');
        return generate_time({ ...date, startDate: day, startTime: time, endDate: day }, 'clean', 'ical').start;
      };
      const exdates = ics_option_list(data.icsExdate);
      if (exdates.length > 0) {
        // EXDATE must match the RRULE's wall clock, including any day shift of DTSTART.
        const shift = source ? Date.parse(date.startDate!) - Date.parse(source.date) : 0;
        const excluded = exdates.map((day) => occurrenceValue(shift ? new Date(Date.parse(day) + shift).toISOString().slice(0, 10) : day));
        ics_lines.push('EXDATE' + timeAddon + ':' + excluded.join(','));
      }
      const rdates = data.dates!.length === 1 ? ics_option_list(data.icsRdate).filter((day) => !source || !exdates.includes(day)) : [];
      if (rdates.length > 0) {
        if (!rdates.every(is_ics_calendar_date)) throw new Error('icsRdate entries need to be valid YYYY-MM-DD dates');
        const additions = rdates.map((day) => {
          if (!source) return occurrenceValue(day);
          // RDATE is an independent start. Its offset can differ from DTSTART across DST.
          const [localDate, localTime] = translate_via_time_zone(day, source.time, source.zone, date.timeZone!);
          return occurrenceValue(localDate!, localTime);
        });
        const values = [...new Set(additions)];
        // A UTC offset can move a boundary date outside the representable year range.
        const pattern = formattedDate.allday ? /^(?!0000)\d{8}$/ : /^(?!0000)\d{8}T\d{6}Z?$/;
        if (values.some((value) => !pattern.test(value))) throw new Error('icsRdate is outside the supported calendar date range');
        // RFC 5545 unions RDATE with RRULE (ignoring duplicates), then applies EXDATE.
        ics_lines.push('RDATE' + timeAddon + ':' + values.join(','));
      }
    }
    if (entry.icsReminder !== undefined && String(entry.icsReminder) !== '') {
      const trigger = /^\d+$/.test(String(entry.icsReminder)) ? '-PT' + parseInt(String(entry.icsReminder), 10) + 'M' : String(entry.icsReminder).toUpperCase();
      ics_lines.push('BEGIN:VALARM');
      ics_lines.push('ACTION:DISPLAY');
      ics_lines.push('DESCRIPTION:' + rewrite_ical_text(entry.name || 'Reminder'));
      ics_lines.push('TRIGGER:' + trigger);
      ics_lines.push('END:VALARM');
    }
    ics_lines.push('END:VEVENT');
  }
  ics_lines.push('END:VCALENDAR');
  // if we got to this point with an explicitely given iCal file, we are on an iOS device
  // (but at some wrong environment). In this case, we use it as dataUrl to then show a modal
  const icsContent = givenIcsFile !== '' ? '' : format_ical_lines(ics_lines.join('\r\n'));
  const dataUrl = givenIcsFile !== '' ? givenIcsFile : 'data:text/calendar;charset=utf-8,' + encodeURIComponent(icsContent);
  const action: ATCBIcsAction = { kind: givenIcsFile !== '' ? 'static' : 'dynamic', href: dataUrl, filename, target: isMobileTarget(), content: givenIcsFile !== '' ? undefined : icsContent };
  const requiresAssistance = (isIOS() && !isSafari()) || (isWebView() && (isIOS() || (isAndroid() && isProblematicWebView())));
  if (resolveOnly) return requiresAssistance ? { ...action, kind: 'assistance' } : action;
  if (resultChannel.active()) {
    resultChannel.push(givenIcsFile !== '' ? givenIcsFile : icsContent);
    return;
  }
  // in in-app browser cases (WebView), we offer a copy option, since the on-the-fly client side generation is usually not supported
  // for Android, we are more specific than with iOS and only go for specific apps at the moment
  // for Chrome on iOS we basically do the same
  if (requiresAssistance) {
    ical_copy_note(host as ShadowRoot, dataUrl, data, keyboardTrigger);
    return;
  }
  // save the file dialog in all other cases
  save_file(dataUrl, filename);
}

function isMobileTarget(): string {
  return isIOS() || isAndroid() ? '_self' : '_blank';
}

function determine_ical_filename(data: ATCBConfig, subEvent: 'all' | number | string): string {
  const filenameSuffix = (function () {
    if (subEvent != 'all' && subEvent != 0) {
      return '-' + (parseInt(subEvent as string) + 1);
    }
    return '';
  })();
  if (data.iCalFileName != null && data.iCalFileName != '') {
    return data.iCalFileName + filenameSuffix;
  }
  if (data.icsFile != null && data.icsFile != '') {
    const filenamePart = data.icsFile.split('/').pop()!.split('.')[0];
    if (filenamePart != '') {
      return filenamePart + filenameSuffix;
    }
  }
  return 'event' + filenameSuffix;
}

// Copy a link to the clipboard and return the matching modal content: the confirmation
// text on success, or an honest failure text plus a readonly input carrying the link
// for manual copying (select-on-focus is wired by wire_clipboard_input after the
// modal rendered)
async function clipboard_note_content(copyValue: string, data: ATCBConfig): Promise<string> {
  try {
    await copy_to_clipboard(copyValue);
    return translate_html('modal.clipboard.text', data, true);
  } catch (e) {
    console.warn(e);
    return translate_html('modal.clipboard.failed', data, true) + '<br><input type="text" class="atcb-modal-clipboard-input" readonly value="' + escape_html(copyValue) + '" aria-label="' + escape_html(translate_text('label.share.copy', data)) + '" />';
  }
}

// make a manual-copy input select its content on focus (nothing to do when the
// clipboard write succeeded and no input was rendered)
function wire_clipboard_input(data: ATCBConfig): void {
  const modalHost = document.getElementById(data.identifier + '-modal-host');
  const input = modalHost && modalHost.shadowRoot ? (modalHost.shadowRoot.querySelector('.atcb-modal-clipboard-input') as HTMLInputElement | null) : null;
  if (input) {
    input.addEventListener('focus', () => input.select());
  }
}

async function ical_copy_note(host: ShadowRoot, dataUrl: string, data: ATCBConfig, keyboardTrigger: boolean): Promise<void> {
  // putting the download url to the clipboard (with a manual-copy fallback in the note)
  const clipboardNote = await clipboard_note_content(dataUrl, data);
  // creating the modal
  if (isIOS() && !isSafari()) {
    await create_modal(
      host,
      data,
      'warning',
      translate_hook('modal.opensafari.ical.h', data),
      translate_html('modal.opensafari.ical.text', data, true) + '<br>' + clipboardNote + '<br>' + translate_html('modal.opensafari.ical.steps', data, true),
      [] as unknown as never[],
      [] as unknown as never[],
      keyboardTrigger,
    );
    wire_clipboard_input(data);
    return;
  }
  await create_modal(
    host,
    data,
    'warning',
    translate_hook('modal.webview.ical.h', data),
    translate_html('modal.webview.ical.text', data, true) + '<br>' + clipboardNote + '<br>' + translate_html('modal.webview.ical.steps', data, true),
    [] as unknown as never[],
    [] as unknown as never[],
    keyboardTrigger,
  );
  wire_clipboard_input(data);
}

export { open_cal_url, subscribe_ical, generate_ical, determine_ical_filename, static_ics_file, ical_copy_note, clipboard_note_content, wire_clipboard_input };
export type { ATCBIcsAction };
