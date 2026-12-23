import { join } from 'node:path'
import { defineConfig } from '@playwright/test'
import campaign from '../../playwright.config'
import { JOURNEYS, SCREENS, idsOf } from '../../matrix'

/** A campanha de mentira do `campaign.spec.ts`: as mesmas telas, sem servidor nenhum. */
const outputDir = process.env.QA_SELF_TEST_OUTPUT
if (outputDir === undefined) throw new Error('Quem roda isto é o campaign.spec.ts.')

const { webServer: _webServer, grep: _grep, ...settings } = campaign

export default defineConfig({
  ...settings,
  testDir: __dirname,
  testMatch: `${process.env.QA_SELF_TEST_FIXTURE}.fixture.ts`,
  outputDir: join(outputDir, 'results'),
  timeout: 30_000,
  reporter: [
    [
      '../../reporter.ts',
      {
        outputDir: join(outputDir, 'report'),
        journeys: idsOf(JOURNEYS),
        screens: idsOf(SCREENS),
        partial: false,
      },
    ],
  ],
})
