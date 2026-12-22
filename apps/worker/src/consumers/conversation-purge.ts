import { motivoDoErro } from '@na-regua/contracts'
import { purgeConversationHistory } from '@na-regua/core'
import { log } from '../logging.js'
import type { ConsumerDeps, ResultadoDoJob } from './types.js'

/**
 * Expurgo de corpos de conversa com mais de 30 dias — RNF-035, NR-062 US5.
 *
 * Payload irrelevante: o gatilho e o agendamento, nao o conteudo. Percorre
 * os tenants, monta `ExecutionContext` de job com `deps.now()` injetado e
 * chama o caso de uso. Segunda corrida no mesmo `now` apaga zero.
 *
 * Uma loja com problema nao para as outras — NR-272: o prazo de 30 dias vale
 * para cada uma, e a que falhou no comeco da lista deixaria todas as seguintes
 * com texto vencido. No fim o job FALHA se alguma falhou, e a fila repete.
 *
 * Nao instancia `Worker` do BullMQ — o `index.ts` cuida da fila.
 */
export async function consumirExpurgo(deps: ConsumerDeps): Promise<ResultadoDoJob> {
  const tenants = await deps.listTenantIds()
  let messagesDeleted = 0
  let conversationsClosed = 0
  let falharam = 0

  for (const tenantId of tenants) {
    try {
      const r = await purgeConversationHistory(
        { conversations: deps.conversations },
        {
          companyId: tenantId,
          userId: 'job',
          role: 'owner',
          channel: 'job',
          requestId: 'conversation-purge',
          now: deps.now(),
        },
      )
      messagesDeleted += r.messagesDeleted
      conversationsClosed += r.conversationsClosed
    } catch (erro) {
      falharam += 1
      log('error', 'expurgo de conversa falhou para uma loja', {
        companyId: tenantId,
        motivo: motivoDoErro(erro),
      })
    }
  }

  if (falharam > 0) {
    throw new Error(`Expurgo de conversa: ${falharam} de ${tenants.length} lojas falharam.`)
  }

  return {
    outcome: 'purged',
    detalhes: { messagesDeleted, conversationsClosed },
  }
}
