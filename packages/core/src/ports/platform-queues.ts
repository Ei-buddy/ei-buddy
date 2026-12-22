import type { FailedJob, NomeDeFila, PlatformQueue } from '@na-regua/contracts'

/** As filas do worker vistas de fora — RNF-062. Quem fala com o Redis e a api. */
export type PlatformQueues = {
  overview(): Promise<{
    readonly queues: readonly PlatformQueue[]
    readonly failed: readonly Omit<FailedJob, 'companyName'>[]
  }>
  /** `false` quando o pedido ja nao esta entre os que falharam. */
  retry(queue: NomeDeFila, id: string): Promise<boolean>
  discard(queue: NomeDeFila, id: string): Promise<boolean>
}
