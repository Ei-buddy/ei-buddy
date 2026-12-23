const path = require('node:path')

/* O preset do jest-expo importa o `expo-modules-core`, que e dependencia do
   `expo` e, com o pnpm, nao fica ao alcance dele. */
const expoModulesCore = path.dirname(
  require.resolve('expo-modules-core/package.json', {
    paths: [path.dirname(require.resolve('expo/package.json'))],
  }),
)

/**
 * Testes de TELA do app. A logica (`src/**\/*.test.ts`) continua no vitest: o
 * React Native so roda com o preset do Jest que o Expo mantem.
 *
 * @type {import('jest').Config}
 */
module.exports = {
  preset: 'jest-expo',
  /* O grosso do tempo sem cache e transformar o React Native. O padrao guarda
     no temporario do sistema, que a CI nao consegue reaproveitar. */
  cacheDirectory: '<rootDir>/node_modules/.cache/jest',
  /* A primeira renderizacao de cada arquivo carrega o React Native inteiro. */
  testTimeout: 20_000,
  /* `testMatch` com `<rootDir>` nao acha nada no Windows quando o caminho tem
     uma pasta comecada em ponto; por isso a pasta vai em `roots`. */
  roots: ['<rootDir>/test/screens'],
  testMatch: ['**/*.test.tsx'],
  setupFilesAfterEnv: ['<rootDir>/test/jest/setup.ts'],
  resolver: '<rootDir>/jest.resolver.js',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^expo-modules-core(.*)$': `${expoModulesCore}$1`,
  },
}
