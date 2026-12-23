import type { UsageRecorder } from '../ports/usage-events.js'
import { recordServerUsageEvent, type UsageEventsDeps } from './record-usage-events.js'

/**
 * O que os casos de uso recebem para contar o que aconteceu — FR-030.
 *
 * Existe para `record` nao devolver promessa: assim nenhuma operacao consegue
 * esperar pela medicao por engano. O que ainda esta sendo conferido fica aqui, e
 * so quem encerra o processo espera.
 */
export function createUsageRecorder(
  deps: UsageEventsDeps,
): UsageRecorder & { settle(timeoutMs: number): Promise<void> } {
  const pending = new Set<Promise<void>>()
  return {
    record: ({ companyId, userId, now, requestedAt }, name) => {
      const recording = recordServerUsageEvent(deps, { companyId, userId }, name, now, requestedAt)
      pending.add(recording)
      void recording.finally(() => pending.delete(recording))
    },
    settle: async (timeoutMs) => {
      let timer: NodeJS.Timeout | undefined
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
      })
      await Promise.race([Promise.all(pending), deadline])
      clearTimeout(timer)
    },
  }
}
