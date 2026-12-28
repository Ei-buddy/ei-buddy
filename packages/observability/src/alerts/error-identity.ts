import { createHash } from 'node:crypto'
import { causeChain, describeFailure, failureType } from '../describe-failure.ts'
import { allowedFrames, stackWithoutMessage } from '../stack-frames.ts'

/** O que se pode dizer de um erro, ja sem a mensagem dele. */
export type ErrorIdentity = {
  readonly type: string
  readonly description: string
  /** `packages/core/src/sales/register-sale.ts (registerSale)`. */
  readonly location: string | undefined
}

const V8_FRAME = /^\s+at (?:(.+) \()?(.+?):(\d+):(\d+)\)?$/

/** O primeiro quadro do NOSSO codigo. Sem a linha: ela muda a cada deploy. */
function ownLocation(error: unknown): string | undefined {
  const frames = stackWithoutMessage(error)
    .split('\n')
    .flatMap((line) => {
      const match = V8_FRAME.exec(line)
      if (match === null) return []
      const [, name, filename] = match
      return [
        {
          ...(filename === undefined ? {} : { filename }),
          ...(name === undefined ? {} : { function: name }),
        },
      ]
    })
  const own = allowedFrames(frames).find((frame) => frame.in_app)
  return own === undefined ? undefined : `${own.filename} (${own.function})`
}

export function identifyError(error: unknown): ErrorIdentity {
  return {
    type: failureType(error),
    description: describeFailure(error),
    location: causeChain(error)
      .map(ownLocation)
      .find((location) => location !== undefined),
  }
}

/**
 * O que e "o mesmo erro" — FR-010: a mesma area, a mesma falha, no mesmo ponto
 * do codigo.
 *
 * A loja fica de fora (dez lojas com o mesmo problema sao um problema), e o
 * servico tambem: a Focus fora do ar falha na api e no worker, e e um aviso so.
 * A rota ou fila so entra quando o erro nao diz de onde saiu.
 */
export function fingerprintOf(
  scope: string,
  { type, description, location }: ErrorIdentity,
  place: string,
): string {
  return createHash('sha256')
    .update([scope, type, description, location ?? place].join('|'))
    .digest('hex')
    .slice(0, 32)
}
