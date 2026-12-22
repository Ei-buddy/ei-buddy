'use client'

import { useState } from 'react'
import { Card, PageHeader } from '@/components/ui/UI'
import { Button } from '@/components/ui/Button'
import { type ConteudoDaExportacao, exportarDados, totalDeRegistros } from '@/lib/privacidade-api'
import styles from './empresa.module.css'

/**
 * Exportacao completa dos dados — NR-086, RF-125, RF-126, LGPD art. 18.
 *
 * O pacote baixa na hora, em `.zip`, e nao fica guardado no servidor (NR-284).
 *
 * ## A lista aparece, e nao e enfeite
 *
 * Depois de exportar, a tela diz quantos registros vieram de cada tipo. E o que
 * permite ao lojista dizer se o pacote esta completo — sem isso, ele recebe um
 * arquivo e so pode confiar. Confiar e exatamente o que um direito de
 * portabilidade nao deveria exigir.
 */
export default function MeusDados() {
  const [gerando, setGerando] = useState(false)
  const [conteudo, setConteudo] = useState<ConteudoDaExportacao | null>(null)
  const [erro, setErro] = useState<string | null>(null)

  async function exportar() {
    setGerando(true)
    setErro(null)

    const r = await exportarDados()
    setGerando(false)

    if (!r.ok) {
      setErro(r.erro)
      return
    }

    setConteudo(r.conteudo)
  }

  return (
    <>
      <PageHeader
        title="Seus dados"
        subtitle="Exportação completa, em formato aberto — LGPD art. 18"
      />

      <Card>
        <p className={styles.privacidadeTexto}>
          Você pode levar todos os dados desta empresa para outro sistema quando quiser: vendas,
          clientes, produtos, financeiro, estoque, notas fiscais e a trilha de auditoria. O pacote
          baixa na hora, em um arquivo .zip, e a tela mostra quantos registros de cada tipo vieram,
          para dar para conferir se veio tudo.
        </p>

        <p className={styles.privacidadeTexto}>
          A exportação continua disponível mesmo com a conta suspensa por falta de pagamento. Seus
          dados não servem de garantia de cobrança.
        </p>

        {/*
          Exportar a base inteira e auditado: quem gerou e quando ficam
          registrados. Dizer isso aqui e mais honesto que registrar em silencio.
        */}
        <p className={styles.privacidadeNota}>
          Cada exportação fica registrada na trilha de auditoria, com quem gerou e quando.
        </p>

        {erro !== null ? (
          <p className={styles.privacidadeErro} role="alert">
            {erro}
          </p>
        ) : null}

        <div className={styles.privacidadeAcoes}>
          <Button onClick={exportar} disabled={gerando}>
            {gerando ? 'Gerando o pacote...' : 'Exportar meus dados'}
          </Button>
        </div>

        {conteudo !== null ? (
          <div className={styles.privacidadeResultado} role="status">
            <h3 className={styles.privacidadeTitulo}>
              {conteudo.length > 0
                ? `Pacote baixado: ${totalDeRegistros(conteudo).toLocaleString('pt-BR')} registros`
                : 'Pacote baixado'}
            </h3>

            <p className={styles.privacidadeNota}>
              O arquivo está nos downloads deste aparelho. Ele tem dados pessoais dos seus clientes:
              guarde em lugar seguro.
            </p>

            {conteudo.length > 0 ? (
              <div className={styles.privacidadeTabelaWrap}>
                <table className={styles.privacidadeTabela}>
                  <thead>
                    <tr>
                      <th>Tipo de registro</th>
                      <th>Quantidade</th>
                    </tr>
                  </thead>
                  <tbody>
                    {conteudo.map((c) => (
                      <tr key={c.nome}>
                        <td>{c.nome}</td>
                        <td>{c.registros.toLocaleString('pt-BR')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : null}
      </Card>
    </>
  )
}
