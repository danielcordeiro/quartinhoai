-- ============================================================================
-- QuartinhoAí: API para IA (conector MCP). Rode DEPOIS do schema.sql. Idempotente.
--
-- As funções quartinho_api_* recebem o token (qrt_...) e falam por NOME, como a
-- pessoa fala: "guardei 2 linhas na caixa azul". O servidor MCP que expõe isto é
-- supabase/functions/quartinho-mcp/.
-- Regra de negócio nenhuma mora aqui: tudo delega para o schema.sql.
-- ============================================================================

create or replace function quartinho._por_token(p_token text)
returns uuid language plpgsql stable set search_path = quartinho, pg_temp as $$
declare v uuid;
begin
  select id into v from casa where api_token = btrim(p_token);
  if v is null then raise exception 'Token inválido ou trocado. Pegue o atual na aba IA do QuartinhoAí.'; end if;
  return v;
end $$;

-- Categoria pelo nome: "Varas", "vara" ou "Pesca > Varas". Só aceita quando dá UMA;
-- na dúvida erra listando as opções, em vez de guardar no lugar errado.
create or replace function quartinho._categoria_por_nome(p_casa uuid, p_nome text)
returns uuid language plpgsql stable set search_path = quartinho, pg_temp as $$
declare n text := _norm(p_nome); v uuid[]; v_opcoes text;
begin
  if n <> '' then
    select array_agg(c.id) into v from categoria c join categoria a on a.id = c.pai_id
     where c.casa_id = p_casa and n in (_norm(c.nome), _norm(a.nome || '>' || c.nome));
    if v is null then
      select array_agg(c.id) into v from categoria c join categoria a on a.id = c.pai_id
       where c.casa_id = p_casa and strpos(_norm(a.nome || '>' || c.nome), n) > 0 and n <> _norm(a.nome);
    end if;
    if cardinality(v) = 1 then return v[1]; end if;
  end if;
  select string_agg(a.nome || ' › ' || c.nome, ', ' order by a.ordem, c.ordem) into v_opcoes
    from categoria c join categoria a on a.id = c.pai_id where c.casa_id = p_casa;
  raise exception 'Categoria "%" %. Use uma destas: %. Se nenhuma servir, crie com criar_categoria.',
    coalesce(p_nome, ''), case when v is null then 'não existe' else 'serve para mais de uma' end, v_opcoes;
end $$;

-- Toda palavra da busca precisa aparecer no item (nome, marca, categoria, local,
-- detalhes, obs). O "s" final cai: "varas" acha "vara" e o contrário.
create or replace function quartinho._casa_texto(p_texto text, p_busca text)
returns boolean language sql immutable set search_path = quartinho, pg_temp as $$
  select coalesce(bool_and(strpos(p_texto, regexp_replace(w, '(..)s$', '\1')) > 0), true)
    from regexp_split_to_table(_norm(p_busca), '[\s>,]+') w where w <> '';
$$;

-- Item por id ou por nome. Nome com mais de um candidato devolve a lista com ids.
create or replace function quartinho._item_por_ref(p_casa uuid, p_ref text)
returns uuid language plpgsql stable set search_path = quartinho, pg_temp as $$
declare v uuid[]; v_opcoes text;
begin
  if p_ref ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return _item_ok(p_casa, p_ref::uuid); end if;
  if _norm(p_ref) = '' then raise exception 'Diga qual item (nome ou id).'; end if;
  select array_agg(id) into v from item
   where casa_id = p_casa and _norm(p_ref) in (_norm(nome), _norm(nome || ' ' || marca), _norm(marca || ' ' || nome));
  if v is null then
    select array_agg(i.id) into v from _itens(p_casa) i where _casa_texto(i.texto, p_ref);
  end if;
  if v is null then raise exception 'Não achei "%" no quartinho. Procure com buscar_itens.', p_ref; end if;
  if cardinality(v) = 1 then return v[1]; end if;
  select string_agg(format('%s (%s, %s %s, id %s)', concat_ws(' ', i.nome, nullif(i.marca, '')), i.categoria,
                           i.quantidade, i.unidade, i.id), '; ') into v_opcoes
    from _itens(p_casa) i where i.id = any (v[1:10]);
  raise exception '"%" serve para % itens. Pergunte qual e chame de novo com o id: %', p_ref, cardinality(v), v_opcoes;
end $$;

-- O item do jeito que a IA lê: sem campo vazio, para não gastar contexto.
create or replace function quartinho._item_json(p_casa uuid, p_item uuid)
returns jsonb language sql stable set search_path = quartinho, pg_temp as $$
  select jsonb_strip_nulls(_sem_vazios(to_jsonb(i) - array['texto', 'categoria_id']))
    from _itens(p_casa) i where i.id = p_item;
$$;

-- {"un": 7, "kg": 2.5}: quilo não soma com unidade.
create or replace function quartinho._soma_unidades(p_casa uuid, p_itens uuid[])
returns jsonb language sql stable set search_path = quartinho, pg_temp as $$
  select coalesce(jsonb_object_agg(unidade, total), '{}') from (
    select i.unidade, trim_scale(coalesce(sum(l.quantidade), 0)) total
      from item i left join lote l on l.item_id = i.id
     where i.casa_id = p_casa and i.id = any (p_itens) group by i.unidade) t;
$$;

-- ============================================================================
-- Ferramentas
-- ============================================================================

create or replace function public.quartinho_api_contexto(p_token text)
returns jsonb language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v uuid := _por_token(p_token);
begin
  return jsonb_build_object(
    'quartinho', (select nome from casa where id = v),
    'hoje', _hoje(),
    'areas', (select coalesce(jsonb_agg(jsonb_build_object('area', a.nome, 'categorias',
                (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                          'categoria', c.nome,
                          'itens', cardinality(x.ids),
                          'quantidade', _soma_unidades(v, x.ids),
                          'valor_pago', (select sum(l.preco) from lote l where l.item_id = any (x.ids)),
                          'detalhes_sugeridos', case when c.campos <> '{}' then c.campos end)) order by c.ordem, c.nome), '[]')
                   from categoria c
                   cross join lateral (select array(select id from item where categoria_id = c.id) ids) x
                  where c.pai_id = a.id)) order by a.ordem, a.nome), '[]')
                from categoria a where a.casa_id = v and a.pai_id is null),
    'locais', (select coalesce(jsonb_agg(distinct local), '[]') from item where casa_id = v and local <> ''),
    'avisos', (select jsonb_build_object(
                 'vencidos', count(*) filter (where vencimento = 'vencido'),
                 'vencem_em_30_dias', count(*) filter (where vencimento = 'vence_logo'),
                 'para_comprar', count(*) filter (where estoque <> 'ok')) from _itens(v)));
end $$;

create or replace function public.quartinho_api_buscar(
  p_token text, p_texto text default null, p_categoria text default null, p_limite integer default 50)
returns jsonb language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v uuid := _por_token(p_token); v_ids uuid[]; v_cat uuid; v_area uuid;
begin
  if _norm(p_categoria) <> '' then
    -- aqui, diferente do cadastro, a área inteira também vale ("tudo de pesca")
    select id into v_area from categoria where casa_id = v and pai_id is null and _norm(nome) = _norm(p_categoria);
    if v_area is null then v_cat := _categoria_por_nome(v, p_categoria); end if;
  end if;
  select array_agg(i.id order by n) into v_ids
    from _itens(v) with ordinality i(id, categoria_id, categoria, nome, marca, quantidade, unidade, minimo, local,
                                     detalhes, obs, validade, vencimento, estoque, lotes, texto, n)
    join categoria c on c.id = i.categoria_id
   where _casa_texto(i.texto, p_texto)
     and (v_cat is null or c.id = v_cat) and (v_area is null or c.pai_id = v_area);
  v_ids := coalesce(v_ids, '{}');
  return jsonb_build_object(
    'itens_encontrados', cardinality(v_ids),
    'quantidade_total', _soma_unidades(v, v_ids),
    'itens', (select coalesce(jsonb_agg(_item_json(v, x) order by n), '[]')
                from unnest(v_ids[1:least(greatest(coalesce(p_limite, 50), 1), 200)]) with ordinality u(x, n)));
end $$;

-- Lista de itens de uma vez (o inventário inicial cabe numa chamada). Tudo ou
-- nada: se um falha, nenhum entra e o erro diz qual foi. Item que já existe com
-- o mesmo nome, marca e categoria ganha um lote em vez de virar repetido.
create or replace function public.quartinho_api_adicionar(p_token text, p_itens jsonb)
returns jsonb language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare
  v uuid := _por_token(p_token); p jsonb; n integer := 0;
  v_cat uuid; v_id uuid; v_ids uuid[]; v_atual item; v_saida jsonb := '[]'; v_qtd numeric;
begin
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'Mande a lista de itens.';
  end if;
  if jsonb_array_length(p_itens) > 100 then raise exception 'No máximo 100 itens por vez. Divida em partes.'; end if;

  for p in select _sem_vazios(x) from jsonb_array_elements(p_itens) x loop
    n := n + 1;
    begin
      v_cat := _categoria_por_nome(v, p ->> 'categoria');
      v_qtd := coalesce((p ->> 'quantidade')::numeric, 1);
      p := p || jsonb_build_object('categoria_id', v_cat);
      -- sem marca informada, só reaproveita se houver um candidato só
      select array_agg(i.id) into v_ids from item i
       where i.casa_id = v and i.categoria_id = v_cat and _norm(i.nome) = _norm(p ->> 'nome')
         and (p ->> 'marca' is null or _norm(i.marca) = _norm(p ->> 'marca'));
      if cardinality(v_ids) = 1 then
        select * into v_atual from item where id = v_ids[1];
        if p ->> 'unidade' is not null and _norm(p ->> 'unidade') <> _norm(v_atual.unidade) then
          raise exception 'ele já existe medido em "%", não em "%"', v_atual.unidade, p ->> 'unidade';
        end if;
        v_id := _grava_item(v, v_ids[1], jsonb_strip_nulls(p) - array['nome', 'marca', 'unidade']
                  || jsonb_build_object('detalhes', v_atual.detalhes || coalesce(nullif(p -> 'detalhes', 'null'), '{}')));
      else
        v_ids := null;
        v_id := _grava_item(v, null, p);
      end if;
      -- quantidade 0 cadastra sem estoque ("quero comprar")
      if v_qtd <> 0 then perform _grava_lote(v_id, null, p); end if;
    exception when others then
      raise exception 'Nada foi gravado. Item % (%): %', n, coalesce(p ->> 'nome', 'sem nome'), sqlerrm;
    end;
    v_saida := v_saida || jsonb_build_object('novo', v_ids is null, 'item', _item_json(v, v_id));
  end loop;
  return v_saida;
end $$;

create or replace function public.quartinho_api_usar(p_token text, p_item text, p_quantidade numeric default 1)
returns jsonb language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v uuid := _por_token(p_token); v_id uuid; v_tem numeric; v_un text;
begin
  v_id := _item_por_ref(v, p_item);
  perform 1 from item where id = v_id for update;   -- dois "usei 1" juntos descontam 2
  select quantidade, unidade into v_tem, v_un from _itens(v) i where i.id = v_id;
  if p_quantidade is null or p_quantidade <= 0 then raise exception 'A quantidade precisa ser maior que zero.'; end if;
  if p_quantidade > v_tem then raise exception 'Só tem % % desse item.', v_tem, v_un; end if;
  perform _ajustar(v_id, v_tem - p_quantidade);
  return _item_json(v, v_id);
end $$;

create or replace function public.quartinho_api_contar(p_token text, p_item text, p_quantidade numeric)
returns jsonb language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v uuid := _por_token(p_token); v_id uuid := _item_por_ref(v, p_item);
begin
  perform _ajustar(v_id, p_quantidade);
  return _item_json(v, v_id);
end $$;

-- detalhes entram por cima dos que já existem; '' tira um deles.
create or replace function public.quartinho_api_editar(p_token text, p_item text, p_dados jsonb)
returns jsonb language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v uuid := _por_token(p_token); v_id uuid := _item_por_ref(v, p_item); p jsonb := p_dados;
begin
  if p ? 'categoria' then
    p := p || jsonb_build_object('categoria_id', _categoria_por_nome(v, p ->> 'categoria'));
  end if;
  if jsonb_typeof(p -> 'detalhes') = 'object' then
    p := p || jsonb_build_object('detalhes', (select detalhes from item where id = v_id) || (p -> 'detalhes'));
  end if;
  perform _grava_item(v, v_id, p);
  return _item_json(v, v_id);
end $$;

create or replace function public.quartinho_api_editar_lote(p_token text, p_lote uuid, p_dados jsonb)
returns jsonb language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v uuid := _por_token(p_token); v_id uuid;
begin
  select i.id into v_id from lote l join item i on i.id = l.item_id where l.id = p_lote and i.casa_id = v;
  if v_id is null then raise exception 'Lote não encontrado. Pegue o id em buscar_itens, em "lotes".'; end if;
  perform _grava_lote(v_id, p_lote, p_dados);
  return _item_json(v, v_id);
end $$;

create or replace function public.quartinho_api_apagar(p_token text, p_item text)
returns jsonb language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v uuid := _por_token(p_token); v_id uuid := _item_por_ref(v, p_item); v_item jsonb := _item_json(v, v_id);
begin
  delete from item where id = v_id;
  return jsonb_build_object('apagado', v_item);
end $$;

create or replace function public.quartinho_api_avisos(p_token text, p_dias integer default 30)
returns jsonb language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v uuid := _por_token(p_token);
begin
  return (
    with i as (select * from _itens(v, least(greatest(coalesce(p_dias, 30), 0), 3650))),
         -- vence o lote, não o item: só o que está para vencer entra na conta
         lo as (select i.id, i.nome, i.marca, i.categoria, i.unidade, i.local,
                       (l ->> 'quantidade')::numeric qtd, (l ->> 'validade')::date val
                  from i cross join lateral jsonb_array_elements(i.lotes) l
                 where (l ->> 'quantidade')::numeric > 0
                   and (l ->> 'validade')::date <= _hoje() + least(greatest(coalesce(p_dias, 30), 0), 3650)),
         lj as (select val, jsonb_strip_nulls(_sem_vazios(jsonb_build_object('id', id, 'nome', nome, 'marca', marca,
                         'categoria', categoria, 'quantidade', qtd, 'unidade', unidade, 'local', local,
                         'validade', val, 'dias', val - _hoje()))) j from lo)
    select jsonb_build_object(
      'hoje', _hoje(),
      'vencidos', coalesce((select jsonb_agg(j order by val) from lj where val < _hoje()), '[]'),
      'vencendo', coalesce((select jsonb_agg(j order by val) from lj where val >= _hoje()), '[]'),
      'para_comprar', coalesce((select jsonb_agg(jsonb_strip_nulls(_sem_vazios(jsonb_build_object('id', id, 'nome', nome,
                         'marca', marca, 'categoria', categoria, 'tem', quantidade, 'minimo', minimo,
                         'unidade', unidade)))) from i where estoque <> 'ok'), '[]')));
end $$;

create or replace function public.quartinho_api_criar_categoria(
  p_token text, p_nome text, p_area text, p_detalhes text[] default '{}', p_icone text default null)
returns jsonb language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v uuid := _por_token(p_token); v_area uuid;
begin
  if _norm(p_area) = '' then raise exception 'Diga em que área: Pesca, Despensa, Cozinha ou uma nova.'; end if;
  select id into v_area from categoria where casa_id = v and pai_id is null and _norm(nome) = _norm(p_area);
  if v_area is null then v_area := _grava_categoria(v, null, jsonb_build_object('nome', p_area)); end if;
  perform _grava_categoria(v, null, jsonb_build_object('nome', p_nome, 'pai_id', v_area,
                             'campos', to_jsonb(coalesce(p_detalhes, '{}')), 'icone', p_icone));
  return jsonb_build_object('criada', (select nome from categoria where id = v_area) || ' › ' || btrim(p_nome));
end $$;

-- ============================================================================
-- Permissões (dos dois arquivos). No Postgres a função nasce com EXECUTE para
-- PUBLIC: o gateway é só public.quartinho_*; o schema quartinho fica fechado.
-- ============================================================================
revoke all on schema quartinho from public, anon, authenticated;
revoke all on all tables    in schema quartinho from public, anon, authenticated;
revoke all on all functions in schema quartinho from public, anon, authenticated;

do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname like 'quartinho\_%' loop
    execute format('revoke execute on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;
