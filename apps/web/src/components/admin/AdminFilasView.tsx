'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  carregarFilas,
  type FilasDoSistema,
  type PedidoQueFalhou,
  resolverPedidos,
  resumoDaAcao,
} from '@/lib/admin-api'
import { formatDateTime } from '@/lib/format'
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui/UI'
import { Button } from '@/components/ui/Button'
import { SkeletonLinhas } from '@/components/ui/Skeleton'
import Toast from '@/components/ui/Toast'
import admin from './admin.module.css'
import styles from './filas.module.css'
import { quantos } from '@/lib/plural'

/**
 * O trabalho em segundo plano que falhou — RNF-062, NR-275.
 *
 * Nota, XML, aviso: cada pedido tenta cinco vezes e, se nao der, fica guardado
 * aqui com o motivo. Sem esta tela, so o log do servidor sabia.
 */
export default function AdminFilasView() {
  const [dados, setDados] = useState<FilasDoSistema | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [agindo, setAgindo] = useState(false)
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null)

  const carregar = useCallback(async () => {
    const r = await carregarFilas()
    if (r.ok) {
      setErro(null)
      setDados(r.dados)
    } else setErro(r.erro)
  }, [])

  useEffect(() => {
    void (async () => {
      await carregar()
    })()
  }, [carregar])

  async function agir(action: 'retry' | 'discard', pedidos: readonly PedidoQueFalhou[]) {
    if (
      action === 'discard' &&
      !window.confirm(
        'Descartar este pedido? Ele sai da lista e não será tentado de novo. Uma nota que não saiu pode ser pedida outra vez na venda.',
      )
    )
      return
    setAgindo(true)
    const r = await resolverPedidos(action, pedidos)
    setAgindo(false)
    setToast(
      r.ok
        ? { msg: resumoDaAcao(action, r.dados), tone: 'success' }
        : { msg: r.erro, tone: 'error' },
    )
    await carregar()
  }

  const falhas = dados?.failed ?? []
  /* A conta vem do total da fila: a lista traz as 50 mais novas de cada uma. */
  const totalDeFalhas = (dados?.queues ?? []).reduce((soma, q) => soma + q.failed, 0)

  return (
    <>
      <PageHeader
        title="Filas"
        subtitle="Notas, avisos e rotinas em segundo plano — e o que não deu certo"
      />

      <div className={styles.cartoes}>
        <Card
          title={totalDeFalhas === 0 ? 'Falhas' : `Falhas (${totalDeFalhas})`}
          action={
            falhas.length > 1 ? (
              <Button size="sm" disabled={agindo} onClick={() => void agir('retry', falhas)}>
                Tentar todas de novo
              </Button>
            ) : undefined
          }
        >
          {erro !== null ? (
            <EmptyState
              title="Não deu para ler as filas"
              description={erro}
              action={
                <Button variant="secondary" onClick={() => void carregar()}>
                  Tentar de novo
                </Button>
              }
            />
          ) : dados === null ? (
            <SkeletonLinhas />
          ) : falhas.length === 0 ? (
            <EmptyState title="Nada parado" description="Nenhum pedido falhou de vez." />
          ) : (
            <ul className={admin.lista}>
              {falhas.map((j) => (
                <li key={`${j.queue}/${j.id}`} className={`${admin.linha} ${styles.falha}`}>
                  <div className={admin.linhaTexto}>
                    <span className={admin.linhaTitulo}>
                      {j.queueLabel}
                      {j.companyName !== null ? ` · ${j.companyName}` : ''}
                    </span>
                    <span className={admin.linhaDetalhe}>
                      {j.failedAt === null ? '' : `${formatDateTime(j.failedAt)} · `}
                      {j.attempts} {j.attempts === 1 ? 'tentativa' : 'tentativas'}
                    </span>
                    <span className={styles.motivo}>{j.reason}</span>
                  </div>
                  <div className={styles.acoes}>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={agindo}
                      onClick={() => void agir('retry', [j])}
                    >
                      Tentar de novo
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={agindo}
                      onClick={() => void agir('discard', [j])}
                    >
                      Descartar
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {dados !== null ? (
          <Card title="Agora nas filas">
            <ul className={admin.lista}>
              {dados.queues.map((q) => (
                <li key={q.name} className={admin.linha}>
                  <div className={admin.linhaTexto}>
                    <span className={admin.linhaTitulo}>{q.label}</span>
                    <span className={admin.linhaDetalhe}>
                      {q.waiting} esperando · {q.active} em andamento ·{' '}
                      {quantos(q.delayed, 'agendado')}
                    </span>
                  </div>
                  <Badge tone={q.failed > 0 ? 'danger' : 'success'}>
                    {q.failed > 0 ? `${q.failed} com falha` : 'Em dia'}
                  </Badge>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>

      {toast ? (
        <Toast message={toast.msg} tone={toast.tone} onClose={() => setToast(null)} />
      ) : null}
    </>
  )
}
