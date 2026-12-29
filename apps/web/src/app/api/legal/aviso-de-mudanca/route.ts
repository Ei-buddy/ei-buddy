import { encaminhar } from '@/lib/bff'

/** O aviso de que a politica vai mudar, se a pessoa ainda nao viu — NR-415. */
export async function GET() {
  return encaminhar('/legal/aviso-de-mudanca')
}
