import path from 'node:path'
import type { NextConfig } from 'next'

/**
 * O mapa que leva o codigo minificado ao original — NR-403. So no build de
 * deploy que vai envia-lo ao Sentry: `scripts/source-maps.mjs` o apaga antes de
 * a imagem ficar pronta. Num build comum ele nem nasce, entao nao ha o que vazar.
 */
const hasSourceMaps = process.env.SOURCE_MAPS === 'yes'

const nextConfig: NextConfig = {
  productionBrowserSourceMaps: hasSourceMaps,
  experimental: { serverSourceMaps: hasSourceMaps },
  // Pacotes do workspace exportam TypeScript direto de src/ (padrao "internal
  // packages"): sem passo de build entre editar um pacote e ver no app.
  transpilePackages: [
    '@na-regua/ui',
    '@na-regua/contracts',
    '@na-regua/money',
    '@na-regua/observability',
  ],
  // A imagem de producao leva so o servidor e os arquivos que ele de fato
  // carrega (`.next/standalone`), e nao o node_modules inteiro — NR-238. A
  // raiz do rastreio e a do monorepo, para os pacotes do workspace entrarem.
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../..'),
}

export default nextConfig
