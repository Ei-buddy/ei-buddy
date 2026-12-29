import { useSyncExternalStore } from 'react'
import { formatDateTime, formatDateTimeInBrasilia } from './format'

const neverChanges = () => () => undefined

/**
 * `formatDateTime` na tela que ja chega preenchida do servidor.
 *
 * O servidor nao sabe o fuso de quem olha. Fora do horario de Brasilia os dois textos nao
 * batiam, e o React acusava erro e desenhava tudo de novo. Aqui o primeiro desenho e o de
 * Brasilia, e o navegador troca pela hora da pessoa.
 */
export function useLocalDateTime(value: string): string {
  return useSyncExternalStore(
    neverChanges,
    () => formatDateTime(value),
    () => formatDateTimeInBrasilia(value),
  )
}
