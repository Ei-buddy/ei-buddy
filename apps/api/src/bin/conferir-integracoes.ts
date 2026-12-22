import { buildConferenciaDeps, buildEnsaioDeps, shutdown } from '../composition.js'
import { type Achado, conferirIntegracoes } from '../conferir-integracoes.js'
import { ensaiarMensalidade } from '../ensaio-da-mensalidade.js'

/**
 * Confere (e liga) o que depende de terceiros — NR-263.
 *
 *   pnpm --filter @na-regua/api conferir:integracoes
 *   pnpm --filter @na-regua/api conferir:integracoes --ensaiar
 *
 * `--ensaiar` (NR-268) percorre tambem a mensalidade inteira no Asaas de TESTE:
 * assina, gera o Pix, troca de plano, paga e cancela. So com chave de sandbox.
 *
 * Uma linha por achado: `nivel <tab> titulo <tab> detalhe`. Quem transforma em
 * aviso do GitHub e o workflow. Sai com 1 quando ha erro; quem chama decide se
 * isso reprova — no deploy, nao: a versao nova ja esta no ar e saudavel, e
 * reverter o codigo nao conserta uma senha.
 */
const achados: Achado[] = [...(await conferirIntegracoes(buildConferenciaDeps()))]
if (process.argv.includes('--ensaiar')) {
  const deps = buildEnsaioDeps()
  achados.push(
    ...(deps === undefined
      ? [
          {
            nivel: 'erro' as const,
            titulo: 'Ensaio da mensalidade',
            detalhe: 'Falta o secret ASAAS_API_KEY (de sandbox) neste ambiente.',
          },
        ]
      : await ensaiarMensalidade(deps)),
  )
}
for (const a of achados) {
  console.info(`conferencia\t${a.nivel}\t${a.titulo}\t${a.detalhe.replace(/\s+/gu, ' ')}`)
}
await shutdown()
process.exit(achados.some((a) => a.nivel === 'erro') ? 1 : 0)
