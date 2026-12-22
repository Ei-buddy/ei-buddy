'use client'

import { useCallback, useEffect, useState } from 'react'
import { ErroDaCobranca, type PixCharge, type PixChargeStatus } from '@/lib/cobranca-pix'
import CobrancaPix from '@/components/app/CobrancaPix'
import { Card, EmptyState, Field, Input, PageHeader, Stat } from '@/components/ui/UI'
import { Button, ButtonLink } from '@/components/ui/Button'
import ConfirmarDialog from '@/components/app/ConfirmarDialog'
import {
  assinarPlano,
  cancelarAssinatura,
  consequenciaDeCancelar,
  ErroDaAssinatura,
  faturaEmAberto,
  funcionaAte,
  listarPlanos,
  percentual,
  previasDoCupom,
  reaisDeCentavos,
  resumoDaAssinatura,
  situacaoDaFatura,
  type CodigoDoPlano,
  type Fatura,
  type PaginaDePlanos,
  type PreviaDoCupom,
  type PreviasPorPlano,
} from '@/lib/assinatura-api'
import { formatDate } from '@/lib/format'
import { useSubscription } from './SubscriptionProvider'
import styles from './assinatura.module.css'

/*
 * A assinatura da loja — NR-216 (situacao), NR-063 e NR-075 (planos, cupom,
 * fatura e Pix).
 *
 * Tudo vem do servidor: os planos e precos (QST-002), se a cobranca esta
 * ligada, a fatura em aberto e o Pix pronto do provedor. A tela nunca monta um
 * QR nem decide acesso: quem ativa a loja e o pagamento confirmado.
 */
export default function AssinaturaView() {
  const { situacao, recarregar } = useSubscription()
  const resumo = resumoDaAssinatura(situacao)

  const [pagina, setPagina] = useState<PaginaDePlanos | null>(null)
  const [fatura, setFatura] = useState<Fatura | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [escolhendo, setEscolhendo] = useState<CodigoDoPlano | null>(null)
  const [cupom, setCupom] = useState('')
  /* A previa por plano, calculada no SERVIDOR (RF-114): a tela nao refaz
     a conta do desconto, para nao prometer um numero e a fatura trazer outro. */
  const [previas, setPrevias] = useState<PreviasPorPlano>({})
  const [pagando, setPagando] = useState(false)
  const [confirmandoCancelamento, setConfirmandoCancelamento] = useState(false)
  const [cancelando, setCancelando] = useState(false)

  /* Le planos e fatura do servidor. Devolve o resultado em vez de gravar o
     estado, para o efeito de abertura gravar so depois do `await`. */
  const buscar = useCallback(async () => {
    try {
      const p = await listarPlanos()
      const [fatura, previas] = await Promise.all([
        p.available ? faturaEmAberto() : null,
        /* O cupom do cadastro vale sem digitar de novo — NR-278: o preco com
           desconto ja aparece em cada plano. */
        p.signupCoupon ? previasDoCupom(p.signupCoupon.code, p.plans) : {},
      ])
      return { pagina: p, fatura, previas, erro: null }
    } catch (e) {
      return {
        pagina: null,
        fatura: null,
        previas: {},
        erro: e instanceof ErroDaAssinatura ? e.message : 'Não deu para carregar a assinatura.',
      }
    }
  }, [])

  const carregar = useCallback(async () => {
    const r = await buscar()
    if (r.pagina !== null) setPagina(r.pagina)
    setFatura(r.fatura)
    setPrevias(r.previas)
    setErro(r.erro)
  }, [buscar])

  useEffect(() => {
    void (async () => {
      const r = await buscar()
      if (r.pagina !== null) setPagina(r.pagina)
      setFatura(r.fatura)
      setPrevias(r.previas)
      setErro(r.erro)
    })()
  }, [buscar])

  const atual = pagina?.subscription ?? situacao.subscription
  /* Escolheu plano quando ja ha vencimento gravado: a loja que so esta em
     teste, sem plano escolhido, tem a assinatura sem vencimento. */
  const temPlanoEscolhido = atual?.nextDueDate != null
  const planoAtual = pagina?.plans.find((p) => p.code === atual?.planCode)
  const canceladaAte = funcionaAte(atual)

  async function escolher(code: CodigoDoPlano) {
    setEscolhendo(code)
    setErro(null)
    try {
      await assinarPlano(code, temPlanoEscolhido ? undefined : cupom)
      setCupom('')
      setPrevias({})
      await Promise.all([carregar(), recarregar()])
    } catch (e) {
      setErro(e instanceof ErroDaAssinatura ? e.message : 'Não deu para escolher o plano.')
    } finally {
      setEscolhendo(null)
    }
  }

  async function cancelar() {
    setCancelando(true)
    setErro(null)
    try {
      await cancelarAssinatura()
      setPagando(false)
      await Promise.all([carregar(), recarregar()])
    } catch (e) {
      setErro(e instanceof ErroDaAssinatura ? e.message : 'Não deu para cancelar a assinatura.')
    } finally {
      setCancelando(false)
      setConfirmandoCancelamento(false)
    }
  }

  async function conferirCupom() {
    if (cupom.trim() === '' || pagina === null) return
    try {
      setPrevias(await previasDoCupom(cupom, pagina.plans))
    } catch (e) {
      setErro(e instanceof ErroDaAssinatura ? e.message : 'Não deu para conferir o cupom.')
    }
  }

  /* O Pix da fatura em aberto, no formato que o componente de cobranca usa.
     Estavel: o componente usa a funcao como dependencia de efeito. */
  const criarCobranca = useCallback(async (): Promise<PixCharge> => {
    const f = await faturaEmAberto()
    if (f === null || f.pix === null) {
      throw new ErroDaCobranca('Esta fatura não tem Pix disponível agora. Fale com o suporte.')
    }
    return {
      chargeId: f.invoiceId,
      payload: f.pix.payload,
      expiresAt:
        f.pix.expiresAt === null
          ? Date.now() + 24 * 60 * 60 * 1000
          : Date.parse(f.pix.expiresAt.replace(' ', 'T')),
      amount: f.amountCents / 100,
      planName: planoAtual?.name ?? 'Mensalidade',
    }
  }, [planoAtual?.name])

  const consultarStatus = useCallback(async (id: string): Promise<PixChargeStatus> => {
    const s = await situacaoDaFatura(id)
    return s === 'paid' ? 'paid' : s === 'cancelled' ? 'expired' : 'pending'
  }, [])

  const disponivel = pagina?.available === true
  const cupomDoCadastro = pagina?.signupCoupon ?? null

  return (
    <>
      <PageHeader title="Assinatura" subtitle="Plano, fatura e pagamento" />

      <div className="statRow">
        <Stat
          label="Plano"
          value={planoAtual !== undefined && temPlanoEscolhido ? planoAtual.name : 'Nenhum plano'}
          hint={
            planoAtual !== undefined && temPlanoEscolhido
              ? `${reaisDeCentavos(planoAtual.monthlyPriceCents)}/mês`
              : 'escolha um plano abaixo'
          }
        />
        <Stat
          label="Situação"
          value={resumo.rotulo}
          hint={resumo.detalhe}
          tone={
            resumo.tom === 'positive'
              ? 'positive'
              : resumo.tom === 'neutral'
                ? 'neutral'
                : 'warning'
          }
        />
      </div>

      {erro !== null ? (
        <p className={styles.erro} role="alert">
          {erro}
        </p>
      ) : null}

      {canceladaAte !== null ? (
        <div className={styles.callout} role="status">
          <div>
            <strong className={styles.calloutTitle}>Assinatura cancelada</strong>
            <p className={styles.calloutText}>
              A loja funciona até {canceladaAte} e não haverá nova cobrança. Mudou de ideia? Escolha
              um plano abaixo: a próxima mensalidade só vence nessa data.
            </p>
          </div>
        </div>
      ) : null}

      {fatura !== null && !pagando ? (
        <div className={styles.callout}>
          <div>
            <strong className={styles.calloutTitle}>
              {fatura.status === 'overdue' ? 'Fatura vencida' : 'Fatura em aberto'}:{' '}
              {reaisDeCentavos(fatura.amountCents)}
            </strong>
            <p className={styles.calloutText}>
              {fatura.status === 'overdue'
                ? `Venceu em ${formatDate(fatura.dueDate)}. Enquanto a tolerância corre, tudo continua funcionando.`
                : `Vence em ${formatDate(fatura.dueDate)}. Pague pelo Pix e o acesso fica garantido na hora.`}
            </p>
          </div>
          {fatura.pix !== null ? (
            <Button onClick={() => setPagando(true)}>Pagar com Pix</Button>
          ) : (
            <ButtonLink href="/app/suporte">Falar com o suporte</ButtonLink>
          )}
        </div>
      ) : null}

      {pagando && fatura !== null ? (
        <div className={styles.pixWrap}>
          <CobrancaPix
            titulo={planoAtual?.name ?? 'Mensalidade'}
            subtitulo={`Fatura de ${formatDate(fatura.dueDate)}`}
            amount={fatura.amountCents / 100}
            criarCobranca={criarCobranca}
            consultarStatus={consultarStatus}
            onPago={() => {
              setPagando(false)
              void Promise.all([carregar(), recarregar()])
            }}
            textoSucesso="Pagamento recebido. Obrigado!"
          />
        </div>
      ) : null}

      <Card title="Planos">
        {!disponivel && pagina !== null ? (
          <p className={styles.aviso}>
            A cobrança da assinatura ainda não está ligada. Para escolher um plano, fale com o
            suporte.
          </p>
        ) : null}

        {pagina === null ? (
          <EmptyState title="Carregando os planos…" description="" />
        ) : (
          <div className={styles.planos}>
            {pagina.plans.map((p) => {
              const eOAtual = temPlanoEscolhido && atual?.planCode === p.code
              return (
                <div key={p.code} className={`${styles.plano} ${eOAtual ? styles.planoAtual : ''}`}>
                  <strong className={styles.planoNome}>{p.name}</strong>
                  <span className={styles.planoPreco}>
                    {reaisDeCentavos(p.monthlyPriceCents)}
                    <small>/mês</small>
                  </span>
                  <span className={styles.planoDescricao}>{p.description}</span>
                  <span className={styles.planoDescricao}>Todos os módulos e o assistente</span>
                  {previas[p.code]?.status === 'applied' && !temPlanoEscolhido ? (
                    <span className={styles.planoCupom}>
                      Com o cupom, a 1ª mensalidade sai por{' '}
                      {reaisDeCentavos(
                        (previas[p.code] as Extract<PreviaDoCupom, { status: 'applied' }>)
                          .finalCents,
                      )}
                    </span>
                  ) : null}
                  {eOAtual ? (
                    <span className={styles.planoMarca}>Seu plano</span>
                  ) : (
                    <Button
                      size="sm"
                      variant={temPlanoEscolhido ? 'secondary' : 'primary'}
                      disabled={!disponivel || escolhendo !== null}
                      onClick={() => void escolher(p.code)}
                    >
                      {escolhendo === p.code
                        ? 'Aguarde…'
                        : temPlanoEscolhido
                          ? 'Trocar para este'
                          : 'Escolher este plano'}
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {disponivel && !temPlanoEscolhido && cupomDoCadastro !== null ? (
          <p className={styles.cupomDoCadastro}>
            Cupom <strong>{cupomDoCadastro.code}</strong> do seu cadastro:{' '}
            {percentual(cupomDoCadastro.discountPercent)} de desconto na primeira mensalidade. Já
            está aplicado, é só escolher o plano.
          </p>
        ) : null}

        {disponivel && !temPlanoEscolhido && cupomDoCadastro === null && atual?.couponId == null ? (
          <div className={styles.cupom}>
            <Field label="Cupom de desconto" hint="Opcional. Vale na primeira mensalidade.">
              <Input
                value={cupom}
                onChange={(e) => {
                  setCupom(e.target.value)
                  setPrevias({})
                }}
                placeholder="Ex.: PARCEIRO10"
              />
            </Field>
            <Button
              size="sm"
              variant="secondary"
              disabled={cupom.trim() === ''}
              onClick={() => void conferirCupom()}
            >
              Conferir cupom
            </Button>
            {Object.values(previas)[0]?.status === 'rejected' ? (
              <p className={styles.erro}>
                {
                  (Object.values(previas)[0] as Extract<PreviaDoCupom, { status: 'rejected' }>)
                    .rejection.message
                }
              </p>
            ) : null}
          </div>
        ) : null}
      </Card>

      {disponivel && atual !== null && temPlanoEscolhido ? (
        <Card title="Cancelar assinatura">
          <p className={styles.aviso}>
            Sem fidelidade e sem multa. {consequenciaDeCancelar(atual)}
          </p>
          <Button variant="secondary" onClick={() => setConfirmandoCancelamento(true)}>
            Cancelar assinatura
          </Button>
        </Card>
      ) : null}

      {confirmandoCancelamento && atual !== null ? (
        <ConfirmarDialog
          titulo="Cancelar a assinatura?"
          descricao={consequenciaDeCancelar(atual)}
          rotuloConfirmar="Cancelar assinatura"
          rotuloDesistir="Voltar"
          tom="perigo"
          processando={cancelando}
          onConfirmar={() => void cancelar()}
          onCancelar={() => setConfirmandoCancelamento(false)}
        />
      ) : null}
    </>
  )
}
