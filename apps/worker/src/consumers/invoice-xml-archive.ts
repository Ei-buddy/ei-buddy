import { archiveInvoiceXml } from '@na-regua/core'
import type { ConsumerDeps, ResultadoDoJob } from './types.js'

/**
 * Baixa e guarda o XML das notas que ainda so tem o endereco — RNF-037, NR-267.
 *
 * Payload irrelevante: o gatilho e o agendamento. Percorre as lojas, e uma que
 * falha (sem token, banco lento) nao impede as outras: o que ficou pendente e
 * tentado na volta seguinte, porque a pendencia mora na linha da nota, e nao no
 * job.
 *
 * Com falha, o job LANCA no fim: o que deu certo ja esta guardado, e a falha
 * precisa aparecer no log agregado (RNF-062) em vez de virar um "concluido".
 */
export async function consumirGuardaDoXml(deps: ConsumerDeps): Promise<ResultadoDoJob> {
  if (deps.xml === undefined) {
    return { outcome: 'skipped', detalhes: { motivo: 'sem provedor de onde baixar o XML' } }
  }

  let guardados = 0
  let aindaSemArquivo = 0
  let falhas = 0

  for (const companyId of await deps.listTenantIds()) {
    try {
      const r = await archiveInvoiceXml(deps.xml, {
        companyId,
        userId: 'job',
        role: 'owner',
        channel: 'job',
        requestId: 'invoice-xml-archive',
        now: deps.now(),
      })
      guardados += r.stored
      aindaSemArquivo += r.notReady
      falhas += r.failed
    } catch {
      falhas += 1
    }
  }

  if (falhas > 0) {
    throw new Error(
      `Guarda do XML: ${falhas} arquivo(s) nao baixaram, ${guardados} guardado(s). ` +
        'O que faltou fica pendente e e tentado de novo.',
    )
  }
  return { outcome: 'archived', detalhes: { guardados, aindaSemArquivo } }
}
