/**
 * O par do `resolveRequest` do metro.config.js: os pacotes do monorepo importam
 * no estilo NodeNext (`./x.js` apontando para `x.ts`), e o Jest nao entende.
 */
module.exports = (request, options) => {
  if (request.startsWith('.') && request.endsWith('.js')) {
    for (const extension of ['.ts', '.tsx']) {
      try {
        return options.defaultResolver(request.slice(0, -3) + extension, options)
      } catch {
        /* nao existe com esta extensao: tenta a proxima */
      }
    }
  }
  return options.defaultResolver(request, options)
}
