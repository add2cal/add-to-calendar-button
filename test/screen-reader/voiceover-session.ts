import type { ScreenReaderPlaywright } from '@guidepup/playwright';

function isLaunchTimeout(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const { code, path } = cause as NodeJS.ErrnoException;
    if (code === 'ETIMEDOUT' && path === '/usr/bin/osascript') return true;
  }
  return false;
}

export async function withVoiceOverSession(reader: Pick<ScreenReaderPlaywright, 'start' | 'stop'>, use: () => Promise<void>) {
  // Guidepup cleans up a failed start. Give macOS time to settle before one more launch.
  const start = () => reader.start({ capture: 'initial' });
  try {
    await start();
  } catch (error) {
    if (!isLaunchTimeout(error)) throw error;
    console.warn('VoiceOver launch timed out. Retrying startup once in 5 seconds.');
    await new Promise((resolve) => setTimeout(resolve, 5000));
    await start();
  }
  try {
    await use();
  } finally {
    await reader.stop();
  }
}
