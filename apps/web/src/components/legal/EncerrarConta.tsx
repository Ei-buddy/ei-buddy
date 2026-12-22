'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import ConfirmarDialog from '@/components/app/ConfirmarDialog'
import { Button } from '@/components/ui/Button'
import { listarChamados, pedidoDeEncerramento, pedirEncerramento } from '@/lib/suporte-api'

/**
 * Pedir o encerramento da conta — NR-288.
 *
 * E um pedido, e nao um botao que apaga: a loja tem documento fiscal que a lei
 * manda guardar, e apagar por engano nao tem volta. Quem conclui e a equipe,
 * depois de confirmar na conversa.
 */
export default function EncerrarConta({ classeDoTexto }: { classeDoTexto?: string }) {
  const [protocolo, setProtocolo] = useState<string | null>(null)
  const [confirmando, setConfirmando] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      const r = await listarChamados()
      if (r.ok) setProtocolo(pedidoDeEncerramento(r.dados.chamados)?.protocolo ?? null)
    })()
  }, [])

  async function pedir() {
    setErro(null)
    setEnviando(true)
    const r = await pedirEncerramento()
    setEnviando(false)
    setConfirmando(false)
    if (r.ok) setProtocolo(r.dados.protocolo)
    else setErro(r.erro)
  }

  if (protocolo !== null) {
    return (
      <p className={classeDoTexto} role="status">
        Pedido de encerramento registrado, protocolo <strong>{protocolo}</strong>. A equipe confirma
        com você em <Link href="/app/suporte">Suporte</Link> antes de apagar.
      </p>
    )
  }

  return (
    <>
      <p className={classeDoTexto}>
        Encerrar apaga o seu acesso e os dados da loja. As notas fiscais ficam por cinco anos, por
        obrigação legal. Antes, baixe a sua cópia em <Link href="/app/empresa">Empresa</Link>.
      </p>
      {erro !== null ? (
        <p className={classeDoTexto} role="alert">
          {erro}
        </p>
      ) : null}
      <Button variant="secondary" onClick={() => setConfirmando(true)}>
        Pedir o encerramento
      </Button>
      {confirmando ? (
        <ConfirmarDialog
          titulo="Encerrar a conta da loja?"
          descricao="A equipe confirma com você antes de apagar. Depois de concluído, não há como recuperar."
          rotuloConfirmar="Pedir o encerramento"
          tom="perigo"
          processando={enviando}
          onConfirmar={() => void pedir()}
          onCancelar={() => setConfirmando(false)}
        />
      ) : null}
    </>
  )
}
