import type { ReactNode, Ref } from 'react'
import type {
  AiUsage,
  CompanyAiUsage,
  CompanyFunnel,
  PlatformMetric,
  PlatformMetricsOutput,
} from '@na-regua/contracts'
import {
  averageDurationText,
  describeCompanyCostShare,
  describeCost,
  describeFunnelStatus,
  describeMetric,
  funnelStepTexts,
  METRIC_NAMES,
  unpricedTurnsInCostShare,
} from '@/lib/metrics-text'
import { quantos } from '@/lib/plural'
import { Button } from '@/components/ui/Button'
import DataTable, { type Column } from '@/components/ui/DataTable'
import { Badge, Card, Stat } from '@/components/ui/UI'
import styles from './metrics.module.css'

/** As tres tabelas da tela "Metricas" — NR-411. So desenha o que a api calculou. */
export default function MetricsReport({
  metrics,
  markingId,
  onMark,
  funnelRef,
}: {
  metrics: PlatformMetricsOutput
  /** A loja com a marca de teste sendo trocada agora. */
  markingId: string | null
  onMark: (company: CompanyFunnel) => void
  /** Recebe o foco quando a loja marcada sai da lista, levando o botao junto. */
  funnelRef?: Ref<HTMLDivElement>
}) {
  const { aiUsage, funnel } = metrics

  return (
    <div className={styles.cards}>
      <Card title="M1 a M7">
        <DataTable
          label="M1 a M7"
          columns={metricColumns(unpricedTurnsInCostShare(aiUsage.byCompany))}
          rows={metrics.metrics}
          getKey={(metric) => metric.id}
        />
      </Card>

      <div ref={funnelRef} tabIndex={-1} role="region" aria-label="Funil por loja">
        <Card title="Funil por loja">
          <p className={styles.intro}>
            Como está cada loja hoje, qualquer que seja o mês escolhido. As paradas há mais tempo
            vêm primeiro.
          </p>
          <DataTable
            label="Funil por loja"
            columns={funnelColumns(markingId, onMark)}
            rows={funnel}
            getKey={(company) => company.companyId}
          />
        </Card>
      </div>

      <Card title="Custo de IA">
        <p className={styles.intro}>
          O que o Buddy gastou no mês, em dólar, que é como o provedor cobra. Só as lojas do filtro
          entram.
        </p>
        <AiUsageTotals total={aiUsage.total} platformAdmin={aiUsage.platformAdminTotal} />
        <DataTable
          label="Custo de IA por loja"
          columns={AI_USAGE_COLUMNS}
          rows={aiUsage.byCompany}
          getKey={(company) => company.companyId}
          emptyMessage="Nenhuma loja usou o Buddy neste mês."
        />
      </Card>
    </div>
  )
}

/** Um texto principal e, embaixo, o que o explica. */
function Explained({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <span className={styles.explained}>
      <strong className={styles.strong}>{title}</strong>
      {children}
    </span>
  )
}

const Detail = ({ children }: { children: ReactNode }) => (
  <span className={styles.detail}>{children}</span>
)

const metricColumns = (unpricedTurns: number): Column<PlatformMetric>[] => [
  {
    key: 'metric',
    header: 'Métrica',
    stackOnMobile: true,
    render: ({ id, definition }) => (
      <Explained title={`${id} · ${METRIC_NAMES[id]}`}>
        <Detail>{definition}</Detail>
      </Explained>
    ),
  },
  {
    key: 'value',
    header: 'Resultado',
    stackOnMobile: true,
    render: (metric) => (
      <span className={metric.status === 'ok' ? styles.value : styles.noData}>
        {describeMetric(metric, unpricedTurns).value}
      </span>
    ),
  },
  {
    key: 'count',
    header: 'O que foi contado',
    stackOnMobile: true,
    render: (metric) => {
      const { count, note } = describeMetric(metric, unpricedTurns)
      return (
        <span className={styles.explained}>
          {count === null ? null : <span>{count}</span>}
          {note === null ? null : <Detail>{note}</Detail>}
        </span>
      )
    },
  },
]

const funnelColumns = (
  markingId: string | null,
  onMark: (company: CompanyFunnel) => void,
): Column<CompanyFunnel>[] => [
  {
    key: 'company',
    header: 'Loja',
    stackOnMobile: true,
    /* O resumo do Discord cita a loja so pelo ID, para nao levar o nome para fora — TRI-028. */
    render: ({ companyId, companyName }) => (
      <span>
        <strong className={styles.strong}>{companyName}</strong>
        <Detail>ID {companyId}</Detail>
      </span>
    ),
  },
  {
    key: 'status',
    header: 'Etapa atual',
    stackOnMobile: true,
    render: (company) => {
      const { title, detail, isStalled } = describeFunnelStatus(company)
      return (
        <Explained title={title}>
          <span>
            <Badge tone={isStalled ? 'warning' : 'neutral'}>{detail}</Badge>
          </span>
        </Explained>
      )
    },
  },
  {
    key: 'steps',
    header: 'Data de cada etapa',
    stackOnMobile: true,
    render: ({ steps }) => (
      <ol className={styles.steps}>
        {funnelStepTexts(steps).map(({ step, name, text }) => (
          <li key={step} className={styles.step}>
            <Detail>{name}</Detail>
            <span>{text}</span>
          </li>
        ))}
      </ol>
    ),
  },
  {
    key: 'test',
    header: 'Loja de teste',
    stackOnMobile: true,
    render: (company) => (
      <Button
        size="sm"
        variant="secondary"
        disabled={markingId !== null}
        /* O nome comeca pelo texto visivel: e o que se dita no comando de voz. */
        aria-label={`${buttonText(company, markingId)}: ${company.companyName}`}
        onClick={() => onMark(company)}
      >
        {buttonText(company, markingId)}
      </Button>
    ),
  },
]

function buttonText({ companyId, isTest }: CompanyFunnel, markingId: string | null): string {
  if (markingId === companyId) return 'Salvando...'
  return isTest ? 'Tirar a marca' : 'Marcar como teste'
}

function AiUsageTotals({ total, platformAdmin }: { total: AiUsage; platformAdmin: AiUsage }) {
  const cost = describeCost(total)
  const adminCost = describeCost(platformAdmin)
  return (
    <>
      <div className={styles.totals}>
        <Stat
          label="Custo do mês"
          value={cost.value}
          {...(cost.note === null ? {} : { hint: `Fora da soma: ${cost.note}`, tone: 'warning' })}
        />
        <Stat label="Mensagens atendidas" value={total.turns.toLocaleString('pt-BR')} />
        <Stat label="Tempo médio de resposta" value={averageDurationText(total)} />
      </div>
      {platformAdmin.turns === 0 ? null : (
        <p className={styles.intro}>
          Desse total, {quantos(platformAdmin.turns, 'mensagem', 'mensagens')} ({adminCost.value}){' '}
          {platformAdmin.turns === 1 ? 'é' : 'são'} de Super Admin dentro de uma loja. Não{' '}
          {platformAdmin.turns === 1 ? 'entra' : 'entram'} na M5 nem na M7.
        </p>
      )}
    </>
  )
}

const AI_USAGE_COLUMNS: Column<CompanyAiUsage>[] = [
  {
    key: 'company',
    header: 'Loja',
    stackOnMobile: true,
    render: ({ companyName }) => <strong className={styles.strong}>{companyName}</strong>,
  },
  {
    key: 'cost',
    header: 'Custo em dólar',
    stackOnMobile: true,
    render: ({ usage }) => {
      const { value, note } = describeCost(usage)
      return <Explained title={value}>{note === null ? null : <Detail>{note}</Detail>}</Explained>
    },
  },
  {
    key: 'share',
    header: 'Sobre a mensalidade',
    stackOnMobile: true,
    render: (company) => {
      const { value, count, note } = describeCompanyCostShare(company)
      return (
        <Explained title={value}>
          {count === null ? null : <Detail>{count}</Detail>}
          {note === null ? null : <Detail>{note}</Detail>}
        </Explained>
      )
    },
  },
  {
    key: 'turns',
    header: 'Mensagens',
    render: ({ usage }) => usage.turns.toLocaleString('pt-BR'),
  },
  {
    key: 'tokens',
    header: 'Tokens',
    stackOnMobile: true,
    render: ({ usage }) => (
      <span className={`${styles.explained} ${styles.tokens}`}>
        <span>{usage.inputTokens.toLocaleString('pt-BR')} de entrada</span>
        <span>{usage.outputTokens.toLocaleString('pt-BR')} de saída</span>
      </span>
    ),
  },
  {
    key: 'duration',
    header: 'Tempo médio',
    render: ({ usage }) => averageDurationText(usage),
  },
]
