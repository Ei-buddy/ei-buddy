import type { Metadata } from 'next'
import PaginaLegal, { Pendente } from '@/components/legal/PaginaLegal'
import { BRAND } from '@/content/site'

export const metadata: Metadata = {
  title: 'Encerrar a conta',
  description: 'Como pedir o encerramento da conta e a exclusão dos dados.',
}

/**
 * Como encerrar a conta — NR-288.
 *
 * Publica de proposito: a Google Play exige, no cadastro do aplicativo, um
 * endereco que funcione para quem ja desinstalou o app. A Apple exige que o
 * pedido possa nascer DENTRO dele, e isso esta em Privacidade e Termos.
 *
 * Diz so o que e verdade hoje: quem apaga e a equipe, depois de confirmar com a
 * pessoa, e o prazo de guarda alem do fiscal ainda e decisao da DEC-016.
 */
export default function EncerrarConta() {
  return (
    <PaginaLegal eyebrow="Sua conta" titulo="Encerrar a conta" atualizadoEm="2026-12-22">
      <p>
        Você pode encerrar a sua conta no {BRAND} quando quiser, pelo site ou pelo aplicativo, com a
        assinatura em dia ou não.
      </p>

      <h2>Como pedir</h2>

      <ol>
        <li>
          Entre na sua conta, em <a href="/login">eibuddy.com.br/login</a> ou no aplicativo.
        </li>
        <li>
          Se quiser guardar seus dados, baixe a cópia completa em <strong>Empresa</strong>, em
          &quot;Exportar meus dados&quot;.
        </li>
        <li>
          Abra <strong>Privacidade e Termos</strong> e toque em{' '}
          <strong>Pedir o encerramento</strong>.
        </li>
      </ol>

      <p>
        Você recebe um protocolo na hora. A nossa equipe responde em <strong>Suporte</strong>,
        dentro do sistema, e confirma com você antes de apagar: encerrar uma loja não tem volta.
      </p>

      <h2>O que é apagado</h2>

      <p>
        Seu acesso, o cadastro da loja e dos clientes dela, produtos, fotos, anexos, agenda e
        conversas com o assistente. A cobrança da mensalidade para.
      </p>

      <h2>O que fica</h2>

      <p>
        As notas fiscais emitidas e os registros ligados a elas ficam por cinco anos, porque a
        legislação fiscal obriga. Eles deixam de ser usados para qualquer outra coisa.
      </p>

      <Pendente>
        O prazo de resposta e a guarda dos demais dados depois do encerramento serão publicados aqui
        com a revisão jurídica.
      </Pendente>
    </PaginaLegal>
  )
}
