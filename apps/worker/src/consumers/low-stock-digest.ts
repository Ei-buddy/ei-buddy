import { motivoDoErro } from '@na-regua/contracts'
import { sendLowStockDigest } from '@na-regua/core'
import { log } from '../logging.js'
import type { ConsumerDeps, ResultadoDoJob } from './types.js'

/**
 * O resumo diario de estoque baixo, loja a loja — US-013, RF-026, NR-272.
 *
 * Uma loja com problema nao para as outras, e o job NAO falha por causa de
 * e-mail: tentar de novo em segundos com a mesma senha recusada nao muda nada, e
 * o que nao foi avisado hoje entra no resumo de amanha.
 */
export async function consumirResumoDeEstoque(deps: ConsumerDeps): Promise<ResultadoDoJob> {
  if (deps.estoqueBaixo === undefined) {
    return { outcome: 'skipped', detalhes: { motivo: 'worker sem banco' } }
  }

  const tenants = await deps.listTenantIds()
  const conta = { avisadas: 0, produtos: 0, falharam: 0 }

  for (const companyId of tenants) {
    try {
      const r = await sendLowStockDigest(deps.estoqueBaixo, {
        companyId,
        userId: 'job',
        role: 'owner',
        channel: 'job',
        requestId: 'low-stock-digest',
        now: deps.now(),
      })
      if (r.desfecho === 'enviado') {
        conta.avisadas += 1
        conta.produtos += r.produtos
      }
    } catch (erro) {
      conta.falharam += 1
      log('warn', 'resumo de estoque baixo nao saiu', { companyId, motivo: motivoDoErro(erro) })
    }
  }

  return { outcome: 'digested', detalhes: { empresas: tenants.length, ...conta } }
}
