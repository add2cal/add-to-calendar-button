/**
 * SSR shell render tests (case list: .ai/TEST-CASES.md, group S).
 *
 * Runs in plain Node WITHOUT any DOM emulation on purpose: the ssr entry must be
 * fully DOM-free. String assertions only. Run via `npm run test:ssr`
 * (which builds first - the tests consume dist/ssr like a real server would).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { PRO_EVT_KEY, PRO_RSVP_KEY, proEvtConfig, proRsvpConfig } from '../fixtures/pro.js';

const require = createRequire(import.meta.url);

test('S-01: environment is DOM-free (no document, no window)', () => {
  assert.strictEqual(typeof document, 'undefined');
  assert.strictEqual(typeof window, 'undefined');
});

test('S-02: ESM and CJS entries expose the same generator', async () => {
  const esm = await import('../../dist/ssr/index.js');
  const cjs = require('../../dist/ssr/index.cjs');
  assert.strictEqual(typeof esm.atcb_generate_ssr_html, 'function');
  assert.strictEqual(typeof cjs.atcb_generate_ssr_html, 'function');
  assert.strictEqual(typeof esm.atcb_generate_ssr_html_async, 'function');
  assert.strictEqual(typeof cjs.atcb_generate_ssr_html_async, 'function');
});

const { atcb_generate_ssr_html } = await import('../../dist/ssr/index.js');
const { atcb_generate_ssr_html_async } = await import('../../dist/ssr/index.js');

function hasGroupOverviewSkeleton(html) {
  return /<div class="[^"]*\batcb-ssr-group-overview-skeleton\b[^"]*"[^>]*aria-hidden="true"/.test(html);
}

test('S-24: sync SSR emits only supported host attributes with normalized aliases and escaped values', () => {
  const html = atcb_generate_ssr_html({ name: `Tom's "A & B" <meeting>`, startdate: '2050-06-14', 'start-date': '2050-06-15', prokey: 'demo', instance: 2, cspnonce: 'demoNonce', 'data-theme': 'blue' });
  const hostTag = html.slice(0, html.indexOf('>'));
  assert.ok(hostTag.includes(' name="Tom&#39;s &quot;A &amp; B&quot; &lt;meeting&gt;"'));
  assert.ok(hostTag.includes(' start-date="2050-06-15"'));
  assert.ok(hostTag.includes(' prokey="demo"'));
  assert.ok(hostTag.includes(' instance="2"'));
  assert.ok(hostTag.includes(' cspnonce="demoNonce"'));
  assert.ok(!hostTag.includes(' data-theme='));
});

test('S-25: async SSR filters fetched attributes but retains shell capability and client controls', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(proEvtConfig({ public_event_overview: true, 'data-theme': 'blue', name: 'Planning & Review' })), { status: 200 }));
  const html = await atcb_generate_ssr_html_async({ proKey: PRO_EVT_KEY, instance: '2', 'group-overview': true });
  const hostTag = html.slice(0, html.indexOf('>'));
  assert.ok(hasGroupOverviewSkeleton(html));
  assert.ok(hostTag.includes(' name="Planning &amp; Review"'));
  assert.ok(hostTag.includes(` prokey="${PRO_EVT_KEY}"`));
  assert.ok(hostTag.includes(' group-overview="true"'));
  assert.ok(hostTag.includes(' instance="2"'));
  assert.ok(!hostTag.includes(' data-theme='));
  assert.ok(!hostTag.includes(' public-event-overview='));
});

test('S-03: default shell carries host attributes (official kebab names), DSD template, styles and the real label', () => {
  const html = atcb_generate_ssr_html({ name: 'Launch', startDate: '2050-06-15', language: 'de', identifier: 'ssr-s03', iCalFileName: 'invite', useUserTZ: true });
  assert.ok(html.startsWith('<add-to-calendar-button class="add-to-calendar atcb-light"'), 'host tag with light mode class');
  assert.ok(html.includes('<template shadowrootmode="open">'), 'declarative shadow DOM template');
  assert.ok(html.includes('start-date="2050-06-15"'), 'official kebab attribute name');
  assert.ok(html.includes('ical-file-name="invite"'), 'special official name for iCalFileName');
  assert.ok(html.includes('use-user-tz="true"'), 'special official name for useUserTZ');
  assert.ok(html.includes('Im Kalender speichern'), 'localized default label from the bundled packs');
  assert.ok(html.includes('lang="de"'), 'language on the wrapper');
  assert.ok(html.includes('id="atcb-btn-ssr-s03"'), 'button id from the identifier');
  assert.ok(html.includes(':host'), 'core css inlined');
  assert.ok(html.includes('data-atcb-ssr'), 'shell wrapper marked for hydration swap');
  assert.ok(html.includes('aria-expanded="false"'), 'trigger aria state');
});

test('S-03b: customLabels overrides the SSR trigger label for object and JSON-string input', () => {
  const objectInput = atcb_generate_ssr_html({ name: 'X', language: 'de', customLabels: { 'label.addtocalendar': 'Custom object label' } });
  assert.ok(objectInput.includes('>Custom object label</span>'), 'object customLabels value paints in the shell');
  assert.ok(objectInput.includes('aria-label="Custom object label"'), 'object customLabels value reaches the accessible label');
  assert.ok(!objectInput.includes('Im Kalender speichern'), 'custom label wins over the locale pack');

  const stringInput = atcb_generate_ssr_html({ name: 'X', customLabels: '{"label.addtocalendar":"[ol][li]<b>Custom</b>[/li][li]<i>string</i>{br}Later[/li][/ol]"}' });
  const visible = stringInput.match(/<span class="atcb-text"[^>]*>(.*?)<\/span>/)?.[1];
  assert.equal(visible?.trim(), '<strong>Custom</strong> <em>string</em><br>Later');
  assert.ok(stringInput.includes('aria-label="Custom string Later"'), 'formatted custom label has a plain accessible name');

  const explicit = atcb_generate_ssr_html({ name: 'X', label: 'Explicit label', customLabels: { 'label.addtocalendar': 'Custom label' } });
  assert.ok(explicit.includes('>Explicit label</span>'), 'explicit label retains precedence over customLabels');
});

test('S-03c: SSR uses exact regional and script-variant locale labels before base-language fallback', () => {
  const labels = {
    pt_BR: 'Adicionar ao calendário',
    zh_hant: '加入行事曆',
    sr_latin: 'Dodaj u kalendar',
    nb: 'Legg til i kalenderen',
    nn: 'Legg til i kalenderen',
  };
  for (const [language, label] of Object.entries(labels)) {
    const html = atcb_generate_ssr_html({ name: 'X', language });
    assert.ok(html.includes(`>${label}</span>`), `${language} label paints in the shell`);
  }
});

test('S-03d: blockInteraction makes the SSR shell inert, unfocusable, and free of actionable ARIA', () => {
  const html = atcb_generate_ssr_html({ name: 'X', options: ['google', 'apple'], blockInteraction: true });
  const button = html.match(/<button[^>]*>/)?.[0] || '';
  assert.ok(button.includes(' inert'), 'blocked shell button is inert');
  assert.ok(button.includes('tabindex="-1"'), 'blocked shell button is excluded from sequential focus navigation');
  assert.ok(!button.includes('aria-'), 'blocked shell button does not advertise interactive ARIA');
});

test('S-04: buttonStyle selects exactly its delta; unknown styles fall back to default', () => {
  const threeD = atcb_generate_ssr_html({ name: 'X', buttonStyle: '3d' });
  assert.ok(threeD.includes('--btn-active-shadow-up'), '3d delta css present');
  const fallback = atcb_generate_ssr_html({ name: 'X', buttonStyle: 'not-a-style' });
  assert.ok(!fallback.includes('--btn-active-shadow-up'), 'no 3d delta for unknown style');
  assert.ok(fallback.includes('button-style="not-a-style"'), 'original attribute still emitted for the client');
});

test('S-05: size attribute maps to the font-size custom properties (same math as the client)', () => {
  const html = atcb_generate_ssr_html({ name: 'X', size: '8|6|4' });
  assert.ok(html.includes('--base-font-size-l:18px'), 'large size');
  assert.ok(html.includes('--base-font-size-m:16px'), 'medium size');
  assert.ok(html.includes('--base-font-size-s:14px'), 'small size');
  const numeric = atcb_generate_ssr_html({ name: 'X', size: 10 });
  assert.ok(numeric.includes('size="10"'), 'numeric size is serialized onto the host');
  assert.ok(numeric.includes('--base-font-size-l:20px'), 'numeric size affects the SSR shell');
  assert.ok(numeric.includes('--base-font-size-m:20px'), 'numeric size applies at medium viewport width');
  assert.ok(numeric.includes('--base-font-size-s:20px'), 'numeric size applies at small viewport width');
  const defaults = atcb_generate_ssr_html({ name: 'X' });
  assert.ok(defaults.includes('--base-font-size-l:16px'), 'default size 16px');
});

test('S-06: date style renders skeleton spans instead of computed date parts', () => {
  const html = atcb_generate_ssr_html({ name: 'Launch Party', startDate: '2050-06-15', buttonStyle: 'date' });
  assert.ok(html.includes('atcb-date-btn-day'), 'date button structure');
  assert.ok(html.includes('atcb-ssr-skeleton'), 'skeleton spans for date parts');
  assert.ok(html.includes('[data-atcb-ssr] .atcb-date-btn-month { margin-top: 0.5em; }'), 'day and month placeholders are spaced apart');
  assert.ok(html.includes('Launch Party'), 'real headline from the name (derivable without decoration)');
  assert.ok(!html.includes('>15<'), 'no computed day number (no date math on the server)');
});

test('S-07: inline RSVP renders a shimmering form-shaped skeleton', () => {
  const html = atcb_generate_ssr_html({ name: 'X', prokey: 'abc', rsvp: { demo: true }, inlineRsvp: true });
  assert.ok(html.includes('atcb-ssr-rsvp-skeleton'), 'RSVP skeleton wrapper');
  assert.strictEqual((html.match(/<div class="atcb-ssr-skeleton atcb-ssr-skeleton-field"><\/div>/g) || []).length, 2, 'two field placeholders');
  assert.ok(html.includes('atcb-ssr-skeleton-headline'), 'headline placeholder');
  assert.ok(html.includes('atcb-ssr-skeleton-submit'), 'submit placeholder');
  assert.ok(html.includes('@keyframes atcb-ssr-shimmer'), 'shimmer animation');
  assert.ok(html.includes('prefers-reduced-motion: reduce'), 'reduced-motion fallback');
  assert.ok(html.includes('width: 100%'), 'full-width wrapper for the inline form');
  assert.ok(html.includes('prokey="abc"'), 'official prokey attribute');
});

test('S-07b: non-inline RSVP renders the localized RSVP button', () => {
  const html = atcb_generate_ssr_html({ name: 'X', rsvp: { demo: true }, language: 'de', identifier: 'rsvp-shell' });
  assert.ok(html.includes('class="atcb-icon atcb-icon-rsvp"'), 'RSVP icon');
  assert.ok(html.includes('>RSVP</span>'), 'localized RSVP label');
  assert.ok(!html.includes('class="atcb-icon atcb-icon-trigger"'), 'no rendered calendar trigger icon');
});

test('S-07c: async renderer fetches the regular-event PRO fixture and renders its button', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.strictEqual(url, `https://event.caldn.net/${PRO_EVT_KEY}/config.json`);
    return new Response(JSON.stringify(proEvtConfig()), { status: 200 });
  });
  const html = await atcb_generate_ssr_html_async({ prokey: PRO_EVT_KEY });
  assert.ok(html.includes('Save the PRO date'), 'fetched event config determines shell');
  assert.ok(html.includes(`prokey="${PRO_EVT_KEY}"`), 'PRO key remains on the host');
});

test('S-07d: async renderer fetches the RSVP PRO fixture and renders its RSVP button', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.strictEqual(url, `https://event.caldn.net/${PRO_RSVP_KEY}/config.json`);
    return new Response(JSON.stringify(proRsvpConfig()), { status: 200 });
  });
  const html = await atcb_generate_ssr_html_async({ prokey: PRO_RSVP_KEY });
  assert.ok(html.includes('class="atcb-icon atcb-icon-rsvp"'), 'fetched RSVP config determines shell');
  assert.ok(html.includes(`prokey="${PRO_RSVP_KEY}"`), 'PRO key remains on the host');
});

test('S-08: rtl languages mark the wrapper; hidden config keeps the shell hidden', () => {
  const rtl = atcb_generate_ssr_html({ name: 'X', language: 'he' });
  assert.ok(rtl.includes('atcb-rtl'), 'rtl class for hebrew');
  const hidden = atcb_generate_ssr_html({ name: 'X', hidden: true });
  assert.ok(hidden.includes('class="atcb-initialized atcb-hidden"'), 'hidden class on the wrapper');
  assert.ok(!hidden.includes('<button'), 'no button content when hidden');
});

test('S-09: attribute values and label text are escaped', () => {
  const html = atcb_generate_ssr_html({ name: 'a"b<c>', label: 'x<y & z' });
  assert.ok(html.includes('name="a&quot;b&lt;c&gt;"'), 'attribute escaping');
  assert.ok(html.includes('x&lt;y &amp; z'), 'text escaping');
  assert.ok(!html.includes('<y & z'), 'no raw injection');
  const quoted = atcb_generate_ssr_html({ label: `Tom's "label" &amp; <br>` });
  assert.ok(quoted.includes('aria-label="Tom&#39;s &quot;label&quot; &amp;amp;"'), 'attributes encode both quote styles and literal entities');
  assert.ok(quoted.includes(`>Tom's "label" &amp;amp; <br></span>`), 'plain breaks are rendered without interpreting existing entities');
  for (const [buttonStyle, endTag, buttonsList] of [
    ['default', 'span', false],
    ['date', 'div', false],
    ['default', 'span', true],
  ]) {
    const formatted = atcb_generate_ssr_html({ buttonStyle, buttonsList, options: ['google'], label: '[strong]Save[/strong]{br}{em}Later{/em}<BR />Today<br class="spacer">' });
    assert.ok(formatted.includes(`>Save<br>Later<br>Today&lt;br class="spacer"&gt;</${endTag}>`), `${buttonStyle} label contains text and breaks only (buttonsList: ${buttonsList})`);
    assert.ok(formatted.includes('aria-label="Save Later Today&lt;br class=&quot;spacer&quot;&gt;"'));
    const literal = atcb_generate_ssr_html({ buttonStyle, buttonsList, options: ['google'], label: 'Save [Team<br>Workshop] [<br class="wide] <br>">] [b]Room<BR />Two' });
    assert.ok(literal.includes(`>Save [Team<br>Workshop] [&lt;br class="wide] &lt;br&gt;"&gt;] [b]Room<br>Two</${endTag}>`), `${buttonStyle} preserves standalone breaks in literal text only`);
    assert.ok(literal.includes('aria-label="Save [Team Workshop] [&lt;br class=&quot;wide] &lt;br&gt;&quot;&gt;] [b]Room Two"'));
    for (const [open, close] of [
      ['[li]', '[/li]'],
      ['[ol]', '[/ol]'],
      ['[b]'.repeat(33), '[/b]'.repeat(33)],
    ]) {
      const rejected = atcb_generate_ssr_html({ buttonStyle, buttonsList, options: ['google'], label: `Save ${open}Room<br>Two${close}` });
      assert.ok(rejected.includes(`>Save ${open}Room<br>Two${close}</${endTag}>`), `${buttonStyle} preserves a break in rejected formatting: ${open}`);
      assert.ok(rejected.includes(`aria-label="Save ${open}Room Two${close}"`));
    }
  }
});

test('S-10: unknown languages fall back to the english label', () => {
  const html = atcb_generate_ssr_html({ name: 'X', language: 'xx' });
  assert.ok(html.includes('Add to Calendar'), 'english fallback label');
});

test('S-11: kebab-case config keys are normalized like the tag attributes', () => {
  const html = atcb_generate_ssr_html({ name: 'Launch', 'start-date': '2050-06-15', 'button-style': 'round', 'light-mode': 'dark', 'ical-file-name': 'invite', 'use-user-tz': true });
  assert.ok(html.includes('button-style="round"'), 'kebab input re-serialized as official attribute');
  assert.ok(html.includes('ical-file-name="invite"'), 'special kebab name normalized');
  assert.ok(html.includes('use-user-tz="true"'), 'special kebab name normalized 2');
  assert.ok(html.includes('atcb-dark'), 'light-mode honored for the host class');
  // the style delta is embedded in the shell styles; a wrong (default) style would
  // miss the round delta marker class rule
  assert.ok(!html.includes('NaNpx'), 'sizes still decorated');
});

test('S-11b: legacy lowercased attributes normalize across the SSR config surface', () => {
  const inlineRsvp = atcb_generate_ssr_html({ name: 'X', rsvp: { demo: true }, inlinersvp: '' });
  assert.ok(inlineRsvp.includes('atcb-ssr-rsvp-skeleton'), 'legacy inlinersvp selects the inline RSVP shell');
  assert.ok(inlineRsvp.includes('inline-rsvp=""'), 'legacy inlinersvp serializes under the official name');

  const recurrence = atcb_generate_ssr_html({ name: 'X', recurrence_byday: 'MO,TU', prooverride: '' });
  assert.ok(recurrence.includes('recurrence-by-day="MO,TU"'), 'legacy underscore/case spelling is normalized');
  assert.ok(recurrence.includes('pro-override=""'), 'legacy compact spelling is normalized');
});

test('S-11c: SSR config spelling precedence is camelCase, then official, then legacy', () => {
  const html = atcb_generate_ssr_html({ name: 'X', inlinersvp: 'legacy', 'inline-rsvp': 'official', inlineRsvp: 'camel' });
  assert.ok(html.includes('inline-rsvp="camel"'), 'camelCase API key wins independent of insertion order');
  assert.ok(!html.includes('inline-rsvp="official"'), 'official alias does not replace camelCase');
  assert.ok(!html.includes('inline-rsvp="legacy"'), 'legacy alias does not replace camelCase');
});

test('S-12: buttonsList renders one singleton button per option with per-option icons and skeleton labels', () => {
  const html = atcb_generate_ssr_html({ name: 'X', options: ['apple', 'google', 'ical'], buttonsList: true, identifier: 'bl1' });
  assert.ok(html.includes('atcb-buttons-list'), 'flex list class on the root');
  assert.ok(html.includes('class="atcb-icon atcb-icon-apple"'), 'per-option icon (apple)');
  assert.ok(html.includes('class="atcb-icon atcb-icon-google"'), 'per-option icon (google)');
  assert.ok(html.includes('part="atcb-list-text"'), 'label slot per singleton');
  assert.ok(html.includes('atcb-ssr-skeleton'), 'labels render as skeletons (decoration needs the client)');
  assert.ok(html.includes('id="atcb-btn-bl1-google"'), 'singleton id rule (identifier-option)');
  assert.ok(!html.includes('<div class="atcb-dropdown-anchor">'), 'no dropdown anchor on singletons');
  assert.strictEqual((html.match(/atcb-button atcb-single/g) || []).length, 3, 'exactly 3 singleton buttons');
});

test('S-13: buttonsList honors option label overrides, kebab input, and the date-style exclusion', () => {
  const override = atcb_generate_ssr_html({ name: 'X', options: "['apple|Mein Kalender','google']", 'buttons-list': true });
  assert.ok(override.includes('>Mein Kalender</span>'), 'label override via pipe syntax paints real text');
  const date = atcb_generate_ssr_html({ name: 'X', options: ['apple', 'google'], buttonsList: true, buttonStyle: 'date' });
  assert.ok(!date.includes('class="atcb-initialized atcb-buttons-list"'), 'date style never splits (client rule)');
  assert.ok(!date.includes('atcb-button atcb-single'), 'date style renders no singletons');
});

test('S-14: hide-icon-button and hide-icon-list drop the respective icons', () => {
  // (assert on markup, not on the embedded css, which also mentions the classes)
  const noBtnIcon = atcb_generate_ssr_html({ name: 'X', 'hide-icon-button': true });
  assert.ok(!noBtnIcon.includes('class="atcb-icon atcb-icon-trigger"'), 'no trigger icon with hide-icon-button');
  const noListIcon = atcb_generate_ssr_html({ name: 'X', options: ['apple', 'google'], buttonsList: true, hideIconList: true });
  assert.ok(!noListIcon.includes('class="atcb-icon atcb-icon-apple"') && !noListIcon.includes('class="atcb-icon atcb-icon-google"'), 'no option icons with hide-icon-list');
  assert.ok(noListIcon.includes('part="atcb-list-text"'), 'label slots still rendered');
});

test('S-15: bare boolean attributes (empty string, like frameworks serialize them) count as true', () => {
  const html = atcb_generate_ssr_html({ name: 'X', options: ['apple', 'google'], 'buttons-list': '', 'hide-icon-list': '' });
  assert.ok(html.includes('atcb-buttons-list'), 'empty-string buttons-list activates the split');
  assert.ok(!html.includes('class="atcb-icon atcb-icon-apple"'), 'empty-string hide-icon-list drops the icons');
  const noIcon = atcb_generate_ssr_html({ name: 'X', 'hide-icon-button': '' });
  assert.ok(!noIcon.includes('class="atcb-icon atcb-icon-trigger"'), 'empty-string hide-icon-button drops the trigger icon');
});

test('S-16: quoted comma-separated options strings parse like the client attribute parser', () => {
  const html = atcb_generate_ssr_html({ name: 'X', options: "'apple','google','ical'", buttonsList: true });
  assert.strictEqual((html.match(/atcb-button atcb-single/g) || []).length, 3, 'quoted csv yields 3 singletons');
  const mixed = atcb_generate_ssr_html({ name: 'X', options: "'Apple', 'Outlook.com'", buttonsList: true });
  assert.ok(mixed.includes('atcb-icon-apple') && mixed.includes('atcb-icon-outlookcom'), 'legacy spellings normalize');
});

test('S-17: custom-css, style-light and style-dark reach the shell', () => {
  const html = atcb_generate_ssr_html({
    name: 'X',
    'button-style': 'custom',
    'custom-css': 'https://example.com/atcb.css',
    'style-light': '--btn-background: #2f4377; --btn-text: #fff;',
    'style-dark': '--btn-background: #000;',
  });
  assert.ok(html.includes('<link rel="stylesheet" type="text/css" href="https://example.com/atcb.css">'), 'external css link in the shell');
  assert.ok(html.includes(':host{--btn-background: #2f4377; --btn-text: #fff;}'), 'styleLight override block');
  assert.ok(html.includes(':host(.atcb-dark){--btn-background: #000;}'), 'styleDark override block');
  // (the custom style falls back to the default shell css: a style-less shell would
  // flash unstyled before the external file arrives - the client shows a placeholder)
  const evil = atcb_generate_ssr_html({ name: 'X', 'custom-css': 'javascript:alert(1)' });
  assert.ok(!evil.includes('<link'), 'scheme allowlist blocks hostile css urls');
  assert.throws(() => atcb_generate_ssr_html({ name: 'X', styleLight: '--x: 1; }</style><script>dummy</script>' }), /script/i, 'script tags are rejected in every field');
  assert.throws(() => atcb_generate_ssr_html({ name: 'X', customLabels: '{"label.addtocalendar":"\\u003cscr\\u0069pt>dummy"}' }), /script/i, 'JSON escapes cannot bypass the field policy');
});

test('S-17b: both SSR renderers guard inline stylesheet overrides and retain ordinary declarations', async () => {
  const incomplete = '--boundary-note: "Incomplete </StYlE';
  const light = '--btn-background: #2f4377; --label: "3 < 5";';
  const dark = '--btn-background: #000;';

  for (const render of [atcb_generate_ssr_html, atcb_generate_ssr_html_async]) {
    const lightShell = await render({ name: 'X', 'style-light': light, 'style-dark': incomplete });
    assert.ok(lightShell.includes(`:host{${light}}`));
    assert.ok(!lightShell.includes(':host(.atcb-dark){--boundary-note:'));
    assert.ok(lightShell.includes('style-dark="--boundary-note: &quot;Incomplete &lt;/StYlE"'));

    const darkShell = await render({ name: 'X', 'style-light': incomplete, 'style-dark': dark });
    assert.ok(darkShell.includes(`:host(.atcb-dark){${dark}}`));
    assert.ok(!darkShell.includes(':host{--boundary-note:'));
  }
});

test('S-18: non-splitted button with hideTextLabelButton drops the text span and adds the atcb-no-text class', () => {
  const html = atcb_generate_ssr_html({ name: 'X', options: ['apple', 'google'], hideTextLabelButton: true, identifier: 's18' });
  // the button carries the atcb-no-text class (mirrors the client template)
  assert.ok(html.includes('atcb-button atcb-no-text"'), 'atcb-no-text class on the button');
  // no text span is rendered (the client omits it when hideTextLabelButton is set)
  assert.ok(!html.includes('part="atcb-button-text"'), 'no text span with hideTextLabelButton');
  // the chevron div is also dropped (client rule: chevron needs the text label).
  // match the rendered div, not the css class definition (which always exists).
  assert.ok(!html.includes('class="atcb-chevron"'), 'no chevron div with hideTextLabelButton');
  // the trigger icon stays
  assert.ok(html.includes('class="atcb-icon atcb-icon-trigger"'), 'trigger icon still rendered');
});

test('S-19: buttonsList sorts options alphabetically to match the client decorate-options sort', () => {
  // provide options in a non-alphabetical order; the client sorts them in
  // decorate-options, so the shell must paint in the same order to avoid a
  // visual reorder on hydration
  const html = atcb_generate_ssr_html({ name: 'X', options: ['yahoo', 'apple', 'google'], buttonsList: true, identifier: 's19' });
  // the singleton ids follow the painted order; assert on those (the css also
  // contains icon class definitions that would confuse a naive indexOf)
  const idApple = html.indexOf('atcb-btn-s19-apple');
  const idGoogle = html.indexOf('atcb-btn-s19-google');
  const idYahoo = html.indexOf('atcb-btn-s19-yahoo');
  assert.ok(idApple > -1 && idGoogle > -1 && idYahoo > -1, 'all three singleton ids present');
  assert.ok(idApple < idGoogle && idGoogle < idYahoo, 'singleton ids in alphabetical order (apple, google, yahoo)');
});

test('S-20: pastDateHandling=hide omits the shell only when all dates are past', () => {
  const past = atcb_generate_ssr_html({ name: 'Past', startDate: '2020-01-01', pastDateHandling: 'hide' });
  assert.ok(!past.includes('<template shadowrootmode="open">'), 'an all-past event gets no SSR placeholder');
  assert.ok(past.includes('past-date-handling="hide"'), 'host config remains for client initialization');

  const mixed = atcb_generate_ssr_html({
    name: 'Mixed',
    dates: [{ startDate: '2020-01-01' }, { startDate: '2050-01-01' }],
    pastDateHandling: 'hide',
  });
  assert.ok(mixed.includes('<template shadowrootmode="open">'), 'a mixed series keeps its placeholder');

  const disabled = atcb_generate_ssr_html({ name: 'Past', startDate: '2020-01-01', pastDateHandling: 'disable' });
  assert.ok(disabled.includes('<template shadowrootmode="open">'), 'disable remains a client-side concern');
});

test('S-21: dynamic SSR dates accept only today or ISO dates with a bounded numeric offset', () => {
  const valid = atcb_generate_ssr_html({ name: 'Past', startDate: '2020-01-01+0001', pastDateHandling: 'hide' });
  assert.ok(!valid.includes('<template shadowrootmode="open">'), 'a valid offset date participates in past-date handling');

  for (const startDate of ['2020-01-01+', '2020-01-01+12345', '2020-01-01+1x', '2020-01-01+1+2', '2020-1-01']) {
    const invalid = atcb_generate_ssr_html({ name: 'Invalid', startDate, pastDateHandling: 'hide' });
    assert.ok(invalid.includes('<template shadowrootmode="open">'), `invalid dynamic date ${startDate} is ignored by SSR date math`);
  }
});

test('S-22: group overview renders one select and two event skeleton blocks', () => {
  const html = atcb_generate_ssr_html({ prokey: 'group-key', groupOverview: true });
  assert.ok(hasGroupOverviewSkeleton(html), 'inert overview skeleton wrapper');
  assert.strictEqual((html.match(/<div class="[^"]*\batcb-ssr-group-overview-select\b[^"]*"><\/div>/g) || []).length, 1, 'one select placeholder');
  assert.strictEqual((html.match(/<div class="[^"]*\batcb-ssr-group-overview-entry\b[^"]*"><\/div>/g) || []).length, 2, 'two event placeholders');
  assert.ok(!/<(?:a|button|select)\b/.test(html), 'skeleton contains no interactive controls');

  const past = atcb_generate_ssr_html({ prokey: 'group-key', groupOverview: true, startDate: '2020-01-01', pastDateHandling: 'hide' });
  assert.ok(hasGroupOverviewSkeleton(past), 'event-level past-date hiding does not suppress the separate group-range skeleton');

  const hidden = atcb_generate_ssr_html({ prokey: 'group-key', groupOverview: true, hidden: true });
  assert.ok(hidden.includes('class="atcb-initialized atcb-hidden"'), 'hidden still suppresses the group shell content');
  assert.ok(!hasGroupOverviewSkeleton(hidden), 'hidden group emits no visible skeleton');

  const regular = atcb_generate_ssr_html({ name: 'Regular event', groupOverview: true });
  assert.ok(!hasGroupOverviewSkeleton(regular), 'group-overview without a PRO key keeps the regular shell');
  assert.ok(regular.includes('<button'), 'regular event still renders its button');
});

test('S-23: async SSR selects the group skeleton only for the client overview branch', async (t) => {
  let serverConfig = proEvtConfig({ public_event_overview: true });
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(serverConfig), { status: 200 }));

  const automatic = await atcb_generate_ssr_html_async({ prokey: PRO_EVT_KEY });
  assert.ok(hasGroupOverviewSkeleton(automatic), 'non-subscription public group renders its automatic overview skeleton');

  serverConfig = proEvtConfig({ public_event_overview: true, subscribe: true, icsFile: 'https://example.com/calendar.ics' });
  const subscription = await atcb_generate_ssr_html_async({ prokey: PRO_EVT_KEY });
  assert.ok(!hasGroupOverviewSkeleton(subscription), 'subscription group defaults to its calendar button');
  assert.ok(subscription.includes('<button'), 'subscription button is rendered');

  const optedIn = await atcb_generate_ssr_html_async({
    prokey: PRO_EVT_KEY,
    groupOverview: true,
    groupOverviewConfig: { type: 'cards' },
  });
  assert.ok(hasGroupOverviewSkeleton(optedIn), 'subscription opt-in renders the overview skeleton');
  assert.ok(optedIn.includes('group-overview="true"'), 'group overview control survives the closed PRO merge');
  assert.ok(optedIn.includes('group-overview-config="{&quot;type&quot;:&quot;cards&quot;}"'), 'overview config survives the closed PRO merge');

  for (const publicEventOverview of [false, undefined]) {
    serverConfig = proEvtConfig({ public_event_overview: publicEventOverview });
    const unavailable = await atcb_generate_ssr_html_async({ prokey: PRO_EVT_KEY, groupOverview: true });
    assert.ok(!hasGroupOverviewSkeleton(unavailable), `public_event_overview=${publicEventOverview} keeps the button`);
    assert.ok(unavailable.includes('<button'), 'non-overview PRO config renders its calendar button');
  }
});
