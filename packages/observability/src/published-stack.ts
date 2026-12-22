import type { StackFrame } from '@sentry/core'
import { allowedFrames, stackWithoutMessage } from './stack-frames.ts'

/**
 * Le o stack do codigo empacotado: navegador, app e servidor do Next — NR-403.
 *
 * O SDK tem um leitor completo, que tambem entende extensao, `eval` e navegador
 * antigo. Aqui so sai quadro de arquivo nosso (`stack-frames.ts`), entao isto
 * basta, e o site e o app nao carregam SDK nenhum.
 */

/** `at nome (arquivo:1:2)`, `at arquivo:1:2` e, no Hermes, `(address at arquivo:1:2)`. */
const V8_FRAME = /^\s+at (?:(.+?) \()?(?:address at )?([^\s()]+):(\d+):(\d+)\)?$/
/** `nome@arquivo:1:2`; no Safari, funcao sem nome vem sem o `@`. */
const GECKO_FRAME = /^(?:([^@]*)@)?([^\s@]+):(\d+):(\d+)$/

/** Os mais proximos do erro: um laco sem fim enche o stack de quadros iguais. */
const MAX_FRAMES = 30

function parseLine(line: string): StackFrame | undefined {
  const parts = V8_FRAME.exec(line) ?? GECKO_FRAME.exec(line)
  if (parts === null) return undefined
  const [, name, filename, lineno, colno] = parts
  return {
    ...(name === undefined ? {} : { function: name }),
    ...(filename === undefined ? {} : { filename }),
    lineno: Number(lineno),
    colno: Number(colno),
  }
}

/** O Sentry le do quadro mais antigo para o mais novo. */
export function parsePublishedStack(stack: string): StackFrame[] {
  return stack
    .split('\n')
    .map(parseLine)
    .filter((frame) => frame !== undefined)
    .slice(0, MAX_FRAMES)
    .reverse()
}

/** Tem stack, e nada nele e nosso: extensao do navegador, console, script colado. */
export function isForeignError(error: unknown): boolean {
  const stack = stackWithoutMessage(error)
  return stack !== '' && allowedFrames(parsePublishedStack(stack)).length === 0
}
