import { defineConfig } from 'vitest/config'

/**
 * Piso de cobertura — RNF-068. `criarModeloReal` fala com a OpenAI e fica
 * isolada em `buddy-brain.ts`; os testes do laço usam o modelo dublê do
 * Mastra. De `eval/` só entram os testes do executor, também com o dublê: os casos
 * rodam com o modelo real por `pnpm eval --run`, e nunca por aqui.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'eval/**/*.test.ts'],
    setupFiles: ['eval/no-network.setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text-summary'],
      exclude: ['src/index.ts', 'src/test-support/**', '**/*.test.ts'],
      include: ['src/**/*.ts'],
      thresholds: {
        statements: 70,
        branches: 70,
        functions: 70,
        lines: 70,
      },
    },
  },
})
