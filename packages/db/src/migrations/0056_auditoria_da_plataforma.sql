-- Auditoria da plataforma — NR-251, DEC-033.
--
-- A trilha de auditoria era so da LOJA (US-061): o Super Admin a lia depois de
-- entrar numa loja, com justificativa registrada (ADR-0007). A decisao de
-- 01/12 (DEC-033) da a ele tambem a visao de TODAS as lojas, numa tela da
-- Plataforma: quem agiu, em que loja, o que fez e quando.
--
-- Mesmo molde da fila de chamados (0048): funcoes SECURITY DEFINER que
-- atravessam empresas e conferem `platform_admin_is` LA DENTRO. A api tambem
-- confere, para responder 403 claro; aqui e para que nenhum caminho novo leia a
-- trilha de outra loja sem a checagem. Quem nao e Super Admin recebe erro, e
-- nao lista vazia: lista vazia pareceria "nada aconteceu".
--
-- A tabela `audit_logs` continua como estava: somente-insercao, com RLS por
-- loja. Nenhuma politica nova — o atalho entre lojas e so por estas funcoes.

-- Quem agiu na plataforma inteira, do mais recente para o mais antigo. Mesma
-- pergunta da loja (`/auditoria/pessoas`), com uma coluna a mais: em quantas
-- lojas a pessoa agiu. O nome vem de `users` aqui dentro, pelo mesmo motivo de
-- `audit_actor_names` (0016): a politica de `users` esconderia quem saiu da
-- loja e o proprio Super Admin.
CREATE OR REPLACE FUNCTION platform_audit_actors(p_requested_by uuid)
  RETURNS TABLE (
    actor_id uuid,
    actor_name text,
    entries bigint,
    companies bigint,
    last_action_at timestamptz
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT platform_admin_is(p_requested_by) THEN
      RAISE EXCEPTION 'Somente Super Admin ve a auditoria da plataforma.';
    END IF;

    RETURN QUERY
    SELECT a.actor_id,
           u.name,
           count(*),
           count(DISTINCT a.company_id),
           max(a.occurred_at)
      FROM audit_logs a
      LEFT JOIN users u ON u.id = a.actor_id
     GROUP BY a.actor_id, u.name
     ORDER BY max(a.occurred_at) DESC, a.actor_id;
  END;
  $$;

-- A trilha de todas as lojas, com os mesmos filtros da tela da loja. Cada
-- linha traz a loja onde aconteceu: sem ela, a mesma pessoa agindo em duas
-- lojas viraria uma trilha so, sem dizer onde. `total_geral` e o total do
-- filtro, para a paginacao (como em `platform_support_list`).
CREATE OR REPLACE FUNCTION platform_audit_list(
  p_requested_by uuid,
  p_actor_id uuid,
  p_entity text,
  p_action text,
  p_from timestamptz,
  p_to timestamptz,
  p_limit integer,
  p_offset integer
)
  RETURNS TABLE (
    id uuid,
    company_id uuid,
    company_name text,
    entity text,
    entity_id uuid,
    action text,
    actor_id uuid,
    actor_name text,
    channel text,
    occurred_at timestamptz,
    before jsonb,
    after jsonb,
    total_geral bigint
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT platform_admin_is(p_requested_by) THEN
      RAISE EXCEPTION 'Somente Super Admin ve a auditoria da plataforma.';
    END IF;

    RETURN QUERY
    SELECT a.id,
           a.company_id,
           COALESCE(c.trade_name, c.legal_name),
           a.entity,
           a.entity_id,
           a.action,
           a.actor_id,
           u.name,
           a.channel,
           a.occurred_at,
           a.before,
           a.after,
           count(*) OVER ()
      FROM audit_logs a
      -- LEFT: a trilha nao tem chave estrangeira para a empresa (0007), e o
      -- registro continua valendo mesmo sem ela.
      LEFT JOIN companies c ON c.id = a.company_id
      LEFT JOIN users u ON u.id = a.actor_id
     WHERE (p_actor_id IS NULL OR a.actor_id = p_actor_id)
       AND (p_entity IS NULL OR a.entity = p_entity)
       AND (p_action IS NULL OR a.action = p_action)
       AND (p_from IS NULL OR a.occurred_at >= p_from)
       AND (p_to IS NULL OR a.occurred_at <= p_to)
     ORDER BY a.occurred_at DESC, a.id DESC
     LIMIT p_limit OFFSET p_offset;
  END;
  $$;

-- Executaveis por todos, como as da 0008 e da 0048: quem decide e a checagem
-- la dentro.
GRANT EXECUTE ON FUNCTION platform_audit_actors(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION platform_audit_list(uuid, uuid, text, text, timestamptz, timestamptz, integer, integer) TO PUBLIC;

COMMENT ON FUNCTION platform_audit_actors(uuid) IS
  'Quem agiu em todas as lojas, com contagem de acoes e de lojas, para o Super Admin (NR-251, DEC-033).';
COMMENT ON FUNCTION platform_audit_list(uuid, uuid, text, text, timestamptz, timestamptz, integer, integer) IS
  'Trilha de auditoria de todas as lojas, com a loja de cada registro, para o Super Admin (NR-251, DEC-033).';

-- Sem indice novo, de proposito. Os da 0007 comecam por `company_id` (a regra
-- de `schema.test.ts`), e "tudo o que esta pessoa fez em todas as lojas" nao
-- os usa: hoje a trilha e pequena e a varredura basta. Quando pesar, o indice
-- e `audit_logs (actor_id, occurred_at DESC)`, e entra como excecao consciente
-- naquela lista, pelo mesmo motivo do protocolo do chamado: consulta sem loja
-- no contexto.
