import Link from 'next/link'
import { planos, precoDoPlano } from '@/content/site'
import { IconArrowRight, IconCheck, IconShield } from './Icons'
import styles from './Pricing.module.css'

/**
 * Os planos na pagina inicial — QST-002, NR-075.
 *
 * Tres precos, todos com o sistema inteiro: o que muda e a nota fiscal. A
 * escolha acontece DEPOIS do cadastro, em Assinatura — quem entra comeca pelo
 * periodo de teste, entao o botao leva todos ao mesmo cadastro.
 */
export default function Pricing() {
  return (
    <section className={`section ${styles.section}`} id="planos">
      <div className="container">
        <header className={styles.head}>
          <span className="eyebrow">Planos</span>
          <h2 className="sectionTitle">
            O sistema inteiro, <span className="gradientText">em qualquer plano</span>
          </h2>
          <p className="sectionLead">
            Sem cobrança por usuário e sem módulo escondido. O preço muda só pela nota fiscal que
            sua loja emite.
          </p>
        </header>

        <div className={styles.grade}>
          {planos.itens.map((p) => (
            <div key={p.code} className={styles.opcao}>
              <h3 className={styles.planName}>{p.name}</h3>
              <p className={styles.priceRow}>
                <strong className={styles.price}>{precoDoPlano(p.priceCents)}</strong>
                <span className={styles.period}>{planos.period}</span>
              </p>
              <p className={styles.descricao}>{p.description}</p>
              <Link href="/criar-conta" className={`btn btnPrimary ${styles.cta}`}>
                Começar agora
                <IconArrowRight size={18} />
              </Link>
            </div>
          ))}
        </div>

        <div className={styles.card}>
          <div className={styles.cardMain}>
            <span className={styles.badge}>{planos.badge}</span>
            <p className={styles.note}>{planos.note}</p>
            <p className={styles.secure}>
              <IconShield size={16} />
              Dados isolados por empresa e backup diário
            </p>
          </div>

          <ul className={styles.features}>
            {planos.features.map((feature) => (
              <li key={feature} className={styles.feature}>
                <span className={styles.check}>
                  <IconCheck size={13} />
                </span>
                {feature}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}
