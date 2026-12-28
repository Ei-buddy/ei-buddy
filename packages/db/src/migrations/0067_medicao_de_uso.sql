-- O pedido para nao ser medida — NR-412, FR-032.
--
-- A Politica de Privacidade promete: a loja que pedir, pelo Suporte, deixa de ter
-- o uso das telas repassado ao PostHog. Ate aqui nao havia onde guardar o pedido.
--
-- ## So o pedido, e nenhum evento
--
-- O evento de uso passa pela api e nao fica no nosso banco (spec 014). Aqui mora
-- so a decisao da loja, com quem a registrou.
--
-- ## Reversao
--
--   DROP FUNCTION platform_company_set_usage_measured(uuid, uuid, boolean);
--   DROP FUNCTION platform_company_usage_measured(uuid, uuid);
--   DROP FUNCTION company_usage_can_be_measured(uuid, uuid, timestamptz);
--   DROP TABLE platform_usage_opt_outs;
--
-- Antes, desligue `USAGE_EVENTS_ENABLED`: sem a funcao, a rota de eventos responde
-- erro. A tabela guarda o pedido das lojas, que nao existe em outro lugar: copie-a
-- antes, e nao religue a medicao sem ela.

/* Tabela propria, e nao coluna em `companies`, e `target_company_id`: os mesmos
   motivos de `platform_test_companies` (0066). */
CREATE TABLE platform_usage_opt_outs (
  target_company_id uuid PRIMARY KEY REFERENCES companies (id) ON DELETE CASCADE,
  is_measured       boolean NOT NULL,
  changed_by        uuid NOT NULL REFERENCES users (id),
  changed_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform_usage_opt_outs ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_usage_opt_outs FORCE ROW LEVEL SECURITY;

COMMENT ON TABLE platform_usage_opt_outs IS
  'Lojas que pediram para nao ter o uso medido (NR-412). Sem linha = nunca pediu. RLS sem politica: acesso so por funcao.';

/* Consultada a cada lote de eventos. Loja encerrada nao e medida: depois que os
   eventos dela sao apagados (NR-416), nenhum pode voltar. O Super Admin dentro da
   loja tambem nao: nao e uso dela. */
CREATE FUNCTION company_usage_can_be_measured(
  p_company_id uuid,
  p_user_id    uuid,
  p_at         timestamptz
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (SELECT 1 FROM companies c
                    WHERE c.id = p_company_id AND c.is_active AND c.deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM platform_usage_opt_outs o
                        WHERE o.target_company_id = p_company_id AND NOT o.is_measured)
       AND NOT EXISTS (SELECT 1 FROM platform_admin_windows(p_company_id) w
                        WHERE w.user_id = p_user_id
                          AND p_at BETWEEN w.started_at AND w.ended_at)
  $$;

COMMENT ON FUNCTION company_usage_can_be_measured(uuid, uuid, timestamptz) IS
  'Se o uso desta pessoa nesta loja pode ser medido agora (NR-412).';

/* Nulo = a loja nao existe. */
CREATE FUNCTION platform_company_usage_measured(p_requested_by uuid, p_company_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT platform_admin_is(p_requested_by) THEN
    RAISE EXCEPTION 'Somente Super Admin ve a medicao de uso de uma loja.';
  END IF;

  RETURN (SELECT COALESCE(o.is_measured, true)
            FROM companies c
            LEFT JOIN platform_usage_opt_outs o ON o.target_company_id = c.id
           WHERE c.id = p_company_id);
END;
$$;

/* Repetir o mesmo pedido nao grava nada, nem na trilha. */
CREATE FUNCTION platform_company_set_usage_measured(
  p_requested_by uuid,
  p_company_id   uuid,
  p_is_measured  boolean
)
  RETURNS text
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  v_was_measured boolean;
BEGIN
  IF NOT platform_admin_is(p_requested_by) THEN
    RAISE EXCEPTION 'Somente Super Admin muda a medicao de uso de uma loja.';
  END IF;

  /* Trava a loja: dois cliques juntos gravariam a mesma mudanca duas vezes. */
  PERFORM 1 FROM companies WHERE id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  v_was_measured := platform_company_usage_measured(p_requested_by, p_company_id);
  IF v_was_measured = p_is_measured THEN
    RETURN 'unchanged';
  END IF;

  INSERT INTO platform_usage_opt_outs (target_company_id, is_measured, changed_by)
  VALUES (p_company_id, p_is_measured, p_requested_by)
  ON CONFLICT (target_company_id) DO UPDATE
     SET is_measured = excluded.is_measured, changed_by = excluded.changed_by, changed_at = now();

  INSERT INTO audit_logs
    (company_id, entity, entity_id, action, actor_id, channel, occurred_at, before, after)
  VALUES
    (p_company_id, 'Company', p_company_id, 'updated', p_requested_by, 'app', now(),
     jsonb_build_object('isUsageMeasured', v_was_measured),
     jsonb_build_object('isUsageMeasured', p_is_measured));

  RETURN 'changed';
END;
$$;

COMMENT ON FUNCTION platform_company_set_usage_measured(uuid, uuid, boolean) IS
  'Liga ou desliga a medicao de uso da loja, com registro na trilha dela. So Super Admin (NR-412).';

-- Executaveis por todos, como as da 0008: quem decide e a checagem la dentro. A
-- primeira so responde sim ou nao.
GRANT EXECUTE ON FUNCTION company_usage_can_be_measured(uuid, uuid, timestamptz) TO PUBLIC;
GRANT EXECUTE ON FUNCTION platform_company_usage_measured(uuid, uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION platform_company_set_usage_measured(uuid, uuid, boolean) TO PUBLIC;
