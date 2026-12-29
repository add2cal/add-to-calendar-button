# Real screen-reader tests

Nine scenarios run with Guidepup against the built component: the default trigger,
dropdown and modal lists with force-overlay off/on, multi-date Google selection,
the CTA form, modal RSVP, and inline RSVP. Each test uses real keyboard/screen-reader
input and checks speech as well as browser state. PRO configuration and seat counts
are mocked; calendar navigation is captured. No live RSVP/CTA submissions are made.

## Running

These tests run through the separate `npm run test:screen-reader` command. The smoke,
extended, full, and release commands do not start a screen reader. Reader runs require
a supported OS:

- macOS: VoiceOver and headed Playwright WebKit.
- Windows: NVDA and headed Playwright Chromium.

After `npm ci`, prepare the machine once:

```sh
npx guidepup setup
npx guidepup install
npx playwright install webkit chromium
npm run test:screen-reader
```

On a personal Mac, prefer the [manual VoiceOver setup](https://www.guidepup.dev/docs/guides/manual-voiceover-setup)
for Accessibility/Automation permissions and AppleScript control. Do not disable
System Integrity Protection. `npx guidepup setup --macos-ignore-tcc-db` configures
preferences without editing the permission databases; manual permissions are still
required. Tests take over the active desktop, so do not use it during a run.

If Guidepup cannot link its preferences under `~/Library/Group Containers/` with an
`EPERM` error, check Full Disk Access for the terminal/IDE launching Node and restart
that application after changing permissions. A setup failure is a failed run, never
treated as passing accessibility coverage.

Run setup before tests on disposable CI machines, using `npx guidepup setup --ci`.
Re-run `npx guidepup install` after upgrading Guidepup so its assets match the pinned
package manifest. Keep the OS/screen-reader language in English.

## CI

The PR/publish workflow runs `test:release` across both Chrome binaries on Linux and
adds `test:screen-reader` on both reader platforms. PRs targeting `dev` run only smoke
tests; PRs targeting `main` run all release jobs; publishing depends on all of them
passing.

For development, after building, list all nine cases with:

```sh
npx playwright test --config playwright.screen-reader.config.ts --list
```

For a focused diagnostic run, use `--grep SR-03 --reporter=list`; the normal reporter
deliberately rejects partial runs, skips, and missing cases. Never override it in CI.

## Assertions and diagnostics

- One worker, no scenario retries, bounded navigation, and an overall timeout.
- VoiceOver starts once per worker. Each scenario gets a new page and clears the speech
  and item logs. If Guidepup reports an `osascript` launch timeout, setup waits five
  seconds and tries once more. Other errors and repeated timeouts fail the run.
  The fixture uses the pinned Guidepup Playwright adapter's WebKit navigation helper.
  Check those imports when upgrading the adapter. NVDA starts fresh for each scenario.
- Expected count: **9 per platform**, **18 across both CI reader jobs**.
- Speech checkpoints isolate each assertion without erasing earlier diagnostics.
- Tests use Tab/Shift+Tab, activation, Escape, and the screen-reader reading cursor.
- Do not replace navigation with `locator.focus()`, scripted clicks, or DOM-only
  assertions: those can bypass the accessibility failure under test.
- Failures retain Playwright traces/screenshots and speech/item logs under
  `test-results/screen-reader/`; the HTML report is in `playwright-report/`.
- Changes to spoken wording should be reviewed for meaning, not accepted blindly.

This supplements the axe suite. It does not test visual contrast, all styling
variants, JAWS, or mobile assistive technology.
