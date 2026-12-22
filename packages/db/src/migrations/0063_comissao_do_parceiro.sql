-- Comissao do Parceiro e o reenvio da candidatura — NR-279, ADR-0013.
--
-- ## O que faltava
--
-- O cadastro promete "comissao recorrente por cliente", a ADR-0013 guardou o
-- percentual (`partners.commission_percent`) e o vinculo permanente
-- (`coupon_redemptions`), e deixou o calculo para depois. O depois e agora: sem
-- registrar cada mensalidade paga, ninguem saberia quanto deve a cada Parceiro.
--
-- ## As tres pecas
--
-- 1. `subscription_cycles` (existe desde a 0007, vazia) passa a guardar cada
--    mensalidade que o provedor diz ter sido paga. Um registro por fatura.
-- 2. `partner_commissions`: uma linha por mensalidade paga de loja indicada, com
--    a base e o percentual COPIADOS. Mudar o percentual do Parceiro amanha nao
--    reescreve o que ele ja ganhou — mesma disciplina do resgate.
-- 3. `partner_payouts`: o que ja foi pago ao Parceiro, com quem e quando.
--
-- O saldo e comissao das mensalidades que continuam pagas menos os repasses.
-- Mensalidade estornada sai da conta sozinha, sem apagar linha: se o repasse ja
-- tinha sido feito, o saldo fica negativo e o proximo desconta.
--
-- ## A comissao nasce no banco, por gatilho
--
-- Quem grava a mensalidade e a varredura, no contexto da loja INDICADA, e a RLS
-- nao a deixa ler o Parceiro (nem deveria). O gatilho e `SECURITY DEFINER` e faz
-- a ponte na mesma transacao: nao existe mensalidade registrada sem a comissao
-- dela.
--
-- ## Quem le o que
--
-- `partner_commissions` e `partner_payouts` ligam empresas diferentes: RLS
-- forcada sem politica, como `coupon_redemptions`. O Super Admin le tudo pela
-- funcao que confere `platform_admin_is`; o Parceiro le so o proprio total, sem
-- saber QUEM pagou — a mensalidade da outra loja nao e assunto dele.

CREATE UNIQUE INDEX subscription_cycles_fatura_unica
  ON subscription_cycles (company_id, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;

CREATE TABLE partner_commissions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id          uuid NOT NULL REFERENCES partners (id) ON DELETE RESTRICT,
  referred_company_id uuid NOT NULL REFERENCES companies (id) ON DELETE RESTRICT,
  cycle_id            uuid NOT NULL REFERENCES subscription_cycles (id) ON DELETE RESTRICT,
  base_cents          bigint NOT NULL CHECK (base_cents >= 0),
  commission_percent  numeric(7, 4) NOT NULL,
  amount_cents        bigint NOT NULL CHECK (amount_cents >= 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT partner_commissions_uma_por_mensalidade UNIQUE (cycle_id)
);
CREATE INDEX partner_commissions_por_parceiro ON partner_commissions (partner_id, created_at DESC);
ALTER TABLE partner_commissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_commissions FORCE ROW LEVEL SECURITY;
COMMENT ON TABLE partner_commissions IS
  'Uma linha por mensalidade paga de loja indicada, com base e percentual copiados (ADR-0013, NR-279). RLS sem politica: acesso so pelas funcoes partner_commission_*.';

CREATE TABLE partner_payouts (
  /* O id vem de quem registra: o mesmo clique enviado duas vezes e o mesmo repasse. */
  id           uuid PRIMARY KEY,
  partner_id   uuid NOT NULL REFERENCES partners (id) ON DELETE RESTRICT,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  note         text,
  paid_by      uuid NOT NULL REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX partner_payouts_por_parceiro ON partner_payouts (partner_id, created_at DESC);
ALTER TABLE partner_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_payouts FORCE ROW LEVEL SECURITY;
COMMENT ON TABLE partner_payouts IS
  'Repasse feito a um Parceiro, com quem registrou (NR-279). O dinheiro sai por fora, no Pix; aqui fica a prova. RLS sem politica.';

-- ---------------------------------------------------------------------------
-- A comissao nasce com a mensalidade
-- ---------------------------------------------------------------------------

CREATE FUNCTION partner_commission_from_cycle() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  INSERT INTO partner_commissions (
    partner_id, referred_company_id, cycle_id, base_cents, commission_percent, amount_cents
  )
  SELECT p.id, NEW.company_id, NEW.id, NEW.amount_cents, p.commission_percent,
         round(NEW.amount_cents * p.commission_percent / 100)::bigint
    FROM coupon_redemptions r
    JOIN partners p ON p.id = r.referrer_partner_id
   WHERE r.redeemed_company_id = NEW.company_id
     AND r.kind = 'partner'
     AND p.status = 'active'
     AND p.deleted_at IS NULL
  ON CONFLICT (cycle_id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER subscription_cycles_gera_comissao
  AFTER INSERT OR UPDATE OF status ON subscription_cycles
  FOR EACH ROW
  WHEN (NEW.status = 'paid')
  EXECUTE FUNCTION partner_commission_from_cycle();

-- ---------------------------------------------------------------------------
-- Leituras
-- ---------------------------------------------------------------------------

/* Os totais de um Parceiro, num lugar so: a tela do Super Admin, a do Parceiro e
   a trava do repasse nao podem ter tres contas. */
CREATE FUNCTION partner_commission_totals(p_partner_id uuid)
  RETURNS TABLE (
    referred_count bigint,
    earned_cents   bigint,
    paid_cents     bigint,
    last_payout_at timestamptz
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT
      (SELECT count(*) FROM coupon_redemptions r WHERE r.referrer_partner_id = p_partner_id),
      (SELECT COALESCE(sum(c.amount_cents), 0)::bigint
         FROM partner_commissions c
         JOIN subscription_cycles s ON s.id = c.cycle_id AND s.status = 'paid'
        WHERE c.partner_id = p_partner_id),
      (SELECT COALESCE(sum(o.amount_cents), 0)::bigint
         FROM partner_payouts o WHERE o.partner_id = p_partner_id),
      (SELECT max(o.created_at) FROM partner_payouts o WHERE o.partner_id = p_partner_id)
  $$;

/* So as outras funcoes a chamam: solta, responderia o total de qualquer Parceiro. */
REVOKE ALL ON FUNCTION partner_commission_totals(uuid) FROM PUBLIC;

CREATE FUNCTION partner_commission_list(p_requested_by uuid)
  RETURNS TABLE (
    partner_id         uuid,
    company_name       text,
    company_phone      text,
    company_email      text,
    pix_key            text,
    pix_key_type       text,
    coupon_code        text,
    commission_percent numeric,
    referred_count     bigint,
    earned_cents       bigint,
    paid_cents         bigint,
    last_payout_at     timestamptz
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT platform_admin_is(p_requested_by) THEN
    RAISE EXCEPTION 'Apenas Super Admin pode ver a comissao dos Parceiros.';
  END IF;

  RETURN QUERY
    SELECT p.id, COALESCE(c.trade_name, c.legal_name), c.phone, c.email,
           p.pix_key, p.pix_key_type,
           (SELECT co.code FROM coupons co WHERE co.partner_id = p.id AND co.deleted_at IS NULL
             ORDER BY co.created_at LIMIT 1),
           p.commission_percent, t.referred_count, t.earned_cents, t.paid_cents, t.last_payout_at
      FROM partners p
      JOIN companies c ON c.id = p.owner_company_id
      CROSS JOIN LATERAL partner_commission_totals(p.id) t
     WHERE p.status = 'active' AND p.deleted_at IS NULL
     ORDER BY t.earned_cents - t.paid_cents DESC, 2;
END;
$$;

COMMENT ON FUNCTION partner_commission_list(uuid) IS
  'Os Parceiros ativos com o que ganharam e o que ja receberam — so Super Admin (NR-279).';

CREATE FUNCTION partner_commission_of_company()
  RETURNS TABLE (
    commission_percent numeric,
    referred_count     bigint,
    earned_cents       bigint,
    paid_cents         bigint,
    last_payout_at     timestamptz
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT p.commission_percent, t.referred_count, t.earned_cents, t.paid_cents, t.last_payout_at
      FROM partners p
      CROSS JOIN LATERAL partner_commission_totals(p.id) t
     WHERE p.owner_company_id = current_company_id()
       AND p.status = 'active' AND p.deleted_at IS NULL
  $$;

COMMENT ON FUNCTION partner_commission_of_company() IS
  'O total do Parceiro que e a empresa do CONTEXTO — nunca de um id recebido, e sem dizer quem pagou (NR-279).';

-- ---------------------------------------------------------------------------
-- O repasse
-- ---------------------------------------------------------------------------

CREATE FUNCTION partner_payout_record(
  p_requested_by uuid,
  p_payout_id    uuid,
  p_partner_id   uuid,
  p_amount_cents bigint,
  p_note         text
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  v_saldo bigint;
BEGIN
  IF NOT platform_admin_is(p_requested_by) THEN
    RAISE EXCEPTION 'Apenas Super Admin pode registrar repasse a Parceiro.';
  END IF;

  /* Trava a linha: dois repasses ao mesmo tempo leriam o mesmo saldo. */
  PERFORM 1 FROM partners WHERE id = p_partner_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parceiro nao encontrado.';
  END IF;

  /* O mesmo pedido de novo (clique duplo, rede que caiu na volta) ja esta feito. */
  IF EXISTS (SELECT 1 FROM partner_payouts WHERE id = p_payout_id) THEN
    RETURN;
  END IF;

  SELECT t.earned_cents - t.paid_cents INTO v_saldo FROM partner_commission_totals(p_partner_id) t;
  IF p_amount_cents > v_saldo THEN
    RAISE EXCEPTION 'O valor passa do que ha a pagar a este Parceiro.';
  END IF;

  INSERT INTO partner_payouts (id, partner_id, amount_cents, note, paid_by)
  VALUES (p_payout_id, p_partner_id, p_amount_cents, p_note, p_requested_by);
END;
$$;

COMMENT ON FUNCTION partner_payout_record(uuid, uuid, uuid, bigint, text) IS
  'Registra o Pix ja feito a um Parceiro. Idempotente pelo id, e nunca acima do saldo (NR-279).';

-- ---------------------------------------------------------------------------
-- O reenvio perdia o TIPO da chave Pix
-- ---------------------------------------------------------------------------

/* A 0014 gravava a chave nova e mantinha o tipo antigo: quem trocava o CPF por um
   e-mail ficava com "CPF: maria@..." na tela de quem paga. */
DROP FUNCTION partner_application_resend(uuid, text, text);

CREATE FUNCTION partner_application_resend(
  p_owner_company_id uuid,
  p_pix_key text,
  p_message text,
  /* Opcional para a versao anterior da api, que chama com tres, durante o deploy. */
  p_pix_key_type text DEFAULT NULL
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status INTO v_status FROM partners
   WHERE owner_company_id = p_owner_company_id AND deleted_at IS NULL FOR UPDATE;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Nenhuma candidatura de Parceiro encontrada para esta empresa.';
  END IF;

  IF v_status != 'rejected' THEN
    RAISE EXCEPTION 'So e possivel reenviar uma candidatura recusada.';
  END IF;

  UPDATE partners
     SET status = 'pending',
         pix_key = p_pix_key,
         pix_key_type = COALESCE(p_pix_key_type, pix_key_type),
         message = p_message,
         reviewed_by = NULL,
         reviewed_at = NULL,
         review_note = NULL,
         updated_at = now()
   WHERE owner_company_id = p_owner_company_id AND deleted_at IS NULL;
END;
$$;

COMMENT ON FUNCTION partner_application_resend(uuid, text, text, text) IS
  'Reabre uma candidatura recusada para pending, sem carencia, com a chave e o TIPO novos (ADR-0013, NR-279).';
