'use client'

import { useState } from 'react'
import { IconBox } from '@/components/Icons'
import { urlDoArquivo } from '@/lib/arquivos-api'
import styles from './arquivos.module.css'

/**
 * A foto do produto, ou o icone quando nao ha — NR-285.
 *
 * Decorativa (`alt` vazio): em toda tela que a mostra, o nome do produto esta
 * escrito ao lado.
 *
 * Quem usa da o quadrado. Foto que nao carrega volta ao icone: a imagem
 * quebrada do navegador, numa lista, parece defeito do sistema inteiro.
 */
export default function FotoDoProduto({
  fotoId,
  icone,
}: {
  fotoId: string | null
  /** O lado do icone, em pixels. */
  icone: number
}) {
  const [falhou, setFalhou] = useState<string | null>(null)
  if (fotoId === null || falhou === fotoId) return <IconBox size={icone} />

  return (
    /* O `next/image` buscaria a foto pelo servidor, sem a sessao de quem esta
       olhando, e receberia 401. Ela ja vem do tamanho certo. */
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src={urlDoArquivo(fotoId)}
      alt=""
      loading="lazy"
      decoding="async"
      className={styles.miniatura}
      onError={() => setFalhou(fotoId)}
    />
  )
}
