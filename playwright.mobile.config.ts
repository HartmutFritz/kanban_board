import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

export default defineConfig(base, {
  testDir: './tests/mobile',
  projects: [
    { name: 'android-chromium', use: { ...devices['Pixel 7'], browserName: 'chromium' } },
    {
      name: 'ios-webkit',
      use: { ...devices['iPhone 13'], browserName: 'webkit', launchOptions: {} },
    },
  ],
});
