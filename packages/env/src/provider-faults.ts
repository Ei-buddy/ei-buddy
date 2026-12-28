import { z } from 'zod'

/**
 * Queda e lentidao simuladas nos provedores falsos — NR-422, spec 015 FR-013.
 *
 * So `1` liga. Qualquer outro valor conta como desligado, em vez de derrubar o
 * processo: a variavel e de teste, e erro de digitacao nela nao pode tirar o
 * sistema do ar nem quebrar provedor nenhum.
 */
export const providerFaultsEnvShape = {
  PROVIDER_FAULTS: z
    .string()
    .optional()
    .transform((v) => v?.trim() === '1'),
}

/** Em producao, ligada, o processo nao sobe: quem a escreveu la precisa saber. */
export const providerFaultsAllowed = (env: {
  readonly NODE_ENV: string
  readonly PROVIDER_FAULTS: boolean
}): boolean => env.NODE_ENV !== 'production' || !env.PROVIDER_FAULTS

export const PROVIDER_FAULTS_REFUSAL = {
  path: ['PROVIDER_FAULTS'],
  message: 'nao pode ser ligada em producao. Apague a variavel do servidor.',
}
