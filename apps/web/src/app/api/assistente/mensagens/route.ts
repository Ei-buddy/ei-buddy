import type { NextRequest } from 'next/server'
import { corpoDe, encaminhar } from '@/lib/bff'

/**
 * Mensagem ao assistente — canal `app`, NR-254.
 *
 * O turno do agente segura o pedido ate o modelo terminar: 5 a 15 s no caso
 * comum, mais quando ele encadeia ferramentas. Os 10 s padrao do BFF cortavam
 * a resposta no meio e a tela mostrava "nao carregou" para um turno que deu
 * certo (e pode ter gravado o historico). 45 s fica acima do pior caso medido
 * na analise de infra do agente e abaixo da paciencia de quem esta olhando.
 */
const ESPERA_DO_TURNO_MS = 45_000

export async function POST(request: NextRequest) {
  return encaminhar('/agent/messages', {
    method: 'POST',
    body: await corpoDe(request),
    timeoutMs: ESPERA_DO_TURNO_MS,
  })
}
