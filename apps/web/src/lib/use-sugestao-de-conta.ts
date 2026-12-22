'use client'

import { useEffect, useState } from 'react'
import { sugerirConta, type ContaContabil } from './contabilidade-api'

/**
 * A sugestao de plano de conta para o fornecedor digitado — RF-084, NR-280.
 *
 * Espera a digitacao parar. A resposta guarda de QUEM e: enquanto a nova nao
 * chega, a do fornecedor anterior nao aparece.
 */
export function useSugestaoDeConta(fornecedor: string, ligado: boolean): ContaContabil | null {
  const nome = fornecedor.trim()
  const [resposta, setResposta] = useState<{ nome: string; conta: ContaContabil | null } | null>(
    null,
  )

  useEffect(() => {
    if (!ligado || nome.length < 2) return
    let cancelado = false
    const espera = setTimeout(() => {
      void sugerirConta(nome).then((conta) => {
        if (!cancelado) setResposta({ nome, conta })
      })
    }, 400)
    return () => {
      cancelado = true
      clearTimeout(espera)
    }
  }, [nome, ligado])

  return ligado && resposta?.nome === nome ? resposta.conta : null
}
