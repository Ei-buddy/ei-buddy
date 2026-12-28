-- Apagar do PostHog os eventos da loja que encerrou a conta — NR-416, FR-037.
--
-- O evento nao fica no nosso banco (spec 014). Aqui mora so o pedido: em que pe
-- esta, quem fez e quando. Cada passo entra tambem na trilha da loja, que e
-- somente-insercao: a tabela guarda o ultimo pedido, e a trilha, todos.
--
-- ## So loja com `deleted_at`
--
-- Loja desativada (`is_active = false`) pode voltar, e apagar la nao tem volta. O
-- `deleted_at` tambem e a hora a partir da qual nenhum evento novo sai (0067).
--
-- ## Reversao
--
-- Antes, volte o deploy da api.
--
--   DROP FUNCTION platform_usage_event_deletion_finish(uuid, uuid, text, text, uuid);
--   DROP FUNCTION platform_usage_event_deletion_start(uuid, uuid);
--   DROP FUNCTION platform_closed_accounts(uuid, uuid);
--   DROP TABLE platform_usage_event_deletions;
--
-- Perde em que pe esta cada pedido. Quem pediu e quando continua em `audit_logs`.

/* `target_company_id` e tabela propria pelos motivos de `platform_test_companies`
   (0066): a loja nao alcanca. */
CREATE TABLE platform_usage_event_deletions (
  target_company_id uuid PRIMARY KEY REFERENCES companies (id) ON DELETE CASCADE,
  status            text NOT NULL
                      CHECK (status IN ('requested', 'failed', 'queued', 'completed', 'nothing_found')),
  failure           text,
  /* O perfil la. Depois de apagado, so por ele se pergunta se terminou. */
  stored_profile_id uuid,
  requested_by      uuid NOT NULL REFERENCES users (id),
  requested_at      timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz,
  CONSTRAINT platform_usage_event_deletions_falha_com_motivo
    CHECK ((status = 'failed') = (failure IS NOT NULL)),
  CONSTRAINT platform_usage_event_deletions_fim_com_data
    CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);
ALTER TABLE platform_usage_event_deletions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_usage_event_deletions FORCE ROW LEVEL SECURITY;

COMMENT ON TABLE platform_usage_event_deletions IS
  'O ultimo pedido para apagar os eventos de uso de cada loja encerrada (NR-416). RLS sem politica: acesso so por funcao.';

/* `p_company_id` nulo = toda loja encerrada. Com ele, a loja pedida mesmo que
   aberta: quem chama precisa distinguir "nao existe" de "ainda nao encerrou". */
CREATE FUNCTION platform_closed_accounts(p_requested_by uuid, p_company_id uuid)
  RETURNS TABLE (
    company_id        uuid,
    company_name      text,
    closed_at         timestamptz,
    status            text,
    failure           text,
    stored_profile_id uuid,
    requested_by_name text,
    requested_at      timestamptz,
    completed_at      timestamptz
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NOT platform_admin_is(p_requested_by) THEN
    RAISE EXCEPTION 'Somente Super Admin ve as contas encerradas.';
  END IF;

  RETURN QUERY
  SELECT c.id, COALESCE(c.trade_name, c.legal_name), c.deleted_at,
         d.status, d.failure, d.stored_profile_id, u.name, d.requested_at, d.completed_at
    FROM companies c
    LEFT JOIN platform_usage_event_deletions d ON d.target_company_id = c.id
    LEFT JOIN users u ON u.id = d.requested_by
   WHERE (p_company_id IS NULL AND c.deleted_at IS NOT NULL) OR c.id = p_company_id
   ORDER BY c.deleted_at DESC, c.id;
END;
$$;

COMMENT ON FUNCTION platform_closed_accounts(uuid, uuid) IS
  'Lojas encerradas e em que pe esta a exclusao dos eventos de uso (NR-416). So Super Admin.';

/* Antes de falar com o PostHog: se a api cair no meio, o pedido ja tem rastro. */
CREATE FUNCTION platform_usage_event_deletion_start(p_requested_by uuid, p_company_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  v_previous text;
BEGIN
  IF NOT platform_admin_is(p_requested_by) THEN
    RAISE EXCEPTION 'Somente Super Admin apaga os eventos de uso de uma loja.';
  END IF;

  /* Trava a loja: dois pedidos juntos gravam um depois do outro. */
  PERFORM 1 FROM companies WHERE id = p_company_id AND deleted_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'So se apagam os eventos de uso de loja encerrada.';
  END IF;

  SELECT d.status INTO v_previous
    FROM platform_usage_event_deletions d WHERE d.target_company_id = p_company_id;

  INSERT INTO platform_usage_event_deletions (target_company_id, status, requested_by)
  VALUES (p_company_id, 'requested', p_requested_by)
  ON CONFLICT (target_company_id) DO UPDATE
     SET status = 'requested', failure = NULL, completed_at = NULL,
         requested_by = excluded.requested_by, requested_at = now();

  INSERT INTO audit_logs
    (company_id, entity, entity_id, action, actor_id, channel, occurred_at, before, after)
  VALUES
    (p_company_id, 'Company', p_company_id, 'updated', p_requested_by, 'app', now(),
     jsonb_build_object('usageEventDeletion', v_previous),
     jsonb_build_object('usageEventDeletion', 'requested'));
END;
$$;

COMMENT ON FUNCTION platform_usage_event_deletion_start(uuid, uuid) IS
  'Registra o pedido para apagar os eventos de uso, na tabela e na trilha da loja (NR-416). So Super Admin.';

/* O perfil ja conhecido nao se perde quando a tentativa nova nao o acha. */
CREATE FUNCTION platform_usage_event_deletion_finish(
  p_requested_by      uuid,
  p_company_id        uuid,
  p_status            text,
  p_failure           text,
  p_stored_profile_id uuid
)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
DECLARE
  v_previous text;
BEGIN
  IF NOT platform_admin_is(p_requested_by) THEN
    RAISE EXCEPTION 'Somente Super Admin apaga os eventos de uso de uma loja.';
  END IF;

  SELECT d.status INTO v_previous
    FROM platform_usage_event_deletions d WHERE d.target_company_id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ninguem pediu para apagar os eventos de uso desta loja.';
  END IF;

  UPDATE platform_usage_event_deletions d
     SET status = p_status,
         failure = p_failure,
         stored_profile_id = COALESCE(p_stored_profile_id, d.stored_profile_id),
         completed_at = CASE WHEN p_status = 'completed' THEN now() END
   WHERE d.target_company_id = p_company_id;

  INSERT INTO audit_logs
    (company_id, entity, entity_id, action, actor_id, channel, occurred_at, before, after)
  VALUES
    (p_company_id, 'Company', p_company_id, 'updated', p_requested_by, 'app', now(),
     jsonb_build_object('usageEventDeletion', v_previous),
     jsonb_strip_nulls(jsonb_build_object('usageEventDeletion', p_status, 'failure', p_failure)));
END;
$$;

COMMENT ON FUNCTION platform_usage_event_deletion_finish(uuid, uuid, text, text, uuid) IS
  'Grava como terminou o pedido, na tabela e na trilha da loja, inclusive quando falhou (NR-416). So Super Admin.';

-- Executaveis por todos, como as da 0008: quem decide e a checagem la dentro.
GRANT EXECUTE ON FUNCTION platform_closed_accounts(uuid, uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION platform_usage_event_deletion_start(uuid, uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION platform_usage_event_deletion_finish(uuid, uuid, text, text, uuid) TO PUBLIC;
