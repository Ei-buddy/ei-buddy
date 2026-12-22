import { Queue } from 'bullmq'
import type { Redis } from 'ioredis'

/**
 * Os sinais que alguem de fora precisa ver — RNF-061, NR-269.
 *
 * `/health` dizia se o banco e o Redis respondem, e mais nada. O worker podia
 * estar parado ha horas, com nota fiscal esperando na fila, e a api responderia
 * "ok". Aqui entram os tres que faltavam: o worker, as filas e a taxa de erro.
 *
 * So palavras, nunca numeros nem nomes: o endereco e publico, e quantas notas
 * falharam e informacao do negocio. E nada disto muda o codigo HTTP do
 * `/health`, que o deploy usa para decidir se a versao subiu: fila atrasada nao
 * e motivo para reverter codigo.
 */

export type SinaisDasFilas = {
  readonly worker: 'ok' | 'parado'
  readonly filas: 'ok' | 'atrasadas' | 'falhando'
}

/** As filas que alguem espera. A mesma lista de nomes do worker. */
const FILAS_VIGIADAS = [
  'invoice-issue',
  'service-invoice-issue',
  'service-invoice-check',
  'subscription-sweep',
] as const

/** RNF-061: fila com atraso maior que cinco minutos. */
export const ATRASO_MAXIMO_MS = 5 * 60_000
/** Falha antiga ja foi vista; a da ultima hora ainda e problema. */
export const JANELA_DE_FALHA_MS = 60 * 60_000
/** O endereco e publico: quem o chamar em laco nao pode pesar no Redis. */
const CACHE_MS = 30_000

export function criarSinaisDasFilas(
  connection: Redis,
  opcoes: { readonly prefix?: string; readonly agora?: () => number } = {},
): { ler(): Promise<SinaisDasFilas>; fechar(): Promise<void> } {
  const agora = opcoes.agora ?? Date.now
  const filas = FILAS_VIGIADAS.map((nome) => {
    const fila = new Queue(nome, {
      connection,
      ...(opcoes.prefix === undefined ? {} : { prefix: opcoes.prefix }),
    })
    /* Sem ouvinte, o `error` da conexao duplicada derruba o processo — o mesmo
       motivo de `invoice-queue.ts`. Quem conta o Redis fora e o `/health`. */
    fila.on('error', () => {})
    return fila
  })

  async function medir(): Promise<SinaisDasFilas> {
    const leituras = await Promise.all(
      filas.map(async (fila) => {
        const [workers, esperando, falhas] = await Promise.all([
          fila.getWorkersCount(),
          /* A mais antiga: o BullMQ devolve a espera da mais nova para a mais
             velha, e `asc` inverte. */
          fila.getJobs(['waiting'], 0, 0, true),
          fila.getFailed(0, 0),
        ])
        const maisAntiga = esperando[0]?.timestamp
        const ultimaFalha = falhas[0]?.finishedOn
        return {
          semWorker: workers === 0,
          atrasada: maisAntiga !== undefined && agora() - maisAntiga > ATRASO_MAXIMO_MS,
          falhando: ultimaFalha !== undefined && agora() - ultimaFalha < JANELA_DE_FALHA_MS,
        }
      }),
    )
    return {
      worker: leituras.some((l) => l.semWorker) ? 'parado' : 'ok',
      /* Atrasada vence: fila parada e pior que um pedido que falhou. */
      filas: leituras.some((l) => l.atrasada)
        ? 'atrasadas'
        : leituras.some((l) => l.falhando)
          ? 'falhando'
          : 'ok',
    }
  }

  let ultima: { em: number; valor: Promise<SinaisDasFilas> } | undefined
  return {
    ler: () => {
      if (ultima === undefined || agora() - ultima.em > CACHE_MS) {
        const valor = medir()
        /* Leitura que falhou nao fica guardada: a proxima tenta de novo. */
        valor.catch(() => (ultima = undefined))
        ultima = { em: agora(), valor }
      }
      return ultima.valor
    },
    fechar: async () => {
      await Promise.all(filas.map((f) => f.close()))
    },
  }
}

const MINUTO_MS = 60_000
const JANELA_DE_MINUTOS = 5
/** Com pouco movimento, um erro so ja passaria de 2% e o alarme seria ruido. */
export const MINIMO_DE_PEDIDOS = 50
/** RNF-061: taxa de erro acima de 2%. */
export const TAXA_MAXIMA = 0.02

/**
 * A taxa de erro 5xx dos ultimos cinco minutos, na memoria deste processo. Conta
 * em baldes de um minuto: guardar cada pedido cresceria com o movimento.
 */
export function criarTaxaDeErros(agora: () => number = Date.now) {
  const baldes = new Map<number, { total: number; erros: number }>()

  return {
    contar(status: number): void {
      const minuto = Math.floor(agora() / MINUTO_MS)
      for (const m of baldes.keys()) if (m <= minuto - JANELA_DE_MINUTOS) baldes.delete(m)
      const b = baldes.get(minuto) ?? { total: 0, erros: 0 }
      b.total += 1
      if (status >= 500) b.erros += 1
      baldes.set(minuto, b)
    },
    ler(): 'ok' | 'alta' {
      const minuto = Math.floor(agora() / MINUTO_MS)
      let total = 0
      let erros = 0
      for (const [m, b] of baldes) {
        if (m <= minuto - JANELA_DE_MINUTOS) continue
        total += b.total
        erros += b.erros
      }
      return total >= MINIMO_DE_PEDIDOS && erros / total > TAXA_MAXIMA ? 'alta' : 'ok'
    },
  }
}
