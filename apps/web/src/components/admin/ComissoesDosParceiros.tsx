'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Card, EmptyState, Input } from '@/components/ui/UI'
import { formatDate, formatMoney } from '@/lib/format'
import { novoId } from '@/lib/id'
import {
  listarComissoes,
  registrarRepasse,
  ROTULO_TIPO_DE_CHAVE,
  type ComissaoDoParceiro,
} from '@/lib/partners-api'
import { centavosDoTexto } from '@/lib/valor'
import styles from './lista-vip.module.css'

/**
 * A comissao de cada Parceiro, para o Super Admin — NR-279, ADR-0013.
 *
 * O Pix sai do banco da EiBuddy, por fora. Aqui fica quanto se deve, a chave
 * para copiar e o registro do que ja foi pago — o servidor recusa valor acima do
 * saldo.
 */
export default function ComissoesDosParceiros() {
  const [parceiros, setParceiros] = useState<ComissaoDoParceiro[] | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [repasse, setRepasse] = useState<{
    partnerId: string
    payoutId: string
    valor: string
  } | null>(null)
  const [salvando, setSalvando] = useState(false)

  async function carregar() {
    const r = await listarComissoes()
    if (r.ok) {
      setErro(null)
      setParceiros(r.dados.partners)
    } else setErro(r.erro)
  }

  useEffect(() => {
    void (async () => {
      await carregar()
    })()
  }, [])

  function abrir(p: ComissaoDoParceiro) {
    setErro(null)
    setRepasse({
      partnerId: p.partnerId,
      payoutId: novoId(),
      valor: (p.balanceCents / 100).toFixed(2).replace('.', ','),
    })
  }

  const centavos = repasse === null ? null : centavosDoTexto(repasse.valor)

  async function registrar() {
    if (repasse === null || centavos === null || centavos <= 0) return
    setSalvando(true)
    const r = await registrarRepasse(repasse.partnerId, {
      payoutId: repasse.payoutId,
      amountCents: centavos,
    })
    setSalvando(false)
    if (!r.ok) {
      setErro(r.erro)
      return
    }
    setRepasse(null)
    await carregar()
  }

  return (
    <Card title="Comissões">
      {erro !== null ? (
        <p className={styles.erroDaComissao} role="alert">
          {erro}
        </p>
      ) : null}
      {parceiros === null ? (
        <p className={styles.vazio}>{erro === null ? 'Carregando...' : ''}</p>
      ) : parceiros.length === 0 ? (
        <EmptyState
          title="Nenhum Parceiro ativo"
          description="Quando uma candidatura for aprovada, o Parceiro aparece aqui com o que tem a receber."
        />
      ) : (
        <div className={styles.tabelaWrap}>
          <table className={styles.tabela}>
            <thead>
              <tr>
                <th>Parceiro</th>
                <th>Cupom</th>
                <th>Indicações</th>
                <th>Ganhou</th>
                <th>Já pago</th>
                <th>A pagar</th>
                <th>Chave PIX</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {parceiros.map((p) => (
                <tr key={p.partnerId}>
                  <td>
                    {p.companyName}
                    <br />
                    <span className={styles.vazio}>{p.companyPhone}</span>
                  </td>
                  <td>
                    {p.couponCode ?? '—'}
                    <br />
                    <span className={styles.vazio}>
                      {String(p.commissionPercent).replace('.', ',')}%
                    </span>
                  </td>
                  <td>{p.referredCount}</td>
                  <td>{formatMoney(p.earnedCents / 100)}</td>
                  <td>
                    {formatMoney(p.paidCents / 100)}
                    {p.lastPayoutAt !== null ? (
                      <>
                        <br />
                        <span className={styles.vazio}>em {formatDate(p.lastPayoutAt)}</span>
                      </>
                    ) : null}
                  </td>
                  <td>
                    <strong>{formatMoney(p.balanceCents / 100)}</strong>
                    {p.balanceCents < 0 ? (
                      <>
                        <br />
                        <span className={styles.vazio}>descontar do próximo</span>
                      </>
                    ) : null}
                  </td>
                  <td>
                    {p.pixKey}
                    <br />
                    <span className={styles.vazio}>{ROTULO_TIPO_DE_CHAVE[p.pixKeyType]}</span>
                  </td>
                  <td>
                    {repasse?.partnerId === p.partnerId ? (
                      <div className={styles.repasse}>
                        <Input
                          aria-label={`Valor pago a ${p.companyName}`}
                          inputMode="decimal"
                          value={repasse.valor}
                          onChange={(e) => setRepasse({ ...repasse, valor: e.target.value })}
                        />
                        <div className={styles.repasseAcoes}>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={salvando}
                            onClick={() => setRepasse(null)}
                          >
                            Voltar
                          </Button>
                          <Button
                            size="sm"
                            disabled={salvando || centavos === null || centavos <= 0}
                            onClick={() => void registrar()}
                          >
                            {salvando ? 'Registrando...' : 'Já fiz o Pix'}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={p.balanceCents <= 0 || salvando}
                        onClick={() => abrir(p)}
                      >
                        Registrar pagamento
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
