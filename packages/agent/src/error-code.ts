/**
 * O que um erro inesperado pode dizer no log — RNF-034.
 *
 * So o codigo: a mensagem, a causa e o `detail` do Postgres citam valores da
 * linha.
 */
export function errorCode(erro: unknown): string {
  const code = (erro as { readonly code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : 'desconhecido'
}
