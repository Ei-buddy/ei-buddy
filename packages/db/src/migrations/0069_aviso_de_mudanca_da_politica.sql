-- Quem viu o aviso de que a politica vai mudar — NR-415, FR-034.
--
-- A Politica de Privacidade promete avisar dentro do sistema antes de uma mudanca
-- valer. O anuncio mora no codigo, junto da versao vigente (`contracts`). Aqui fica so
-- quem viu e quando.
--
-- ## Nao e o aceite
--
-- `user_consents` (0015) guarda o reaceite, que vem DEPOIS de a versao valer. Ver um
-- aviso nao e concordar com ele, e misturar os dois faria um "entendi" parecer aceite.
--
-- ## Uma linha por pessoa e versao
--
-- Como em `user_consents`: sem `company_id`, porque quem tem duas lojas ve uma vez, e
-- RLS sem politica, com acesso so pelas funcoes abaixo.
--
-- ## Reversao
--
-- Antes, volte o deploy da api: sem as funcoes, a rota do aviso responde erro e ele so
-- deixa de aparecer.
--
--   DROP FUNCTION policy_notice_record_view(uuid, text);
--   DROP FUNCTION policy_notice_was_seen(uuid, text);
--   DROP TABLE policy_notice_views;
--
-- A tabela e a prova de que o aviso foi visto e nao existe em outro lugar: copie-a antes.

CREATE TABLE policy_notice_views (
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  policy_version text NOT NULL CHECK (policy_version ~ '^\d{4}-\d{2}-\d{2}$'),
  seen_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, policy_version)
);
ALTER TABLE policy_notice_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_notice_views FORCE ROW LEVEL SECURITY;

COMMENT ON TABLE policy_notice_views IS
  'Quem viu o aviso de mudanca da politica, por versao, e quando (NR-415). RLS sem politica: acesso so por funcao.';

CREATE FUNCTION policy_notice_was_seen(p_user_id uuid, p_version text)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (SELECT 1 FROM policy_notice_views v
                    WHERE v.user_id = p_user_id AND v.policy_version = p_version)
  $$;

COMMENT ON FUNCTION policy_notice_was_seen(uuid, text) IS
  'Se a pessoa ja viu o aviso desta versao da politica (NR-415).';

/* Repetir mantem a primeira data: e ela que prova que o aviso veio antes. */
CREATE FUNCTION policy_notice_record_view(p_user_id uuid, p_version text)
  RETURNS void
  LANGUAGE sql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    INSERT INTO policy_notice_views (user_id, policy_version)
    VALUES (p_user_id, p_version)
    ON CONFLICT (user_id, policy_version) DO NOTHING
  $$;

COMMENT ON FUNCTION policy_notice_record_view(uuid, text) IS
  'Registra que a pessoa viu o aviso desta versao da politica (NR-415).';

GRANT EXECUTE ON FUNCTION policy_notice_was_seen(uuid, text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION policy_notice_record_view(uuid, text) TO PUBLIC;
