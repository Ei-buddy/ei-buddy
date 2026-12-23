import type { UsageEventNameFrom, UsageEventRecord } from '@na-regua/contracts'
import type { UsageMoment, UsageRecorder, UsageSubject } from '../ports/usage-events.js'
import { createUsageRecorder } from './usage-recorder.js'

/**
 * A medicao em memoria, com o registrador de verdade por dentro: o teste le o que
 * SAIRIA, e nao que uma funcao foi chamada.
 */
export class InMemoryUsage implements UsageRecorder {
  private readonly sent: UsageEventRecord[] = []
  private readonly recorder: ReturnType<typeof createUsageRecorder>

  constructor(
    isMeasured: (subject: UsageSubject, at: Date) => Promise<boolean> = async () => true,
  ) {
    this.recorder = createUsageRecorder({
      usageEvents: { isOn: true, send: (event) => void this.sent.push(event) },
      usageMeasurement: { isMeasured },
    })
  }

  record(moment: UsageMoment, name: UsageEventNameFrom<'server'>): void {
    this.recorder.record(moment, name)
  }

  async events(): Promise<readonly UsageEventRecord[]> {
    await this.recorder.settle(1_000)
    return this.sent
  }

  async names(): Promise<readonly string[]> {
    return (await this.events()).map((event) => event.name)
  }
}
