-- Fatos para as metricas do produto e o funil por loja — NR-410, FR-021 a FR-025.
--
-- As metas M1 a M7 existiam so no papel. A conta e de `core`; aqui ficam os
-- fatos que faltavam e a leitura entre lojas, com a checagem de Super Admin e o
-- registro de quem leu na MESMA chamada.
--
-- ## O que o banco nao sabia
--
-- 1. Quando a loja completou o cadastro: so havia o estado de hoje.
-- 2. Quando a assinatura mudou de situacao: `restricted_at` e apagado quando a
--    loja regulariza, entao o bloqueio de um mes sumia do mes.
-- 3. Se um turno do Buddy foi da loja ou de um Super Admin dentro dela.
-- 4. Quais lojas sao do time.
--
-- ## Por que a soma por dia acontece aqui
--
-- Trazer cada venda de cada loja cresceria sem fim. O banco soma por dia e por
-- tudo que muda a conta (situacao, canal, sessao de Super Admin), sem descartar
-- nada: quem decide o que conta continua sendo `core`.
--
-- ## Reversao
--
-- Antes, volte o deploy da api: a versao nova grava `companies.data_completed_at`
-- e `ai_turns.is_by_platform_admin`. A anterior convive com tudo o que esta aqui.
--
--   DROP FUNCTION platform_company_mark_test(uuid, uuid, boolean);
--   DROP FUNCTION platform_metrics_facts(uuid, text, date, date, jsonb);
--   DROP FUNCTION company_metric_facts(uuid, text, date, date);
--   DROP FUNCTION platform_company_is_test(uuid);
--   DROP FUNCTION platform_admin_windows(uuid);
--   DROP FUNCTION platform_check_reader(uuid);
--   DROP TRIGGER subscriptions_registra_situacao ON subscriptions;
--   DROP FUNCTION subscription_status_record();
--   DROP TABLE subscription_status_changes, platform_test_companies, platform_admin_reads;
--   ALTER TABLE ai_turns DROP COLUMN is_by_platform_admin;
--   ALTER TABLE companies DROP COLUMN data_completed_at;
--
-- Perde a marca de loja de teste, o registro de leituras e o historico de
-- situacao da assinatura, que nao existem em outro lugar: copie as tres tabelas
-- antes.

-- ---------------------------------------------------------------------------
-- Quando o cadastro ficou completo
-- ---------------------------------------------------------------------------

ALTER TABLE companies ADD COLUMN data_completed_at timestamptz;

COMMENT ON COLUMN companies.data_completed_at IS
  'Quando os dados da empresa ficaram completos pela primeira vez (NR-410). A regra e isCompanyDataComplete, em core.';

/* So para as lojas que ja existem, e aproximado: a trilha diz que o endereco
   mudou, e nao se faltava algo antes. Sem mudanca na trilha, ele veio no cadastro. */
UPDATE companies c
   SET data_completed_at = COALESCE(
         (SELECT max(a.occurred_at)
            FROM audit_logs a
           WHERE a.company_id = c.id
             AND a.entity = 'Company'
             AND a.after -> 'campos' ? 'address'),
         c.created_at)
 WHERE NOT EXISTS (
   SELECT 1
     FROM unnest(ARRAY[c.legal_name, c.cnpj, c.email, c.phone, c.postal_code, c.street,
                       c.street_number, c.neighborhood, c.city, c.state]) AS field
    WHERE COALESCE(btrim(field), '') = '');

-- ---------------------------------------------------------------------------
-- O historico de situacao da assinatura
-- ---------------------------------------------------------------------------

CREATE TABLE subscription_status_changes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES companies (id) ON DELETE RESTRICT,
  /* CASCADE: e historico DA assinatura, e nao existe sem ela. */
  subscription_id uuid NOT NULL REFERENCES subscriptions (id) ON DELETE CASCADE,
  status          text NOT NULL
                    CHECK (status IN ('trial', 'active', 'overdue', 'restricted', 'cancelled')),
  changed_at      timestamptz NOT NULL
);

CREATE INDEX subscription_status_changes_por_loja
  ON subscription_status_changes (company_id, changed_at);

SELECT enable_tenant_isolation('subscription_status_changes');

COMMENT ON TABLE subscription_status_changes IS
  'Cada situacao por que a assinatura passou, com a data (NR-410, M6). Escrita so pelo gatilho de subscriptions.';

/* Por gatilho, e nao em cada caso de uso: a situacao muda em quatro lugares
   (cadastro, aviso do provedor, varredura e fatura paga na tela). */
CREATE FUNCTION subscription_status_record() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  INSERT INTO subscription_status_changes (company_id, subscription_id, status, changed_at)
  VALUES (NEW.company_id, NEW.id, NEW.status, NEW.updated_at);
  RETURN NEW;
END;
$$;

CREATE TRIGGER subscriptions_registra_situacao
  AFTER INSERT OR UPDATE OF status ON subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION subscription_status_record();

/* O que da para saber das assinaturas que ja existem: o inicio em teste, a
   primeira mensalidade paga e a situacao de hoje. Bloqueio ja regularizado nao
   deixou rastro e nao aparece. */
INSERT INTO subscription_status_changes (company_id, subscription_id, status, changed_at)
SELECT s.company_id, s.id, 'trial', s.created_at FROM subscriptions s
UNION ALL
SELECT s.company_id, s.id, 'active', GREATEST(min(c.paid_at), s.created_at)
  FROM subscriptions s
  JOIN subscription_cycles c ON c.subscription_id = s.id AND c.paid_at IS NOT NULL
 GROUP BY s.company_id, s.id, s.created_at
UNION ALL
SELECT s.company_id, s.id, s.status,
       GREATEST(COALESCE(s.cancelled_at, s.restricted_at, s.updated_at), s.created_at)
  FROM subscriptions s
 WHERE s.status IN ('overdue', 'restricted', 'cancelled')
    OR (s.status = 'active' AND NOT EXISTS (
          SELECT 1 FROM subscription_cycles c
           WHERE c.subscription_id = s.id AND c.paid_at IS NOT NULL));

-- ---------------------------------------------------------------------------
-- Uso da loja ou sessao de Super Admin?
-- ---------------------------------------------------------------------------

ALTER TABLE ai_turns ADD COLUMN is_by_platform_admin boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN ai_turns.is_by_platform_admin IS
  'Turno feito em sessao de Super Admin dentro da loja: custa, mas nao e uso dela (NR-410). Falso nos turnos anteriores a 0066, que nao guardaram quem falou.';

/* As duas leituras de baixo passam por cima da RLS, entao conferem de quem e a
   pergunta: a loja do contexto le so sobre si mesma. De todas, so dentro de
   `platform_metrics_facts`, que confere o Super Admin, liga `app.platform_scope`
   e desliga antes de devolver. Um `SET` na definicao dela faria isso sozinho, mas
   so superusuario pode, e quem aplica as migrations nao e. */
CREATE FUNCTION platform_check_reader(p_company_id uuid) RETURNS void
  LANGUAGE plpgsql
  STABLE
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF current_setting('app.platform_scope', true) = 'on' THEN
    RETURN;
  END IF;
  /* Sem contexto, `current_company_id` ja lanca. */
  IF p_company_id IS DISTINCT FROM current_company_id() THEN
    RAISE EXCEPTION 'Leitura da plataforma sobre outra loja que nao a do contexto.';
  END IF;
END;
$$;

/* Quando cada Super Admin esteve dentro da loja. Quem fecha o navegador nao
   "sai": o acesso fica sem fim, e vale ate a sessao ser encerrada ou expirar. A
   linha da sessao some no login seguinte, e ai o limite e a duracao dela, 12
   horas (DURACAO_DA_SESSAO_HORAS, em core). Sem esse limite, o Super Admin que
   tambem e dono teria todo o uso seguinte descontado da loja. */
CREATE FUNCTION platform_admin_windows(p_company_id uuid)
  RETURNS TABLE (user_id uuid, started_at timestamptz, ended_at timestamptz)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  PERFORM platform_check_reader(p_company_id);
  RETURN QUERY
    SELECT a.admin_user_id,
           a.started_at,
           COALESCE(
             a.ended_at,
             (SELECT min(LEAST(s.revoked_at, s.expires_at)) FROM sessions s
               WHERE s.admin_access_id = a.id),
             a.started_at + interval '12 hours')
      FROM platform_admin_access a
     WHERE a.target_company_id = p_company_id;
END;
$$;

COMMENT ON FUNCTION platform_admin_windows(uuid) IS
  'De quando a quando cada Super Admin esteve dentro da loja (NR-410). So ids e horas, sem a justificativa.';

-- ---------------------------------------------------------------------------
-- Loja de teste
-- ---------------------------------------------------------------------------

/* Tabela propria, e nao coluna em `companies`: a loja pode alterar a propria
   linha, e esta marca e so da plataforma. `target_company_id` pelo mesmo motivo
   de `platform_admin_access` (0008). */
CREATE TABLE platform_test_companies (
  target_company_id uuid PRIMARY KEY REFERENCES companies (id) ON DELETE CASCADE,
  is_test           boolean NOT NULL,
  marked_by         uuid NOT NULL REFERENCES users (id),
  marked_at         timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform_test_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_test_companies FORCE ROW LEVEL SECURITY;

COMMENT ON TABLE platform_test_companies IS
  'Lojas do time, separadas das metricas (NR-410). Sem linha = loja real. RLS sem politica: acesso so por funcao.';

CREATE FUNCTION platform_company_is_test(p_company_id uuid) RETURNS boolean
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  PERFORM platform_check_reader(p_company_id);
  RETURN COALESCE(
    (SELECT t.is_test FROM platform_test_companies t WHERE t.target_company_id = p_company_id),
    false);
END;
$$;

/* Repetir a mesma marca nao grava nada, nem na trilha. */
CREATE FUNCTION platform_company_mark_test(
  p_requested_by uuid,
  p_company_id   uuid,
  p_is_test      boolean
)
  RETURNS text
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  v_was_test boolean;
BEGIN
  IF NOT platform_admin_is(p_requested_by) THEN
    RAISE EXCEPTION 'Somente Super Admin marca loja de teste.';
  END IF;

  /* Trava a loja: dois cliques juntos gravariam a mesma mudanca duas vezes. */
  PERFORM 1 FROM companies WHERE id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  v_was_test := COALESCE(
    (SELECT t.is_test FROM platform_test_companies t WHERE t.target_company_id = p_company_id),
    false);
  IF v_was_test = p_is_test THEN
    RETURN 'unchanged';
  END IF;

  INSERT INTO platform_test_companies (target_company_id, is_test, marked_by)
  VALUES (p_company_id, p_is_test, p_requested_by)
  ON CONFLICT (target_company_id) DO UPDATE
     SET is_test = excluded.is_test, marked_by = excluded.marked_by, marked_at = now();

  INSERT INTO audit_logs
    (company_id, entity, entity_id, action, actor_id, channel, occurred_at, before, after)
  VALUES
    (p_company_id, 'Company', p_company_id, 'updated', p_requested_by, 'app', now(),
     jsonb_build_object('isTest', v_was_test), jsonb_build_object('isTest', p_is_test));

  RETURN 'changed';
END;
$$;

COMMENT ON FUNCTION platform_company_mark_test(uuid, uuid, boolean) IS
  'Marca ou desmarca loja de teste, com registro na trilha dela. So Super Admin (NR-410).';

-- ---------------------------------------------------------------------------
-- Quem leu dado de todas as lojas
-- ---------------------------------------------------------------------------

/* `platform_admin_access` guarda a entrada em UMA loja, com justificativa. Esta
   leitura e de todas de uma vez, entao tem registro proprio. */
CREATE TABLE platform_admin_reads (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NOT NULL REFERENCES users (id),
  resource      text NOT NULL CHECK (resource IN ('platform_metrics')),
  filters       jsonb NOT NULL,
  read_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_admin_reads_por_admin ON platform_admin_reads (admin_user_id, read_at DESC);
ALTER TABLE platform_admin_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admin_reads FORCE ROW LEVEL SECURITY;

COMMENT ON TABLE platform_admin_reads IS
  'Quem leu dado de todas as lojas, quando e com que filtro (RF-131, NR-410). Escrita so pela funcao que le.';

-- ---------------------------------------------------------------------------
-- Os fatos
-- ---------------------------------------------------------------------------

/* SECURITY INVOKER, de proposito: chamada pela aplicacao, a RLS vale, e ela ve
   so a loja do contexto (e falha sem contexto). So atravessa lojas dentro da
   funcao de baixo, que confere quem pede. Assim ha UMA consulta para a tela e
   para a rotina do resumo semanal. */
CREATE FUNCTION company_metric_facts(
  p_company_id uuid,
  p_time_zone  text,
  p_from       date,
  p_to         date
)
  RETURNS TABLE (
    company_id          uuid,
    company_name        text,
    is_test             boolean,
    is_active           boolean,
    deleted_at          timestamptz,
    created_at          timestamptz,
    data_completed_at   timestamptz,
    plan_code           text,
    subscription_status text,
    status_changes      jsonb,
    products            jsonb,
    sales               jsonb,
    ai_turns            jsonb
  )
  LANGUAGE sql
  STABLE
  AS $$
    SELECT
      c.id,
      COALESCE(c.trade_name, c.legal_name),
      platform_company_is_test(c.id),
      c.is_active,
      c.deleted_at,
      c.created_at,
      c.data_completed_at,
      sub.plan_code,
      sub.status,
      (SELECT jsonb_agg(jsonb_build_object('status', h.status, 'changedAt', h.changed_at)
                        ORDER BY h.changed_at)
         FROM subscription_status_changes h
        WHERE h.subscription_id = sub.id),
      /* As janelas saem uma vez por loja, e nao uma vez por venda. */
      (WITH admin_windows AS MATERIALIZED (SELECT * FROM platform_admin_windows(c.id))
       SELECT jsonb_agg(to_jsonb(g))
         FROM (SELECT EXISTS (SELECT 1 FROM admin_windows w
                               WHERE w.user_id = p.created_by
                                 AND p.created_at BETWEEN w.started_at AND w.ended_at)
                        AS "isByPlatformAdmin",
                      min(p.created_at) AS "firstAt"
                 FROM products p
                WHERE p.company_id = c.id
                GROUP BY 1) g),
      (WITH admin_windows AS MATERIALIZED (SELECT * FROM platform_admin_windows(c.id))
       SELECT jsonb_agg(to_jsonb(g))
         FROM (SELECT (s.created_at AT TIME ZONE p_time_zone)::date AS day,
                      s.channel,
                      s.status,
                      /* A mensagem no WhatsApp nao passa por sessao: e da pessoa. */
                      s.channel <> 'whatsapp'
                        AND EXISTS (SELECT 1 FROM admin_windows w
                                     WHERE w.user_id = s.created_by
                                       AND s.created_at BETWEEN w.started_at AND w.ended_at)
                        AS "isByPlatformAdmin",
                      s.created_at < c.created_at AS "isBeforeAccount",
                      count(*) AS count,
                      min(s.created_at) AS "firstAt"
                 FROM sales s
                WHERE s.company_id = c.id
                GROUP BY 1, 2, 3, 4, 5) g),
      (SELECT jsonb_agg(to_jsonb(g))
         FROM (SELECT t.outcome,
                      t.is_by_platform_admin AS "isByPlatformAdmin",
                      count(*) AS turns,
                      sum(t.input_tokens) AS "inputTokens",
                      sum(t.output_tokens) AS "outputTokens",
                      sum(t.duration_ms) AS "durationMs",
                      COALESCE(sum(t.cost_usd_micros), 0) AS "costUsdMicros",
                      count(*) FILTER (WHERE t.cost_usd_micros IS NULL) AS "unpricedTurns"
                 FROM ai_turns t
                WHERE t.company_id = c.id
                  AND t.occurred_at >= p_from::timestamp AT TIME ZONE p_time_zone
                  AND t.occurred_at < (p_to + 1)::timestamp AT TIME ZONE p_time_zone
                GROUP BY 1, 2) g)
      FROM companies c
      LEFT JOIN subscriptions sub ON sub.company_id = c.id AND sub.deleted_at IS NULL
     /* O filtro repete a RLS, para valer mesmo num papel que a ignora. */
     WHERE p_company_id IS NULL OR c.id = p_company_id
     ORDER BY c.created_at, c.id
  $$;

COMMENT ON FUNCTION company_metric_facts(uuid, text, date, date) IS
  'Contagens e datas de que as metricas saem (NR-410). Sem SECURITY DEFINER: fora de platform_metrics_facts, le so a loja do contexto.';

CREATE FUNCTION platform_metrics_facts(
  p_requested_by uuid,
  p_time_zone    text,
  p_from         date,
  p_to           date,
  p_filters      jsonb
)
  RETURNS TABLE (
    company_id          uuid,
    company_name        text,
    is_test             boolean,
    is_active           boolean,
    deleted_at          timestamptz,
    created_at          timestamptz,
    data_completed_at   timestamptz,
    plan_code           text,
    subscription_status text,
    status_changes      jsonb,
    products            jsonb,
    sales               jsonb,
    ai_turns            jsonb
  )
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT platform_admin_is(p_requested_by) THEN
    RAISE EXCEPTION 'Somente Super Admin ve as metricas da plataforma.';
  END IF;

  INSERT INTO platform_admin_reads (admin_user_id, resource, filters)
  VALUES (p_requested_by, 'platform_metrics', p_filters);

  /* Se a leitura falhar, a transacao desfaz o ajuste junto. */
  PERFORM set_config('app.platform_scope', 'on', true);
  RETURN QUERY SELECT * FROM company_metric_facts(NULL, p_time_zone, p_from, p_to);
  PERFORM set_config('app.platform_scope', '', true);
END;
$$;

COMMENT ON FUNCTION platform_metrics_facts(uuid, text, date, date, jsonb) IS
  'Os fatos de todas as lojas, so para Super Admin. A leitura fica em platform_admin_reads (NR-410, RF-131).';

-- Executaveis por todos, como as da 0008: quem decide e a checagem la dentro.
GRANT EXECUTE ON FUNCTION platform_check_reader(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION platform_admin_windows(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION platform_company_is_test(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION platform_company_mark_test(uuid, uuid, boolean) TO PUBLIC;
GRANT EXECUTE ON FUNCTION company_metric_facts(uuid, text, date, date) TO PUBLIC;
GRANT EXECUTE ON FUNCTION platform_metrics_facts(uuid, text, date, date, jsonb) TO PUBLIC;
