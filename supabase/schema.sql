-- ============================================================================
-- QuartinhoAí: schema do Supabase (rode este, depois api-ia.sql). Idempotente.
--
-- Mesmo projeto Supabase do Rachaí e do Controlaí, mesmo modelo de segurança:
--   1. As TABELAS vivem no schema "quartinho", que o PostgREST não expõe.
--   2. RLS ligada em todas, sem nenhuma policy.
--   3. Todo acesso passa por public.quartinho_* (SECURITY DEFINER), que confere
--      a posse: o uuid do quartinho é a chave, o de um item solto não abre nada.
-- Nada do Rachaí nem do Controlaí é lido ou alterado aqui.
-- ============================================================================

create schema if not exists quartinho;

-- ----------------------------------------------------------------------------
-- Tabelas
-- ----------------------------------------------------------------------------

-- A unidade de acesso: quem tem o link (id) entra. O e-mail só recupera o id.
-- O api_token é a chave da IA, separada do link: trocar um não derruba o outro.
create table if not exists quartinho.casa (
  id        uuid primary key default gen_random_uuid(),
  nome      text not null,
  email     text not null,
  api_token text not null unique default 'qrt_' || replace(gen_random_uuid()::text, '-', ''),
  criado_em timestamptz not null default now()
);
create index if not exists casa_email_idx on quartinho.casa (email);

-- Dois níveis: área (Pesca, Despensa) > categoria (Varas, Linhas). O item mora
-- sempre na categoria. "campos" são os detalhes que ela sugere no cadastro
-- (vara tem Libragem, linha tem Metragem) e ficam em item.detalhes.
create table if not exists quartinho.categoria (
  id        uuid primary key default gen_random_uuid(),
  casa_id   uuid not null references quartinho.casa(id) on update cascade on delete cascade,
  pai_id    uuid references quartinho.categoria(id) on delete cascade,   -- null = área
  nome      text not null,
  icone     text not null default '📦',
  campos    text[] not null default '{}',
  ordem     integer not null default 500,
  criado_em timestamptz not null default now()
);
create index if not exists categoria_pai_idx on quartinho.categoria (pai_id);
create unique index if not exists categoria_nome_unq on quartinho.categoria
  (casa_id, coalesce(pai_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(nome));

-- O que a coisa é. Quanto tem, quando comprou e quando vence ficam no lote.
create table if not exists quartinho.item (
  id           uuid primary key default gen_random_uuid(),
  casa_id      uuid not null references quartinho.casa(id) on update cascade on delete cascade,
  -- sem "on delete restrict": ele é conferido na hora e travaria a exclusão em
  -- cascata do quartinho, que apaga categorias e itens no mesmo comando
  categoria_id uuid not null references quartinho.categoria(id),
  nome         text not null,
  marca        text not null default '',
  unidade      text not null default 'un',
  minimo       numeric(12,3) check (minimo >= 0),   -- avisa abaixo disto; 0 = nunca avisa
  local        text not null default '',
  detalhes     jsonb not null default '{}',
  obs          text not null default '',
  criado_em    timestamptz not null default now(),
  alterado_em  timestamptz not null default now()
);
create index if not exists item_casa_idx      on quartinho.item (casa_id);
create index if not exists item_categoria_idx on quartinho.item (categoria_id);

-- Cada compra é um lote: dois pacotes de arroz podem vencer em datas diferentes.
-- Lote zerado fica no banco: é o histórico de quando e por quanto comprou.
create table if not exists quartinho.lote (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid not null references quartinho.item(id) on delete cascade,
  quantidade numeric(12,3) not null check (quantidade >= 0),   -- o que resta
  comprado_em date,
  validade    date,
  preco       numeric(12,2) check (preco >= 0),                -- total pago no lote
  criado_em   timestamptz not null default clock_timestamp()
);
create index if not exists lote_item_idx on quartinho.lote (item_id);

alter table quartinho.casa      enable row level security;
alter table quartinho.categoria enable row level security;
alter table quartinho.item      enable row level security;
alter table quartinho.lote      enable row level security;

-- ============================================================================
-- Funções internas (schema quartinho, fechadas para a API)
-- ============================================================================

-- O fuso é constante de negócio e mora só aqui: o app recebe "hoje" pronto.
create or replace function quartinho._hoje()
returns date language sql stable set search_path = pg_temp as $$
  select (now() at time zone 'America/Sao_Paulo')::date;
$$;

-- Texto para COMPARAR (nunca para mostrar): sem acento, caixa nem espaço extra,
-- e com "Pesca > Varas", "Pesca/Varas" e "Pesca › Varas" iguais.
create or replace function quartinho._norm(p text)
returns text language sql immutable set search_path = pg_temp as $$
  select regexp_replace(regexp_replace(btrim(lower(translate(coalesce(p, ''),
    'áàãâäéèêëíìîïóòõôöúùûüçÁÀÃÂÄÉÈÊËÍÌÎÏÓÒÕÔÖÚÙÛÜÇ',
    'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC'))),
    '\s+', ' ', 'g'), '\s*[›>/]\s*', '>', 'g');
$$;

create or replace function quartinho._email_ok(p text)
returns text language plpgsql immutable set search_path = pg_temp as $$
declare v text := lower(btrim(coalesce(p, '')));
begin
  if v !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Informe um e-mail válido.';
  end if;
  return left(v, 200);
end $$;

create or replace function quartinho._casa_ok(p_casa uuid)
returns uuid language plpgsql stable set search_path = quartinho, pg_temp as $$
begin
  if not exists (select 1 from casa where id = p_casa) then
    raise exception 'Quartinho não encontrado. Confira o link ou recupere pelo e-mail.';
  end if;
  return p_casa;
end $$;

create or replace function quartinho._item_ok(p_casa uuid, p_item uuid)
returns uuid language plpgsql stable set search_path = quartinho, pg_temp as $$
begin
  if not exists (select 1 from item where id = p_item and casa_id = p_casa) then
    raise exception 'Este item não é deste quartinho.';
  end if;
  return p_item;
end $$;

-- Os itens com tudo o que é CALCULADO: quanto tem, a validade mais próxima e os
-- avisos. É a única definição, lida pelo app e pela IA.
--   vencimento: 'vencido' | 'vence_logo' (até p_dias) | null
--   estoque:    'acabou' | 'baixo' (menos que o mínimo) | 'ok'
create or replace function quartinho._itens(p_casa uuid, p_dias integer default 30)
returns table (
  id uuid, categoria_id uuid, categoria text, nome text, marca text, quantidade numeric,
  unidade text, minimo numeric, local text, detalhes jsonb, obs text, validade date,
  vencimento text, estoque text, lotes jsonb, texto text)
language sql stable set search_path = quartinho, pg_temp as $$
  select i.id, i.categoria_id, a.nome || ' › ' || c.nome, i.nome, i.marca, l.total,
         i.unidade, trim_scale(i.minimo), i.local, i.detalhes, i.obs, l.validade,
         case when l.validade < _hoje() then 'vencido'
              when l.validade <= _hoje() + p_dias then 'vence_logo' end,
         case when l.total = 0 and i.minimo is distinct from 0 then 'acabou'
              when l.total < i.minimo then 'baixo' else 'ok' end,
         l.lotes,
         _norm(concat_ws(' ', i.nome, i.marca, a.nome, c.nome, i.local, i.obs,
                         (select string_agg(d.key || ' ' || d.value, ' ') from jsonb_each_text(i.detalhes) d)))
    from item i
    join categoria c on c.id = i.categoria_id
    join categoria a on a.id = c.pai_id
    cross join lateral (
      select trim_scale(coalesce(sum(o.quantidade), 0)) as total,
             min(o.validade) filter (where o.quantidade > 0) as validade,
             coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'quantidade', trim_scale(o.quantidade),
                        'comprado_em', o.comprado_em, 'validade', o.validade, 'preco', o.preco)
                      order by o.quantidade = 0, o.validade nulls last, o.comprado_em nulls last, o.criado_em),
                      '[]') as lotes
        from lote o where o.item_id = i.id) l
   where i.casa_id = p_casa
   order by a.ordem, a.nome, c.ordem, c.nome, lower(i.nome), i.criado_em;
$$;

-- '' e null querem dizer a mesma coisa: limpar o campo.
create or replace function quartinho._sem_vazios(p jsonb)
returns jsonb language sql immutable set search_path = pg_temp as $$
  select coalesce(jsonb_object_agg(key, case when value = '""' then 'null' else value end), '{}')
    from jsonb_each(case when jsonb_typeof(p) = 'object' then p else '{}' end);
$$;

-- Cria (p_item nulo) ou altera um item. Chave ausente em p mantém o que estava.
create or replace function quartinho._grava_item(p_casa uuid, p_item uuid, p jsonb)
returns uuid language plpgsql set search_path = quartinho, pg_temp as $$
declare v item;
begin
  if p_item is not null then
    select * into v from item where id = _item_ok(p_casa, p_item) for update;
  end if;
  v := jsonb_populate_record(v, _sem_vazios(p) - array['id', 'casa_id', 'criado_em', 'alterado_em']);

  v.nome    := left(btrim(coalesce(v.nome, '')), 120);
  v.marca   := left(btrim(coalesce(v.marca, '')), 60);
  v.unidade := left(btrim(coalesce(v.unidade, 'un')), 12);
  v.local   := left(btrim(coalesce(v.local, '')), 80);
  v.obs     := left(btrim(coalesce(v.obs, '')), 1000);
  v.detalhes := coalesce(v.detalhes, '{}');
  if v.nome = '' then raise exception 'Dê um nome para o item.'; end if;
  if v.minimo < 0 then raise exception 'O mínimo não pode ser negativo.'; end if;
  if jsonb_typeof(v.detalhes) <> 'object' then
    raise exception 'Os detalhes precisam ser pares de nome e valor.';
  end if;
  v.detalhes := jsonb_strip_nulls(_sem_vazios(v.detalhes));
  if length(v.detalhes::text) > 4000 then raise exception 'Detalhes grandes demais.'; end if;
  if not exists (select 1 from categoria c
                  where c.id = v.categoria_id and c.casa_id = p_casa and c.pai_id is not null) then
    raise exception 'Escolha uma categoria deste quartinho.';
  end if;

  if p_item is null then
    insert into item (casa_id, categoria_id, nome, marca, unidade, minimo, local, detalhes, obs)
    values (p_casa, v.categoria_id, v.nome, v.marca, v.unidade, v.minimo, v.local, v.detalhes, v.obs)
    returning id into v.id;
  else
    update item set categoria_id = v.categoria_id, nome = v.nome, marca = v.marca, unidade = v.unidade,
                    minimo = v.minimo, local = v.local, detalhes = v.detalhes, obs = v.obs, alterado_em = now()
     where id = p_item;
  end if;
  return v.id;
end $$;

-- Cria (p_lote nulo) ou altera um lote do item. Chave ausente mantém.
create or replace function quartinho._grava_lote(p_item uuid, p_lote uuid, p jsonb)
returns uuid language plpgsql set search_path = quartinho, pg_temp as $$
declare v lote; v_p jsonb := _sem_vazios(p); k text;
begin
  -- '10/01/2027' viraria 1º de outubro calado (o Postgres lê mês/dia)
  foreach k in array array['comprado_em', 'validade'] loop
    if v_p ->> k !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'Data inválida em %: "%". Use AAAA-MM-DD.', k, v_p ->> k;
    end if;
  end loop;
  if p_lote is not null then
    select * into v from lote where id = p_lote and item_id = p_item for update;
    if not found then raise exception 'Este lote não é deste item.'; end if;
  end if;
  v := jsonb_populate_record(v, v_p - array['id', 'item_id', 'criado_em']);
  v.quantidade := coalesce(v.quantidade, 1);
  if v.quantidade < 0 or (p_lote is null and v.quantidade = 0) then
    raise exception 'A quantidade precisa ser maior que zero.';
  end if;
  if v.preco < 0 then raise exception 'O valor pago não pode ser negativo.'; end if;
  if v.comprado_em > _hoje() + 1 then raise exception 'A data da compra não pode ser no futuro.'; end if;
  if v.validade < v.comprado_em then
    raise exception 'A validade é anterior à compra. Confira as datas.';
  end if;

  if p_lote is null then
    insert into lote (item_id, quantidade, comprado_em, validade, preco)
    values (p_item, v.quantidade, v.comprado_em, v.validade, v.preco) returning id into v.id;
  else
    update lote set quantidade = v.quantidade, comprado_em = v.comprado_em, validade = v.validade, preco = v.preco
     where id = p_lote;
  end if;
  return v.id;
end $$;

-- Leva o total do item para p_total. Para baixo, gasta primeiro o que vence
-- antes. Para cima, soma no próximo lote a ser usado (desfaz um "usei" errado);
-- compra nova é outro lote, com data e validade próprias (_grava_lote).
create or replace function quartinho._ajustar(p_item uuid, p_total numeric)
returns void language plpgsql set search_path = quartinho, pg_temp as $$
declare v_dif numeric; v_lote uuid; o record; v_tira numeric;
begin
  if p_total is null or p_total < 0 then raise exception 'A quantidade não pode ser negativa.'; end if;
  perform 1 from item where id = p_item for update;   -- dois toques ao mesmo tempo entram em fila
  select round(p_total, 3) - coalesce(sum(quantidade), 0) into v_dif from lote where item_id = p_item;

  if v_dif > 0 then
    select id into v_lote from lote where item_id = p_item
     order by quantidade = 0, case when quantidade > 0 then validade end nulls last,
              case when quantidade > 0 then comprado_em end nulls last,
              -- tudo zerado: o último a ser gasto, que é o contrário da ordem de uso
              validade desc nulls first, comprado_em desc nulls first, criado_em desc limit 1;
    if v_lote is null then insert into lote (item_id, quantidade) values (p_item, v_dif);
    else update lote set quantidade = quantidade + v_dif where id = v_lote; end if;
  end if;

  for o in select id, quantidade from lote where item_id = p_item and quantidade > 0 and v_dif < 0
            order by validade nulls last, comprado_em nulls last, criado_em loop
    exit when v_dif >= 0;
    v_tira := least(o.quantidade, -v_dif);
    update lote set quantidade = quantidade - v_tira where id = o.id;
    v_dif := v_dif + v_tira;
  end loop;
end $$;

create or replace function quartinho._grava_categoria(p_casa uuid, p_categoria uuid, p jsonb)
returns uuid language plpgsql set search_path = quartinho, pg_temp as $$
declare v categoria; v_pai uuid;
begin
  if p_categoria is not null then
    select * into v from categoria where id = p_categoria and casa_id = p_casa for update;
    if not found then raise exception 'Esta categoria não é deste quartinho.'; end if;
    v_pai := v.pai_id;
  end if;
  v := jsonb_populate_record(v, _sem_vazios(p) - array['id', 'casa_id', 'criado_em']);
  v.nome   := left(btrim(coalesce(v.nome, '')), 40);
  v.icone  := left(coalesce(v.icone, '📦'), 16);
  v.campos := coalesce((select array_agg(left(btrim(x), 30)) from unnest(v.campos[1:12]) x where btrim(x) <> ''), '{}');
  if v.nome = '' then raise exception 'Dê um nome para a categoria.'; end if;
  -- área não vira categoria nem o contrário: os itens dela ficariam sem lugar
  if p_categoria is not null and (v.pai_id is null) <> (v_pai is null) then
    raise exception 'Uma área não vira categoria, nem o contrário.';
  end if;
  if v.pai_id is not null and not exists (
       select 1 from categoria a where a.id = v.pai_id and a.casa_id = p_casa and a.pai_id is null) then
    raise exception 'Escolha uma área deste quartinho.';
  end if;

  if p_categoria is null then
    insert into categoria (casa_id, pai_id, nome, icone, campos)
    values (p_casa, v.pai_id, v.nome, v.icone, v.campos) returning id into v.id;
  else
    update categoria set pai_id = v.pai_id, nome = v.nome, icone = v.icone, campos = v.campos where id = p_categoria;
  end if;
  return v.id;
exception when unique_violation then
  raise exception 'Já existe "%" aqui.', v.nome;
end $$;

-- ============================================================================
-- RPCs do app (chave: uuid do quartinho)
-- ============================================================================

create or replace function public.quartinho_criar(p_nome text, p_email text)
returns json language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v_casa uuid; v_email text := _email_ok(p_email); v_area uuid; a record;
begin
  -- trava simples de abuso: o banco é compartilhado com o Rachaí e o Controlaí
  if (select count(*) from casa where email = v_email) >= 30 then
    raise exception 'Muitos quartinhos neste e-mail. Recupere um existente em vez de criar outro.';
  end if;
  insert into casa (nome, email)
  values (left(coalesce(nullif(btrim(p_nome), ''), 'Meu quartinho'), 80), v_email) returning id into v_casa;

  for a in select * from (values
    (1, 'Pesca', '🎣', '[
      ["Varas","🎣",["Tipo","Comprimento","Libragem","Ação"]],
      ["Carretilhas","⚙️",["Recolhimento","Rolamentos","Mão"]],
      ["Molinetes","🌀",["Tamanho","Recolhimento","Rolamentos"]],
      ["Linhas","🧵",["Tipo","Libragem","Diâmetro","Metragem"]],
      ["Iscas artificiais","🐟",["Tipo","Tamanho","Peso","Cor"]],
      ["Anzóis","🪝",["Modelo","Numeração"]],
      ["Chumbadas e jigs","⚓",["Peso"]],
      ["Snaps, giradores e líderes","🔗",["Tamanho","Libragem"]],
      ["Alicates e ferramentas","🔧",[]],
      ["Caixas e bolsas","🧰",[]],
      ["Roupas e acessórios","🧢",["Tamanho"]]]'::jsonb),
    (2, 'Despensa', '🥫', '[
      ["Grãos e massas","🍚",[]],
      ["Enlatados e conservas","🥫",[]],
      ["Temperos e molhos","🧂",[]],
      ["Café, leite e matinais","☕",[]],
      ["Doces e petiscos","🍪",[]],
      ["Bebidas","🥤",[]],
      ["Limpeza e higiene","🧼",[]]]'::jsonb),
    (3, 'Cozinha', '🍳', '[
      ["Geladeira","🧀",[]],
      ["Congelador","🧊",[]],
      ["Panelas e formas","🍲",["Tamanho"]],
      ["Utensílios","🍴",[]],
      ["Eletros","🔌",["Modelo","Voltagem"]]]'::jsonb)) t(ordem, nome, icone, cats)
  loop
    insert into categoria (casa_id, nome, icone, ordem) values (v_casa, a.nome, a.icone, a.ordem) returning id into v_area;
    insert into categoria (casa_id, pai_id, nome, icone, campos, ordem)
    select v_casa, v_area, c ->> 0, c ->> 1, array(select jsonb_array_elements_text(c -> 2)), n
      from jsonb_array_elements(a.cats) with ordinality x(c, n);
  end loop;

  return json_build_object('id', v_casa, 'nome', (select nome from casa where id = v_casa));
end $$;

-- Uma chamada entrega tudo: inventário pessoal são centenas de linhas.
create or replace function public.quartinho_abrir(p_casa uuid)
returns json language plpgsql security definer set search_path = quartinho, pg_temp as $$
begin
  perform _casa_ok(p_casa);
  return json_build_object(
    'casa', (select json_build_object('id', id, 'nome', nome, 'email', email, 'api_token', api_token)
               from casa where id = p_casa),
    'hoje', _hoje(),
    'categorias', coalesce((select json_agg(json_build_object('id', id, 'pai_id', pai_id, 'nome', nome,
                              'icone', icone, 'campos', campos) order by ordem, nome)
                              from categoria where casa_id = p_casa), '[]'),
    'itens', coalesce((select json_agg(to_jsonb(i) - 'texto') from _itens(p_casa) i), '[]'));
end $$;

-- Grava o item e, se vier p_lote, a primeira compra dele no mesmo passo.
create or replace function public.quartinho_salvar_item(
  p_casa uuid, p_item uuid, p_dados jsonb, p_lote jsonb default null)
returns uuid language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v_id uuid;
begin
  v_id := _grava_item(_casa_ok(p_casa), p_item, p_dados);
  if p_lote is not null then perform _grava_lote(v_id, null, p_lote); end if;
  return v_id;
end $$;

create or replace function public.quartinho_apagar_item(p_casa uuid, p_item uuid)
returns void language plpgsql security definer set search_path = quartinho, pg_temp as $$
begin
  delete from item where id = _item_ok(_casa_ok(p_casa), p_item);
end $$;

create or replace function public.quartinho_ajustar(p_casa uuid, p_item uuid, p_total numeric)
returns void language plpgsql security definer set search_path = quartinho, pg_temp as $$
begin
  perform _ajustar(_item_ok(_casa_ok(p_casa), p_item), p_total);
end $$;

create or replace function public.quartinho_salvar_lote(p_casa uuid, p_item uuid, p_lote uuid, p_dados jsonb)
returns uuid language plpgsql security definer set search_path = quartinho, pg_temp as $$
begin
  return _grava_lote(_item_ok(_casa_ok(p_casa), p_item), p_lote, p_dados);
end $$;

create or replace function public.quartinho_apagar_lote(p_casa uuid, p_item uuid, p_lote uuid)
returns void language plpgsql security definer set search_path = quartinho, pg_temp as $$
begin
  delete from lote where id = p_lote and item_id = _item_ok(_casa_ok(p_casa), p_item);
end $$;

create or replace function public.quartinho_salvar_categoria(p_casa uuid, p_categoria uuid, p_dados jsonb)
returns uuid language plpgsql security definer set search_path = quartinho, pg_temp as $$
begin
  return _grava_categoria(_casa_ok(p_casa), p_categoria, p_dados);
end $$;

create or replace function public.quartinho_apagar_categoria(p_casa uuid, p_categoria uuid)
returns void language plpgsql security definer set search_path = quartinho, pg_temp as $$
begin
  perform _casa_ok(p_casa);
  if exists (select 1 from item i join categoria c on c.id = i.categoria_id
              where c.casa_id = p_casa and p_categoria in (c.id, c.pai_id)) then
    raise exception 'Ainda tem item aqui. Mude os itens de categoria antes de apagar.';
  end if;
  delete from categoria where id = p_categoria and casa_id = p_casa;
end $$;

create or replace function public.quartinho_ajustes(p_casa uuid, p_nome text, p_email text)
returns void language plpgsql security definer set search_path = quartinho, pg_temp as $$
begin
  perform _casa_ok(p_casa);
  update casa set nome = left(coalesce(nullif(btrim(p_nome), ''), nome), 80), email = _email_ok(p_email)
   where id = p_casa;
end $$;

-- Link vazou: um id novo derruba o antigo e leva tudo junto (on update cascade).
create or replace function public.quartinho_trocar_link(p_casa uuid)
returns uuid language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v uuid := gen_random_uuid();
begin
  update casa set id = v where id = _casa_ok(p_casa);
  return v;
end $$;

create or replace function public.quartinho_trocar_token(p_casa uuid)
returns text language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v text := 'qrt_' || replace(gen_random_uuid()::text, '-', '');
begin
  update casa set api_token = v where id = _casa_ok(p_casa);
  return v;
end $$;

create or replace function public.quartinho_apagar(p_casa uuid)
returns void language plpgsql security definer set search_path = quartinho, pg_temp as $$
begin
  delete from casa where id = _casa_ok(p_casa);
end $$;

-- Recuperar pelo e-mail: ele sai do JWT do Supabase Auth (link mágico), nunca
-- de um campo digitado. Digitar o e-mail de outra pessoa não devolve nada.
create or replace function public.quartinho_meus()
returns json language plpgsql security definer set search_path = quartinho, pg_temp as $$
declare v_email text := lower(btrim(coalesce(auth.jwt() ->> 'email', '')));
begin
  if v_email = '' then raise exception 'Confirme o e-mail para recuperar seu quartinho.'; end if;
  return coalesce((select json_agg(json_build_object('id', c.id, 'nome', c.nome,
                     'itens', (select count(*) from item i where i.casa_id = c.id)) order by c.criado_em desc)
                     from casa c where c.email = v_email), '[]');
end $$;
