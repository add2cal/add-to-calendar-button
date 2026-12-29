import { screenReader, voiceOver } from '@guidepup/guidepup';
import { screenReaderTest, type ScreenReaderPlaywright } from '@guidepup/playwright';
import { applicationIdMap } from '@guidepup/playwright/lib/applicationIdMap.js';
import { navigateVoiceOverToWebContent } from '@guidepup/playwright/lib/navigateVoiceOverToWebContent.js';
import { withVoiceOverSession } from './voiceover-session.js';

// Guidepup's default fixture stops and starts VoiceOver between consecutive tests.
// Share only the OS process. Playwright still creates a fresh page for every case.
export const voiceOverTest = screenReaderTest.extend<object, { voiceOverSession: typeof screenReader }>({
  voiceOverSession: [
    async ({ browserName }, use) => {
      if (browserName !== 'webkit' || !voiceOver.default()) throw new Error('VoiceOver tests require macOS and WebKit.');
      await withVoiceOverSession(screenReader, () => use(screenReader));
    },
    { scope: 'worker' },
  ],
  screenReader: async ({ page, voiceOverSession }, use) => {
    await voiceOverSession.clearSpokenPhraseLog();
    await voiceOverSession.clearItemTextLog();
    // Use the pinned Playwright adapter's real item-chooser navigation for this page.
    const navigateToWebContent: ScreenReaderPlaywright['navigateToWebContent'] = ({ capture } = {}) => navigateVoiceOverToWebContent({ voiceOver, page, applicationId: applicationIdMap.webkit, capture });
    try {
      await use(Object.assign(voiceOverSession, { navigateToWebContent }));
    } finally {
      Reflect.deleteProperty(voiceOverSession, 'navigateToWebContent');
    }
  },
});
