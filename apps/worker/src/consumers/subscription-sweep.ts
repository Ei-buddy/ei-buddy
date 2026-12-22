import { motivoDoErro } from '@na-regua/contracts'
import { sweepSubscription } from '@na-regua/core'
import { log } from '../logging.js'
import type { ConsumerDeps, ResultadoDoJob } from './types.js'

/**
 * Varredura das assinaturas — RF-111, RF-116, RF-117, NR-063, NR-262.
 *
 * Mesmo molde do expurgo de conversa (NR-062): percorre os tenants com
 * `list_company_ids()` e chama o caso de uso uma vez por empresa, cada uma sob
 * o proprio `withTenant`. A leitura ampla fica na funcao `SECURITY DEFINER`,
 * que so devolve uuids; toda ESCRITA continua sob RLS.
 *
 * ## Sem assinatura configurada, a varredura nao roda
 *
 * `deps.assinatura` e `undefined` quando os prazos nao estao no ambiente — sao
 * a QST-002. Varrer sem politica exigiria inventar quantos dias dura o teste,
 * e o job estaria bloqueando lojas por um numero que ninguem escolheu. Melhor
 * nao varrer e dizer que nao varreu.
 *
 * ## Uma loja com problema nao para as outras
 *
 * A falha de uma (o Asaas nao respondeu por ela, por exemplo) e contada e
 * registrada, e a volta continua. No fim o job FALHA se alguma falhou: a fila
 * tenta de novo com espera crescente, e repetir e seguro — quem ja foi tratada
 * nao muda, e o aviso ja enviado nao sai duas vezes.
 *
 * E-mail que nao saiu NAO faz o job falhar: tentar de novo em segundos com a
 * mesma senha recusada nao muda nada, e amanha a varredura tenta outra vez.
 */
export async function consumirVarreduraDeAssinatura(deps: ConsumerDeps): Promise<ResultadoDoJob> {
  if (deps.assinatura === undefined) {
    return { outcome: 'skipped', detalhes: { motivo: 'prazos de assinatura nao configurados' } }
  }

  const tenants = await deps.listTenantIds()
  const conta = { restringidas: 0, liberadas: 0, avisadas: 0, avisosComFalha: 0, falharam: 0 }

  for (const tenantId of tenants) {
    try {
      const r = await sweepSubscription(deps.assinatura, {
        companyId: tenantId,
        userId: 'job',
        role: 'owner',
        channel: 'job',
        requestId: 'subscription-sweep',
        now: deps.now(),
      })

      if (r.mudou && r.status === 'restricted') conta.restringidas += 1
      if (r.mudou && r.status === 'active') conta.liberadas += 1
      if (r.envio === 'enviado') conta.avisadas += 1
      if (r.envio === 'falhou') {
        conta.avisosComFalha += 1
        log('warn', 'aviso da mensalidade nao saiu', {
          companyId: tenantId,
          aviso: r.aviso?.kind,
          motivo: r.motivoDaFalha,
        })
      }
    } catch (erro) {
      conta.falharam += 1
      log('error', 'varredura da assinatura falhou para uma loja', {
        companyId: tenantId,
        motivo: motivoDoErro(erro),
      })
    }
  }

  if (conta.falharam > 0) {
    throw new Error(
      `Varredura das assinaturas: ${conta.falharam} de ${tenants.length} lojas falharam.`,
    )
  }

  return { outcome: 'swept', detalhes: { empresas: tenants.length, ...conta } }
}
