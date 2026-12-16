import { isAndroid, resultChannel } from '../core/globals';
import { getOptionStates } from '../core/store';
import { toggle } from '../ui/control';
import { saved_hook } from '../core/util';
import { create_modal } from '../ui/generate';
import { translate_hook, translate_html } from '../i18n/index';
import { generate_ical, subscribe_ical } from './ical';
import { generate_google, subscribe_google } from './google';
import { generate_msteams } from './msteams';
import { generate_microsoft, subscribe_microsoft } from './outlook';
import { generate_yahoo } from './yahoo';
import type { ATCBConfig } from '../types';

// MIDDLEWARE FUNCTION TO GENERATE THE CALENDAR LINKS
async function generate_links(host: ShadowRoot, type: string, data: ATCBConfig, subEvent: 'all' | number | string = 'all', keyboardTrigger = false, multiDateModal = false, skipDoubleLink = false): Promise<void> {
  // we differentiate between the type the user triggered and the type of link it shall activate
  let linkType = type;
  // the apple type would trigger the same as ical, for example
  if (type === 'apple') {
    linkType = 'ical';
  }
  // adjust for subEvent and case
  if (subEvent !== 'all') {
    subEvent = parseInt(subEvent as string) - 1;
  } else if (data.dates!.length == 1) {
    subEvent = 0;
  }
  // if this is a calendar subscription case, we can take the short route here
  if (data.subscribe) {
    await generate_subscribe_links(host, type, linkType, data, keyboardTrigger);
    return;
  }
  // for single-date events or if a specific subEvent is given, we can simply call the respective endpoints
  if (subEvent !== 'all') {
    // for cancelled dates, we show a modal - except for iCal, where we can send Cancel-ics-files
    if (data.dates![`${subEvent}`]!.status === 'cancelled' && linkType !== 'ical') {
      create_modal(host, data, 'warning', translate_hook('date.status.cancelled', data), translate_html('date.status.cancelled_cta', data, true), [] as unknown as never[], [] as unknown as never[], keyboardTrigger);
    } else {
      // in some cases, we want to inform the user about specifics for the link type, before actually following the link
      if (!skipDoubleLink) {
        // nothing to show here at the moment...
        // if something comes up, we can use something like the following:
        // if ((isIOS() || data.fakeIOS) && linkType === 'google') {
        // create_modal(host, data, 'warning', '', translate_hook('modal.warn.1.text', data), [{ label: translate_hook('continue', data), primary: true, type: '2timeslink' },{ label: translate_hook('cancel', data) }], [], keyboardTrigger, { type: type, id: subEvent + 1 });
        // return;
        // }
      }
      // apart from that, we generate the link
      switch (linkType) {
        case 'ical': // also for apple (see above)
          generate_ical(host, data, type, subEvent, keyboardTrigger);
          break;
        case 'google':
          generate_google(data, data.dates![`${subEvent}`]!, subEvent);
          break;
        case 'msteams':
          generate_msteams(data, data.dates![`${subEvent}`]!, subEvent);
          break;
        case 'ms365':
          generate_microsoft(data, data.dates![`${subEvent}`]!, subEvent);
          break;
        case 'outlookcom':
          generate_microsoft(data, data.dates![`${subEvent}`]!, subEvent, 'outlookcom');
          break;
        case 'yahoo':
          generate_yahoo(data, data.dates![`${subEvent}`]!, subEvent);
          break;
      }
      // we mark the clicked date - in the multi-date case, this would be one out of many - not for cancelled (ical case)
      // programmatic flows got their value with the dispatch above - the saved-state
      // bookkeeping below is pure ui
      if (resultChannel.active()) {
        return;
      }
      const modalHost = document.getElementById(data.identifier + '-modal-host');
      if (modalHost) {
        const subEventButton = modalHost.shadowRoot!.getElementById(data.identifier + '-' + type + '-' + ((subEvent as number) + 1));
        if (subEventButton) {
          subEventButton.classList.add('atcb-saved');
        }
      }
      if (data.dates![`${subEvent}`]!.status !== 'cancelled') getOptionStates(data.identifier!)[`${type}`]![subEvent as number]!++;
      const filteredStates = getOptionStates(data.identifier!)[`${type}`]!.filter(function (value: number) {
        return value < 1;
      });
      if (filteredStates.length == 0) {
        set_fully_successful(host, data, multiDateModal);
      }
    }
    return;
  }
  // if not a single date case, we continue for multi-date
  generate_multidate_links(host, type, linkType, data, keyboardTrigger, multiDateModal);
}

function generate_multidate_links(host: ShadowRoot, type: string, linkType: string, data: ATCBConfig, keyboardTrigger: boolean, multiDateModal: boolean): void {
  // in the multi-date event case, when all subEvent have no organizer OR the same organizer AND are not cancelled, we can also go the short way (for iCal)
  if (linkType === 'ical' && !data.dates!.some((theSubEvent) => theSubEvent.status === 'cancelled') && data.dates!.every((theSubEvent) => (theSubEvent.organizer || '') === (data.dates![0]!.organizer || ''))) {
    generate_ical(host, data, type, 'all', keyboardTrigger);
    // we mark the whole event as clicked
    for (let i = 0; i < getOptionStates(data.identifier!)[`${type}`]!.length; i++) {
      getOptionStates(data.identifier!)[`${type}`]![`${i}` as unknown as number]!++;
    }
    set_fully_successful(host, data, multiDateModal);
    return;
  }
  // for multi-date events in all other cases, we show an intermediate layer
  if (!multiDateModal) {
    const individualButtons: (string | number)[] = [type];
    for (let i = 0; i < data.dates!.length; i++) {
      individualButtons.push(i + 1);
    }
    create_modal(host, data, type, translate_hook('modal.multidate.h', data), translate_html('modal.multidate.text', data, true), [] as unknown as never[], individualButtons as unknown as never[], keyboardTrigger);
  }
}

async function generate_subscribe_links(host: ShadowRoot, type: string, linkType: string, data: ATCBConfig, keyboardTrigger: boolean): Promise<void> {
  const adjustedFileUrl = data.icsFile!.replace(/^https:\/\//, 'webcal://');
  switch (linkType) {
    case 'ical': // also for apple (see above)
      if (isAndroid() || data.fakeAndroid) {
        // workaround for Android as it does not play nicely with webcal (still leads to wrong behavior. TODO: Rather show an error message here)
        subscribe_ical(data, data.icsFile!, type);
        break;
      }
      subscribe_ical(data, adjustedFileUrl, type, host, keyboardTrigger);
      break;
    case 'google':
      subscribe_google(data, adjustedFileUrl);
      break;
    case 'ms365':
      subscribe_microsoft(data, adjustedFileUrl, data.name!);
      break;
    case 'outlookcom':
      subscribe_microsoft(data, adjustedFileUrl, data.name!, 'outlookcom');
      break;
  }
  // mark as successful
  set_fully_successful(host, data);
}

function set_fully_successful(host: ShadowRoot, data: ATCBConfig, multiDateModal = false): void {
  // pure ui feedback - nothing to do for programmatic flows
  if (resultChannel.active()) {
    return;
  }
  const trigger = host.getElementById(data.identifier as string);
  if (trigger) {
    trigger.classList.add('atcb-saved');
  }
  saved_hook(host, data);
  if (multiDateModal && host.querySelectorAll('.atcb-modal[data-modal-nr]').length < 2) {
    toggle(host, 'close');
  }
}

export { generate_links, set_fully_successful };
