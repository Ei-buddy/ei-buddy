import { encaminhar } from '@/lib/bff'

/** A fatura em aberto da mensalidade, com o Pix — NR-063. */
export async function GET() {
  return encaminhar('/assinatura/fatura')
}
