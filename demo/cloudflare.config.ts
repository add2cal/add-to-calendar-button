import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'add-to-calendar-button',
    entrypoint: '@astrojs/cloudflare/entrypoints/server',
    compatibilityDate: '2026-05-27',
    compatibilityFlags: ['global_fetch_strictly_public', 'nodejs_compat', 'assets_navigation_has_no_effect'],
    assets: { notFoundHandling: '404-page' },
    workersDev: false,
    previewUrls: true,
    logpush: true,
    observability: { enabled: false },
  },
});
