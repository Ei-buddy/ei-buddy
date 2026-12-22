import Image from 'next/image'
import type { ReactNode } from 'react'
import styles from './pagina-de-erro.module.css'

/**
 * A pagina inteira de "nao encontrada" e de "algo deu errado", fora do painel —
 * NR-308. Sem ela o Next mostrava a dele: em ingles, em branco, sem saida.
 */
export default function PaginaDeErro({
  titulo,
  texto,
  children,
}: {
  titulo: string
  texto: string
  /** O que fazer agora: ao menos um caminho de volta. */
  children: ReactNode
}) {
  return (
    <main className={styles.pagina}>
      <Image src="/buddy.png" alt="" width={150} height={150} className={styles.buddy} />
      <h1 className={styles.titulo}>{titulo}</h1>
      <p className={styles.texto}>{texto}</p>
      <div className={styles.acoes}>{children}</div>
    </main>
  )
}
