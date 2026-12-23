/** Como o modelo dublê da campanha se comporta agora — NR-427. */

const MODEL_STATES = {
  up: 'responde na hora',
  down: 'fora do ar em toda etapa',
  'down-after-tool': 'cai ao escrever a resposta, depois de a ferramenta ter rodado',
  held: 'pensa até o estado mudar',
} as const

export type ModelState = keyof typeof MODEL_STATES

export const isModelState = (value: unknown): value is ModelState =>
  typeof value === 'string' && Object.hasOwn(MODEL_STATES, value)

export type ModelSwitch = {
  set(state: ModelState): void
  /** `affected`: quantas etapas o estado atual já derrubou ou segurou. */
  read(): { readonly state: ModelState; readonly affected: number }
  beforeAnswer(step: { readonly isAfterTool: boolean }): Promise<void>
}

export function createModelSwitch(): ModelSwitch {
  let state: ModelState = 'up'
  let affected = 0
  let release = () => {}
  let released = Promise.resolve()

  return {
    set: (next) => {
      state = next
      affected = 0
      release()
      if (next === 'held') released = new Promise((resolve) => (release = resolve))
    },
    read: () => ({ state, affected }),
    beforeAnswer: async ({ isAfterTool }) => {
      const isDown = state === 'down' || (state === 'down-after-tool' && isAfterTool)
      if (!isDown && state !== 'held') return
      affected += 1
      if (isDown) throw new Error('O modelo dublê está fora do ar.')
      await released
    },
  }
}
