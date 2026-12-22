import { buildConferenciaDeps, shutdown } from '../composition.js'
import { conferirIntegracoes } from '../conferir-integracoes.js'

/**
 * Confere (e liga) o que depende de terceiros — NR-263.
 *
 *   pnpm --filter @na-regua/api conferir:integracoes
 *
 * Uma linha por achado: `nivel <tab> titulo <tab> detalhe`. Quem transforma em
 * aviso do GitHub e o workflow. Sai com 1 quando ha erro; quem chama decide se
 * isso reprova — no deploy, nao: a versao nova ja esta no ar e saudavel, e
 * reverter o codigo nao conserta uma senha.
 */
const achados = await conferirIntegracoes(buildConferenciaDeps())
for (const a of achados) {
  console.info(`conferencia\t${a.nivel}\t${a.titulo}\t${a.detalhe.replace(/\s+/gu, ' ')}`)
}
await shutdown()
process.exit(achados.some((a) => a.nivel === 'erro') ? 1 : 0)
