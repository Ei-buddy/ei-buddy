import type { StackFrame } from '@sentry/core'

/** Chrome, Node e o Hermes do app: `    at nome (arquivo:1:2)`. */
const V8_LINE = /^\s+at /
/** Firefox e Safari: `nome@arquivo:1:2`. */
const GECKO_LINE = /:\d+:\d+$|\[native code\]$/

/**
 * No V8 o stack comeca com a mensagem do erro, e uma mensagem de varias linhas
 * pode ter uma que PARECE um quadro. Fica so o bloco do fim, depois dela.
 *
 * No Firefox e no Safari o stack nao traz a mensagem: so ha quadros. Linha que
 * nao e quadro quer dizer que aquilo e outra coisa, e nada sai.
 */
export function stackWithoutMessage(error: unknown): string {
  if (typeof error !== 'object' || error === null) return ''
  const { stack, message } = error as { stack?: unknown; message?: unknown }
  if (typeof stack !== 'string') return ''

  if (!stack.split('\n').some((line) => V8_LINE.test(line))) {
    const frames = stack.trim()
    return frames.split('\n').every((line) => GECKO_LINE.test(line)) ? frames : ''
  }

  const start = typeof message === 'string' && message !== '' ? stack.indexOf(message) : -1
  const body = start === -1 ? stack : stack.slice(start + String(message).length)

  const lines = body.trimEnd().split('\n')
  let first = lines.length
  while (first > 0 && V8_LINE.test(lines[first - 1] ?? '')) first -= 1
  return lines.slice(first).join('\n')
}

/** CPF, telefone, CEP: nome de funcao e de arquivo nosso nao tem numero assim. */
const LONG_NUMBER = /\d{5,}/

/**
 * O arquivo EMPACOTADO que o site e o app executam. O Sentry procura o mapa de
 * codigo pelo nome que sai daqui, e o deploy envia os mapas com o mesmo nome
 * (`scripts/source-maps.mjs`): mudar um sem o outro volta a mostrar codigo
 * minificado.
 *
 * O dominio nao sai, e a regra do numero longo nao vale aqui: o nome e um hash
 * do conteudo, escolhido pelo empacotador. So numero, porem, nunca e.
 */
const PUBLISHED_FILES: readonly RegExp[] = [
  /^(?:https?:\/\/[^/?#]+|app:\/\/)\/(_next\/static\/chunks\/(?=[\w.~-]*[a-z_][\w.~-]*\.js$)[\w.~-]{1,120}\.js)$/,
  /^(?:.*\/)?(apps\/web\/\.next\/server\/chunks\/(?:ssr\/)?(?=[^/]*[a-z_][^/]*\.js$)[\w.~\-[\]]{1,200}\.js)$/,
  /^(?:[^?#]*\/)?(index\.android\.bundle|main\.jsbundle)$/,
]

function publishedPath(path: string): string | undefined {
  for (const format of PUBLISHED_FILES) {
    const file = format.exec(path)?.[1]
    if (file !== undefined) return `app:///${file}`
  }
  return undefined
}

/**
 * O caminho a partir da raiz do repositorio. O prefixo da maquina nao sai: na de
 * quem desenvolve, ele tem o nome da pessoa.
 */
function repositoryPath(filename: string): string | undefined {
  const path = filename.replaceAll('\\', '/')
  if (/^node:[\w/]+$/.test(path)) return path

  const published = publishedPath(path)
  if (published !== undefined) return published

  const dependency = path.lastIndexOf('/node_modules/')
  if (dependency !== -1) return path.slice(dependency + 1)

  const ours = /(?:^|\/)((?:apps|packages)\/[a-z-]+\/(?:src|scripts)\/.+)$/.exec(path)?.[1]
  return ours !== undefined && !LONG_NUMBER.test(ours) ? ours : undefined
}

const PATH_CHARACTERS = /^[\w@.\-/+:~[\]()]+$/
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
