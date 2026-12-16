import { aTimeout, expect, waitUntil } from '@open-wc/testing';
import { mockProFetch, PRO_EVT_KEY, PRO_RSVP_KEY, proEvtConfig, proRsvpConfig } from '../fixtures/pro.js';
import { clickSingleton, modalHost } from '../helpers/dom.js';
import { interceptWindowOpen, stubClipboard } from '../helpers/capture.js';
import { mountAtcb } from '../helpers/mount.js';

const localeCopy = 'Save &amp; share';

function mockLocale(language, strings) {
  const original = window.fetch;
  const calls = [];
  window.fetch = async (input, init) => {
    const url = new URL(String(input), window.location.href);
    if (url.origin === window.location.origin && url.pathname.endsWith(`/locales/${language}.json`)) {
      calls.push(url.pathname);
      return new Response(JSON.stringify(strings));
    }
    return original.call(window, input, init);
  };
  return { calls, restore: () => (window.fetch = original) };
}

describe('PRO locale text', () => {
  it('PRO-LOCALE-01: RSVP applies the same formatting to locale packs and custom labels', async () => {
    const pro = mockProFetch({ [PRO_RSVP_KEY]: proRsvpConfig() });
    const locale = mockLocale('fr', { 'form.success.demo': `<ol><li><strong>${localeCopy}</strong></li><li>{em}Next{/em} <strong title="note">literal</strong></li></ol>` });
    try {
      const { shadow } = await mountAtcb({ prokey: PRO_RSVP_KEY, inlineRsvp: true, language: 'fr', customLabels: { submit: '[b]Confirm[/b]' } });
      expect(locale.calls).to.have.length(1);
      const demo = shadow.querySelector('#rsvp-success-msg-demo');
      expect(demo.querySelector('ol > li > strong').textContent).to.equal(localeCopy);
      expect(demo.querySelector('ol > li + li').textContent).to.equal('Next <strong title="note">literal</strong>');
      expect(demo.querySelector('ol > li + li > em').textContent).to.equal('Next');
      expect(shadow.querySelector('#pro-form-submit strong').textContent).to.equal('Confirm');
    } finally {
      locale.restore();
      pro.restore();
    }
  });

  it('PRO-LOCALE-02: the share button keeps focus, shows literal copied feedback and resets its formatted label', async () => {
    const url = 'https://example.test/event';
    const pro = mockProFetch({ [PRO_EVT_KEY]: proEvtConfig({ options: ['google'], ty: { type: 'share', url } }) });
    const locale = mockLocale('de', { 'form.success.title': localeCopy, 'label.share.copied': localeCopy });
    const open = interceptWindowOpen();
    const clipboard = stubClipboard();
    try {
      const { host } = await mountAtcb({ prokey: PRO_EVT_KEY, language: 'de', customLabels: { 'label.share.copy': '[b]Copy link[/b]' } });
      await clickSingleton(host);
      await aTimeout(1200);
      const root = modalHost(host).shadowRoot;
      expect(locale.calls).to.have.length(1);
      expect(root.querySelector('#ty-success-msg').textContent).to.equal(localeCopy);
      const copyButton = root.querySelector('#atcb-ty-share-copy');
      expect(copyButton.querySelector('strong').textContent).to.equal('Copy link');
      const originalIcon = copyButton.querySelector('svg path').getAttribute('d');
      copyButton.focus();
      copyButton.click();
      await waitUntil(() => copyButton.textContent === localeCopy + '!');
      expect(clipboard.texts).to.deep.equal([url]);
      expect(copyButton.querySelector('strong')).to.be.null;
      expect(copyButton.querySelector('svg path').getAttribute('d')).not.to.equal(originalIcon);
      expect(root.activeElement).to.equal(copyButton);
      await waitUntil(() => copyButton.querySelector('strong'), 'copy label did not reset', { timeout: 5000 });
      expect(copyButton.querySelector('strong').textContent).to.equal('Copy link');
      expect(copyButton.querySelector('svg path').getAttribute('d')).to.equal(originalIcon);
      expect(root.activeElement).to.equal(copyButton);
    } finally {
      clipboard.restore();
      open.restore();
      locale.restore();
      pro.restore();
    }
  });

  it('PRO-LOCALE-03: closed inline RSVPs keep literal locale text, custom formatting and expiration precedence', async () => {
    const expiredText = 'Closed &amp; archived';
    const bookedText = 'Full &amp; confirmed';
    const config = proRsvpConfig({ rsvp: { max: 1, expires: '2000-01-01' } });
    const pro = mockProFetch({ [PRO_RSVP_KEY]: config }, { bookings: 1 });
    const locale = mockLocale('it', { 'label.rsvp.expired': expiredText, 'label.rsvp.bookedout': bookedText });
    try {
      const options = { prokey: PRO_RSVP_KEY, inlineRsvp: true, language: 'it' };
      const expired = await mountAtcb(options);
      const selector = '.rsvp-inline-wrapper .atcb-modal-content > .pro > p';
      expect(expired.shadow.querySelector(selector).textContent).to.equal(expiredText);
      expect(expired.shadow.querySelector('form')).to.be.null;
      delete config.rsvp.expires;
      const booked = await mountAtcb(options);
      expect(booked.shadow.querySelector(selector).textContent).to.equal(bookedText);
      expect(booked.shadow.querySelector('form')).to.be.null;
      const custom = await mountAtcb({ ...options, customLabels: { 'label.rsvp.bookedout': '[b]No seats[/b]<br>Check back' } });
      expect(custom.shadow.querySelector(selector + ' > strong').textContent).to.equal('No seats');
      expect(custom.shadow.querySelector(selector + ' > br')).to.exist;
      expect(locale.calls).to.have.length(1);
    } finally {
      locale.restore();
      pro.restore();
    }
  });
});
