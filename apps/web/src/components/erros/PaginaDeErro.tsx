import Image from 'next/image'
import type { ReactNode, Ref } from 'react'
import styles from './pagina-de-erro.module.css'

/**
 * A pagina inteira de "nao encontrada" e de "algo deu errado", fora do painel —
 * NR-308. Sem ela o Next mostrava a dele: em ingles, em branco, sem saida.
 */
export default function PaginaDeErro({
  titulo,
  texto,
  titleRef,
  children,
}: {
  titulo: string
  texto: string
  /** Para levar o foco ao titulo quando a tela aparece no lugar de outra. */
  titleRef?: Ref<HTMLHeadingElement>
  /** O que fazer agora: ao menos um caminho de volta. */
  children: ReactNode
}) {
  return (
    <main className={styles.pagina}>
      <Image src="/buddy.png" alt="" width={150} height={150} className={styles.buddy} />
      <h1 ref={titleRef} tabIndex={titleRef ? -1 : undefined} className={styles.titulo}>
        {titulo}
      </h1>
      <p className={styles.texto}>{texto}</p>
      <div className={styles.acoes}>{children}</div>
    </main>
  )
}
