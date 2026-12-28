'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { CompanyFunnel, MetricStores, PlatformMetricsOutput } from '@na-regua/contracts'
import { competenciaPorExtenso } from '@/lib/competencia'
import type { Resultado } from '@/lib/http'
import {
  loadPlatformMetrics,
  markTestCompany,
  monthsToChoose,
  type MetricsFilter,
} from '@/lib/metrics-api'
import { describePeriod, describeStores, markedText, STORES_NAMES } from '@/lib/metrics-text'
import { Button } from '@/components/ui/Button'
import { SkeletonLinhas } from '@/components/ui/Skeleton'
import Toast, { type ToastTone } from '@/components/ui/Toast'
import { Card, EmptyState, Field, PageHeader, Select } from '@/components/ui/UI'
import MetricsReport from './MetricsReport'
import styles from './metrics.module.css'

/**
 * As metricas do produto, o funil por loja e o custo de IA — NR-411, FR-021.
 *
 * Tudo vem calculado da api, com a definicao de cada numero (FR-024): esta tela
 * escolhe o mes e as lojas, e nao refaz conta nenhuma.
 */
export default function AdminMetricsView() {
  const [months] = useState(() => monthsToChoose(new Date()))
  const [filter, setFilter] = useState<MetricsFilter>({ month: months[0]!, stores: 'real' })
  /* Nulo = carregando. Trocar o filtro limpa: numero do mes antigo sob o nome do
     novo seria pior que esperar. */
  const [result, setResult] = useState<Resultado<PlatformMetricsOutput> | null>(null)
  const [markingId, setMarkingId] = useState<string | null>(null)
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null)
  const funnelRef = useRef<HTMLDivElement>(null)
  const latestRequest = useRef(0)

  /* So a ultima resposta vale: a de um filtro ja trocado pode chegar depois. */
  const load = useCallback(async (wanted: MetricsFilter) => {
    latestRequest.current += 1
    const request = latestRequest.current
    const loaded = await loadPlatformMetrics(wanted)
    if (request === latestRequest.current) setResult(loaded)
  }, [])

  useEffect(() => {
    void (async () => {
      await load(filter)
    })()
  }, [load, filter])

  /** Tambem serve ao "Tentar de novo": o objeto novo refaz a leitura. */
  function changeFilter(changes: Partial<MetricsFilter>) {
    setResult(null)
    setFilter({ ...filter, ...changes })
  }

  async function toggleTest({ companyId, companyName, isTest }: CompanyFunnel) {
    setMarkingId(companyId)
    const marked = await markTestCompany(companyId, !isTest)
    if (!marked.ok) {
      setMarkingId(null)
      setToast({ message: `A marca não mudou. ${marked.erro}`, tone: 'error' })
      return
    }
    await load(filter)
    setMarkingId(null)
    setToast({ message: markedText(companyName, !isTest), tone: 'success' })
    funnelRef.current?.focus()
  }

  return (
    <>
      <PageHeader
        title="Métricas"
        subtitle="Se as lojas estão usando o EiBuddy, onde cada uma parou e quanto o Buddy custa"
      />

      <div className={styles.filters}>
        <div className={styles.filter}>
          <Field label="Mês">
            <Select
              value={filter.month}
              disabled={markingId !== null}
              onChange={(event) => changeFilter({ month: event.target.value })}
            >
              {months.map((month) => (
                <option key={month} value={month}>
                  {competenciaPorExtenso(month)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className={styles.filter}>
          <Field label="Lojas">
            <Select
              value={filter.stores}
              disabled={markingId !== null}
              onChange={(event) => changeFilter({ stores: event.target.value as MetricStores })}
            >
              <option value="real">{STORES_NAMES.real}</option>
              <option value="test">{STORES_NAMES.test}</option>
            </Select>
          </Field>
        </div>
      </div>

      {result === null ? (
        <Card title="Carregando as métricas">
          <SkeletonLinhas linhas={7} />
        </Card>
      ) : !result.ok ? (
        <LoadError result={result} onRetry={() => changeFilter({})} />
      ) : result.dados.storeCounts[filter.stores] === 0 ? (
        <NoStores
          stores={filter.stores}
          counts={result.dados.storeCounts}
          onSwitch={(stores) => changeFilter({ stores })}
        />
      ) : (
        <>
          <div className={styles.context}>
            <p>{describeStores(result.dados.storeCounts, filter.stores)}</p>
            <p className={result.dados.period.isPartial ? styles.partial : undefined}>
              {describePeriod(result.dados.period)}
            </p>
          </div>
          <MetricsReport
            metrics={result.dados}
            markingId={markingId}
            onMark={(company) => void toggleTest(company)}
            funnelRef={funnelRef}
          />
        </>
      )}

      {toast === null ? null : (
        <Toast message={toast.message} tone={toast.tone} onClose={() => setToast(null)} />
      )}
    </>
  )
}

const FORBIDDEN = 403

function LoadError({
  result,
  onRetry,
}: {
  result: Resultado<PlatformMetricsOutput> & { ok: false }
  onRetry: () => void
}) {
  /* Tentar de novo nao da acesso a ninguem. */
  if (result.status === FORBIDDEN) {
    return <EmptyState title="Acesso negado" description={result.erro} />
  }
  return (
    <div role="alert">
      <EmptyState
        title="Não deu para carregar as métricas"
        description={result.erro}
        action={
          <Button variant="secondary" onClick={onRetry}>
            Tentar de novo
          </Button>
        }
      />
    </div>
  )
}

function NoStores({
  stores,
  counts,
  onSwitch,
}: {
  stores: MetricStores
  counts: PlatformMetricsOutput['storeCounts']
  onSwitch: (stores: MetricStores) => void
}) {
  const others: MetricStores = stores === 'real' ? 'test' : 'real'
  return (
    <EmptyState
      title={stores === 'real' ? 'Nenhuma loja real ainda' : 'Nenhuma loja marcada como teste'}
      description={
        counts[others] === 0
          ? 'As métricas aparecem quando a primeira loja se cadastrar.'
          : describeStores(counts, stores)
      }
      {...(counts[others] === 0
        ? {}
        : {
            action: (
              <Button variant="secondary" onClick={() => onSwitch(others)}>
                Ver {STORES_NAMES[others].toLowerCase()}
              </Button>
            ),
          })}
    />
  )
}
