import type { StackFrame } from '@sentry/node'

/**
 * O stack comeca com a mensagem do erro, e uma mensagem de varias linhas pode
 * ter uma que PARECE um quadro. Fica so o bloco do fim, depois dela.
 */
export function stackWithoutMessage(error: unknown): string {
  if (typeof error !== 'object' || error === null) return ''
  const { stack, message } = error as { stack?: unknown; message?: unknown }
  if (typeof stack !== 'string') return ''

  const start = typeof message === 'string' && message !== '' ? stack.indexOf(message) : -1
  const body = start === -1 ? stack : stack.slice(start + String(message).length)

  const lines = body.split('\n')
  let first = lines.length
  while (first > 0 && /^\s+at /.test(lines[first - 1] ?? '')) first -= 1
  return lines.slice(first).join('\n')
}

/** CPF, telefone, CEP: nome de funcao e de arquivo nosso nao tem numero assim. */
const LONG_NUMBER = /\d{5,}/

/**
 * O caminho a partir da raiz do repositorio. O prefixo da maquina nao sai: na de
 * quem desenvolve, ele tem o nome da pessoa.
 */
function repositoryPath(filename: string): string | undefined {
  const path = filename.replaceAll('\\', '/')
  if (/^node:[\w/]+$/.test(path)) return path

  const dependency = path.lastIndexOf('/node_modules/')
  if (dependency !== -1) return path.slice(dependency + 1)

  const ours = /(?:^|\/)((?:apps|packages)\/[a-z-]+\/(?:src|scripts)\/.+)$/.exec(path)?.[1]
  return ours !== undefined && !LONG_NUMBER.test(ours) ? ours : undefined
}

const PATH_CHARACTERS = /^[\w@.\-/+:[\]()]+$/
const FUNCTION_NAME = /^(?:async |new )*[\w$.<>#]+(?: \[as [\w$]+\])?$/

function allowedFrame(frame: StackFrame): StackFrame | undefined {
  const filename = frame.filename === undefined ? undefined : repositoryPath(frame.filename)
  if (filename === undefined || !PATH_CHARACTERS.test(filename)) return undefined

  const name = frame.function
  const isAllowedName = name !== undefined && FUNCTION_NAME.test(name) && !LONG_NUMBER.test(name)
  return {
    filename,
    function: isAllowedName ? name : '<anonymous>',
    ...(typeof frame.lineno === 'number' ? { lineno: frame.lineno } : {}),
    ...(typeof frame.colno === 'number' ? { colno: frame.colno } : {}),
    in_app: !filename.startsWith('node:') && !filename.startsWith('node_modules/'),
  }
}

export function allowedFrames(frames: readonly StackFrame[]): StackFrame[] {
  return frames.map(allowedFrame).filter((frame) => frame !== undefined)
}
