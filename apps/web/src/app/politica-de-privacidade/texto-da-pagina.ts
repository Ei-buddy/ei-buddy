import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * O texto que a pagina mostra, lido da arvore do TSX — usado pelos testes.
 *
 * Comentario e atributo ficam de fora: citar um operador num comentario nao o
 * informa a ninguem.
 */
export function textoDaPagina(): string {
  const caminho = fileURLToPath(new URL('./page.tsx', import.meta.url))
  const arvore = ts.createSourceFile(
    caminho,
    readFileSync(caminho, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  const trechos: string[] = []

  const visitar = (no: ts.Node): void => {
    if (ts.isJsxAttribute(no)) return
    if (ts.isJsxText(no)) trechos.push(no.text)
    if (ts.isJsxExpression(no) && no.expression && ts.isStringLiteral(no.expression)) {
      trechos.push(no.expression.text)
    }
    ts.forEachChild(no, visitar)
  }
  visitar(arvore)

  return trechos.join(' ').replace(/\s+/g, ' ')
}
