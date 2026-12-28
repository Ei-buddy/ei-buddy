/**
 * A matriz da campanha — FR-008 da spec 015. O relatorio nasce daqui: celula sem
 * teste aparece como "nao coberta", e so some quando alguem escreve o teste.
 */
export const JOURNEYS = {
  'primeira-venda': 'Cadastro até a primeira venda',
  pdv: 'PDV',
  cobranca: 'Cobrar o cliente',
  nota: 'Emitir nota',
  buddy: 'Conversar com o Buddy',
} as const

export const CONDITIONS = {
  'caminho-feliz': 'Caminho feliz',
  'dado-invalido': 'Dado inválido',
  'provedor-fora': 'Provedor fora',
  'internet-lenta': 'Internet lenta',
  'clique-duplo': 'Clique duplo',
  'sessao-vencida': 'Sessão vencida',
  'duas-abas': 'Duas abas',
} as const

/** Cada tela e um `project` do Playwright, com o mesmo nome. */
export const SCREENS = {
  desktop: 'Desktop',
  celular: 'Celular Android',
} as const

/** Fora das cinco jornadas, cada tela do site so abre e e conferida — NR-428. */
export const SCREEN_SWEEP = 'demais-telas'

export type JourneyId = keyof typeof JOURNEYS
export type SelectionId = JourneyId | typeof SCREEN_SWEEP
export type ConditionId = keyof typeof CONDITIONS
export type ScreenId = keyof typeof SCREENS

export const idsOf = <T extends object>(names: T): (keyof T)[] => Object.keys(names) as (keyof T)[]
