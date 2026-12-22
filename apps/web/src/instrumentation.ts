import type { Instrumentation } from 'next'

/**
 * Erro inesperado no servidor do Next — NR-403.
 *
 * O `import` fica dentro do `if` porque o Next compila este arquivo tambem para o
 * ambiente sem Node, onde o resto nao carrega.
 */

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { logErrorReportingState } = await import('@/lib/error-report-server')
  logErrorReportingState()
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { reportServerError } = await import('@/lib/error-report-server')
  await reportServerError(error, request, context)
}
