import { aTimeout, expect } from '@open-wc/testing';
import { mockProFetch, PRO_EVT_KEY, PRO_RSVP_KEY, proEvtConfig, proRsvpConfig } from '../fixtures/pro.js';
import { clickSingleton, modalHost } from '../helpers/dom.js';
import { interceptWindowOpen } from '../helpers/capture.js';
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
  it('PRO-LOCALE-01: RSVP renders loaded translations as text and preserves custom label formatting', async () => {
    const pro = mockProFetch({ [PRO_RSVP_KEY]: proRsvpConfig() });
    const locale = mockLocale('fr', { 'form.success.demo': localeCopy });
    try {
      const { shadow } = await mountAtcb({ prokey: PRO_RSVP_KEY, inlineRsvp: true, language: 'fr', customLabels: { submit: '[b]Confirm[/b]' } });
      expect(locale.calls).to.have.length(1);
      expect(shadow.querySelector('#rsvp-success-msg-demo').textContent).to.equal(localeCopy);
      expect(shadow.querySelector('#pro-form-submit b').textContent).to.equal('Confirm');
    } finally {
      locale.restore();
      pro.restore();
    }
  });

  it('PRO-LOCALE-02: the thank-you modal renders loaded translations as text and keeps its share icon', async () => {
    const pro = mockProFetch({ [PRO_EVT_KEY]: proEvtConfig({ options: ['google'], ty: { type: 'share', url: 'https://example.test/event' } }) });
    const locale = mockLocale('de', { 'form.success.title': localeCopy, 'label.share.copy': localeCopy });
    const open = interceptWindowOpen();
    try {
      const { host } = await mountAtcb({ prokey: PRO_EVT_KEY, language: 'de' });
      await clickSingleton(host);
      await aTimeout(1200);
      const root = modalHost(host).shadowRoot;
      expect(locale.calls).to.have.length(1);
      expect(root.querySelector('#ty-success-msg').textContent).to.equal(localeCopy);
      const copyButton = root.querySelector('#atcb-ty-share-copy');
      expect(copyButton.textContent.trim()).to.equal(localeCopy);
      expect(copyButton.querySelector('svg')).to.exist;
    } finally {
      open.restore();
      locale.restore();
      pro.restore();
    }
  });
});
