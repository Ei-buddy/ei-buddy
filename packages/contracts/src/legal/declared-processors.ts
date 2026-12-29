/**
 * Os operadores de dados que a Politica de Privacidade no ar cita pelo nome.
 *
 * O envio de erros em producao so liga com `Sentry` aqui (spec 014, FR-035).
 * MUDE ISTO NO MESMO COMMIT EM QUE MUDAR O TEXTO: um teste do web compara os
 * dois, nos dois sentidos.
 *
 * Num arquivo sem import nenhum, com entrada propria no `package.json`: e o que
 * o site consegue ler em tempo de execucao. O bundler do Next nao resolve os
 * imports `.js` do resto do pacote (`apps/web/src/lib/legal.ts`).
 */
export const OPERADORES_DECLARADOS: readonly string[] = ['Sentry', 'PostHog']
