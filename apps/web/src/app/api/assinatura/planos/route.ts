import { encaminhar } from '@/lib/bff'

/** Os planos, se a cobranca esta ligada, e a assinatura atual — NR-075. */
export async function GET() {
  return encaminhar('/assinatura/planos')
}
