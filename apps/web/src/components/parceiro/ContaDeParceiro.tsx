'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/Button'
import { Badge, Card, Field, FormGrid, Input, Select, Textarea } from '@/components/ui/UI'
import type { PixKeyType } from '@/lib/auth-api'
import { formatDate, formatMoney } from '@/lib/format'
import {
  buscarMinhaCandidatura,
  reenviarCandidatura,
  ROTULO_TIPO_DE_CHAVE,
  type MinhaCandidatura,
  type TotaisDoParceiro,
} from '@/lib/partners-api'
import { validatePixKey } from '@/lib/validation'
import styles from './parceiro.module.css'

const SITUACAO = {
  pending: { rotulo: 'Em análise', tom: 'warning' },
  active: { rotulo: 'Aprovada', tom: 'success' },
  rejected: { rotulo: 'Não aprovada', tom: 'danger' },
} as const

/**
 * A conta de Parceiro de quem se candidatou — NR-279, ADR-0013.
 *
 * O e-mail da recusa mandava "reenviar a candidatura pela sua conta", e nao
 * havia onde. Aqui ficam a situacao, o cupom, o reenvio e, depois de aprovado, o
 * que as indicacoes renderam. Quem nunca se candidatou nao ve o cartao.
 */
export default function ContaDeParceiro() {
  const [dados, setDados] = useState<{
    candidatura: MinhaCandidatura
    comissao: TotaisDoParceiro | null
  } | null>(null)

  async function carregar() {
    const r = await buscarMinhaCandidatura()
    /* A falha aqui nao vira erro na tela: o perfil inteiro nao pode parecer
       quebrado por um cartao que a maioria das lojas nem tem. */
    if (r.ok && r.dados.application !== null) {
      setDados({ candidatura: r.dados.application, comissao: r.dados.commission })
    }
  }

  useEffect(() => {
    void (async () => {
      await carregar()
    })()
  }, [])

  if (dados === null) return null
  const { candidatura, comissao } = dados
  const situacao = SITUACAO[candidatura.status]

  return (
    <Card title="Conta de Parceiro">
      <p className={styles.situacao}>
        <Badge tone={situacao.tom}>{situacao.rotulo}</Badge>
        {candidatura.couponCode !== null ? (
          <span>
            Seu cupom: <strong>{candidatura.couponCode}</strong>
            {candidatura.status === 'active' ? '' : ' (vale depois da aprovação)'}
          </span>
        ) : null}
      </p>

      {candidatura.status === 'pending' ? (
        <p className={styles.texto}>
          Recebemos a sua candidatura e avisamos por e-mail assim que houver resposta.
        </p>
      ) : null}

      {candidatura.status === 'rejected' ? (
        <Reenvio candidatura={candidatura} aoReenviar={carregar} />
      ) : null}

      {candidatura.status === 'active' && comissao !== null ? (
        <>
          <dl className={styles.totais}>
            <div>
              <dt>Lojas indicadas</dt>
              <dd>{comissao.referredCount}</dd>
            </div>
            <div>
              <dt>A receber</dt>
              <dd>{formatMoney(comissao.balanceCents / 100)}</dd>
            </div>
            <div>
              <dt>Já recebido</dt>
              <dd>{formatMoney(comissao.paidCents / 100)}</dd>
            </div>
          </dl>
          <p className={styles.texto}>
            Você ganha {String(comissao.commissionPercent).replace('.', ',')}% de cada mensalidade
            paga por quem usou o seu cupom, enquanto a loja continuar pagando. O pagamento vai para
            a chave PIX {candidatura.pixKey} ({ROTULO_TIPO_DE_CHAVE[candidatura.pixKeyType]}).
            {comissao.lastPayoutAt !== null
              ? ` Último pagamento em ${formatDate(comissao.lastPayoutAt)}.`
              : ''}
          </p>
        </>
      ) : null}
    </Card>
  )
}

function Reenvio({
  candidatura,
  aoReenviar,
}: {
  candidatura: MinhaCandidatura
  aoReenviar: () => Promise<void>
}) {
  const [tipo, setTipo] = useState<PixKeyType>(candidatura.pixKeyType)
  const [chave, setChave] = useState(candidatura.pixKey)
  const [mensagem, setMensagem] = useState(candidatura.message)
  const [erro, setErro] = useState<string | null>(null)
  const [enviando, setEnviando] = useState(false)

  async function enviar(e: FormEvent) {
    e.preventDefault()
    const problema =
      validatePixKey(chave, tipo) ??
      (mensagem.trim().length < 10 ? 'Conte um pouco mais sobre por que quer ser Parceiro.' : null)
    setErro(problema)
    if (problema !== null) return

    setEnviando(true)
    const r = await reenviarCandidatura({
      pixKey: chave.trim(),
      pixKeyType: tipo,
      message: mensagem.trim(),
    })
    setEnviando(false)
    if (r.ok) await aoReenviar()
    else setErro(r.erro)
  }

  return (
    <form onSubmit={enviar} noValidate>
      <p className={styles.texto}>
        {candidatura.reviewNote === null
          ? 'A candidatura não foi aprovada desta vez.'
          : `Motivo: ${candidatura.reviewNote}`}{' '}
        Você pode corrigir os dados e enviar de novo.
      </p>
      <FormGrid>
        <Field label="Tipo de chave PIX" span={4} htmlFor="parceiro-tipo">
          <Select
            id="parceiro-tipo"
            value={tipo}
            onChange={(e) => setTipo(e.target.value as PixKeyType)}
          >
            {(Object.keys(ROTULO_TIPO_DE_CHAVE) as PixKeyType[]).map((t) => (
              <option key={t} value={t}>
                {ROTULO_TIPO_DE_CHAVE[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Chave PIX" span={8} htmlFor="parceiro-chave">
          <Input
            id="parceiro-chave"
            value={chave}
            onChange={(e) => setChave(e.target.value)}
            autoComplete="off"
          />
        </Field>
        <Field label="Por que você quer ser Parceiro?" span={12} htmlFor="parceiro-motivo">
          <Textarea
            id="parceiro-motivo"
            rows={3}
            maxLength={1000}
            value={mensagem}
            onChange={(e) => setMensagem(e.target.value)}
          />
        </Field>
      </FormGrid>
      {erro !== null ? (
        <p className={styles.erro} role="alert">
          {erro}
        </p>
      ) : null}
      <div className={styles.acoes}>
        <Button type="submit" disabled={enviando}>
          {enviando ? 'Enviando...' : 'Enviar de novo'}
        </Button>
      </div>
    </form>
  )
}
