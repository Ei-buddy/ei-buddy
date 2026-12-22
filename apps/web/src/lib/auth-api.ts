/**
 * ============================================================================
 * PONTOS DE INTEGRACAO COM O BACKEND
 * ============================================================================
 *
 * O login (`/api/session`, ver LoginForm), o cadastro (`createAccount`) e o
 * cupom de indicacao (`validateCoupon`) falam com a api. Nada aqui e simulado.
 */

/* -------------------------------------------------------------------------- */
/* Cadastro                                                                   */
/* -------------------------------------------------------------------------- */

export type CouponResult =
  | { status: 'valid'; code: string; partner: string; benefit: string }
  | { status: 'invalid'; message: string }

/**
 * Confere o cupom de quem indicou — RF-114, RF-115 (`GET /cupons/:codigo`).
 *
 * A tela chama com debounce. O beneficio e dito em PERCENTUAL e sem valor em
 * reais: o preco ainda nao existe (QST-002), e o desconto vale um ciclo
 * (ADR-0013) — dizer "nos 3 primeiros meses" prometeria o que ninguem cobra.
 */
export async function validateCoupon(code: string): Promise<CouponResult> {
  let resposta: Response
  try {
    resposta = await fetch(`/api/cupons/${encodeURIComponent(code.trim())}`, {
      credentials: 'same-origin',
    })
  } catch {
    return { status: 'invalid', message: 'Não foi possível conferir o cupom agora.' }
  }

  const corpo = (await resposta.json().catch(() => ({}))) as
    | { status: 'valid'; code: string; referrerLabel: string; discountPercent: number }
    | { status: 'rejected'; rejection: { message: string } }
    | { error?: { message?: string } }

  if (resposta.ok && 'status' in corpo && corpo.status === 'valid') {
    return {
      status: 'valid',
      code: corpo.code,
      partner: corpo.referrerLabel,
      benefit: `${String(corpo.discountPercent).replace('.', ',')}% de desconto na primeira mensalidade`,
    }
  }
  if (resposta.ok && 'status' in corpo && corpo.status === 'rejected') {
    return { status: 'invalid', message: corpo.rejection.message }
  }
  return {
    status: 'invalid',
    message:
      resposta.status === 429
        ? 'Muitas tentativas. Espere um minuto e tente de novo.'
        : ('error' in corpo && corpo.error?.message) || 'Não foi possível conferir o cupom agora.',
  }
}

export type PixKeyType = 'CPF' | 'CNPJ' | 'EMAIL' | 'PHONE' | 'EVP'

export type SignupData = {
  nome: string
  email: string
  telefone: string
  senha: string
  /**
   * A LOJA. Sem estes dois nao ha cadastro — RF-001, RF-002.
   *
   * Eles faltavam no formulario, e por isso o cadastro nao podia funcionar: a
   * api cria pessoa e empresa juntas, e uma pessoa sem loja nao consegue fazer
   * nada no sistema.
   */
  razaoSocial: string
  cnpj: string
  cupom: string | null
  /**
   * Conta de Parceiro — NR-115, ADR-0013. Ausente = lojista (default), mesmo
   * comportamento de sempre. Presente = candidatura pending; a sessao abre
   * normal, so o cupom do Parceiro fica inativo ate a aprovacao.
   */
  accountType?: 'parceiro'
  pixKey?: string
  pixKeyType?: PixKeyType
  partnerMessage?: string
  /** Ausente = o backend sugere a partir do nome da empresa (RF-03). */
  couponName?: string
}

/** Os campos que nao se repetem entre contas — achado do QA. */
export type CampoUnicoDoCadastro = 'email' | 'cnpj' | 'phone'

/**
 * O e-mail, o CNPJ ou o celular ja estao em uso? — achado do QA.
 *
 * Devolve a mensagem por campo em uso (vazio = tudo livre), ou `null` quando
 * nao deu para conferir agora (rede, limite de requisicoes). Nulo nao trava a
 * pessoa: o cadastro confere tudo de novo ao gravar.
 */
export async function conferirCadastro(campos: {
  email?: string
  cnpj?: string
  phone?: string
}): Promise<Partial<Record<CampoUnicoDoCadastro, string>> | null> {
  try {
    const r = await fetch('/api/auth/signup/disponibilidade', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(campos),
    })
    if (!r.ok) return null
    const corpo = (await r.json()) as {
      conflicts: { field: CampoUnicoDoCadastro; message: string }[]
    }
    return Object.fromEntries(corpo.conflicts.map((c) => [c.field, c.message]))
  } catch {
    return null
  }
}

/**
 * Cria a conta — NR-014, RF-001, RF-002.
 *
 * Devolve a sessao JA ABERTA: o token vai para o cookie `httpOnly` no proprio
 * handler, e quem cadastrou entra direto. Antes esta funcao era um `delay` que
 * devolvia um id inventado — nada era criado, e o login depois falhava sem
 * explicacao.
 */
export async function createAccount(
  data: SignupData,
): Promise<{ ok: true; accountId: string } | { ok: false; error: string }> {
  let resposta: Response
  try {
    resposta = await fetch('/api/auth/signup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        name: data.nome,
        email: data.email,
        /* Obrigatorio e unico entre contas — achado do QA. */
        phone: data.telefone,
        secret: data.senha,
        legalName: data.razaoSocial,
        cnpj: data.cnpj,
        /*
         * RF-02. Nao e um campo do formulario que viaja junto: o contrato
         * exige `true` literal, e a tela so chega aqui depois do checkbox
         * marcado (`disabled={!aceitou}`). Mandar o valor do estado abriria a
         * porta para um `false` chegar ao servidor e virar 400 sem que nada
         * na tela explicasse por que.
         */
        acceptedLegalTerms: true,
        /* So o cupom que a tela ja conferiu como valido: o servidor confere
           de novo e grava o vinculo com quem indicou (RF-114). */
        ...(data.cupom === null ? {} : { referralCode: data.cupom }),
        ...(data.accountType !== 'parceiro'
          ? {}
          : {
              account: {
                type: 'parceiro',
                pixKey: data.pixKey,
                pixKeyType: data.pixKeyType,
                message: data.partnerMessage,
                ...(data.couponName === undefined ? {} : { couponCode: data.couponName }),
              },
            }),
      }),
    })
  } catch {
    return { ok: false, error: 'Sem conexao. Verifique sua internet.' }
  }

  const corpo = (await resposta.json().catch(() => ({}))) as {
    userId?: string
    error?: { message?: string; fields?: { path: string; message: string }[] }
  }

  if (!resposta.ok) {
    /* A mensagem do CAMPO quando existe: "confira os campos indicados" nao diz
       qual campo, e o formulario precisa apontar para um. */
    const doCampo = corpo.error?.fields?.[0]?.message
    return {
      ok: false,
      error: doCampo ?? corpo.error?.message ?? 'Nao foi possivel criar a conta.',
    }
  }

  return { ok: true, accountId: corpo.userId ?? '' }
}
