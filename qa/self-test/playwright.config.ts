import { join } from 'node:path'
import { defineConfig } from '@playwright/test'
import campaign from '../playwright.config'

/** Os testes da propria campanha: `pnpm qa:test`. Nao precisam de banco nem de api. */
const { webServer: _webServer, grep: _grep, ...settings } = campaign

export default defineConfig({
  ...settings,
  testDir: __dirname,
  outputDir: join(__dirname, '../output/self-test'),
  reporter: 'list',
  retries: 0,
  timeout: 300_000,
  use: { ...settings.use, video: 'off', screenshot: 'off' },
})
