-- ============================================================================
-- QuartinhoAí: asserts para um Postgres DESCARTÁVEL (nunca o Supabase).
-- Como rodar: npm run test:sql  (cria e derruba o banco quartinho_teste local).
-- ============================================================================
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on
begin;

create function pg_temp.ok(p boolean, m text) returns void language plpgsql as $$
begin
  if p is not true then raise exception 'FALHOU: %', m; end if;
  perform set_config('t.n', (coalesce(nullif(current_setting('t.n', true), ''), '0')::int + 1)::text, true);
end $$;
create function pg_temp.falha(p_sql text, p_trecho text) returns void language plpgsql as $$
declare m text;
begin
  begin execute p_sql; exception when others then m := sqlerrm; end;
  perform pg_temp.ok(m like '%' || p_trecho || '%', format('esperava "%s" em %s (veio: %s)', p_trecho, p_sql, coalesce(m, 'nenhum erro')));
end $$;

do $$
declare
  c uuid := (public.quartinho_criar('Teste', ' Teste@Exemplo.com ') ->> 'id')::uuid;
  c2 uuid := (public.quartinho_criar('Outro', 'outro@exemplo.com') ->> 'id')::uuid;
  t text; t2 text; r jsonb; s jsonb; i uuid; l uuid; k uuid; h date := quartinho._hoje(); n int;
begin
  select api_token into t from quartinho.casa where id = c;
  select api_token into t2 from quartinho.casa where id = c2;

  -- 1. criação
  s := public.quartinho_abrir(c)::jsonb;
  perform pg_temp.ok(s #>> '{casa,email}' = 'teste@exemplo.com', 'e-mail normalizado');
  perform pg_temp.ok(jsonb_array_length(s -> 'categorias') = 26, 'semeia 3 áreas e 23 categorias');
  perform pg_temp.falha('select public.quartinho_criar(''x'', ''sem-arroba'')', 'e-mail válido');
  perform pg_temp.falha(format('select public.quartinho_abrir(%L)', gen_random_uuid()), 'não encontrado');

  -- 2. "quantas varas eu tenho?"
  r := public.quartinho_api_adicionar(t, '[
    {"nome":"Vara Lumis Intense","categoria":"varas","marca":"Lumis","comprado_em":"2026-03-10","preco":289.9,
     "local":"Suporte da parede","detalhes":{"Libragem":"10-20 lb","Comprimento":"1,83 m"}},
    {"nome":"Vara telescópica","categoria":"Pesca > Varas","quantidade":2},
    {"nome":"Carretilha Titan","categoria":"carretilha","marca":"Marine Sports"},
    {"nome":"Multifilamento 30 lb","categoria":"Linhas","quantidade":3,"unidade":"carretel"}]');
  perform pg_temp.ok(jsonb_array_length(r) = 4 and (r -> 0 ->> 'novo')::boolean, 'adiciona em lote');
  r := public.quartinho_api_buscar(t, null, 'Varas');
  perform pg_temp.ok(r -> 'quantidade_total' = '{"un":3}' and r ->> 'itens_encontrados' = '2', 'três varas em dois itens');
  perform pg_temp.ok(public.quartinho_api_buscar(t, null, 'pesca') ->> 'itens_encontrados' = '4', 'filtra pela área inteira');
  perform pg_temp.ok(public.quartinho_api_buscar(t, 'varas') ->> 'itens_encontrados' = '2', 'plural acha');
  perform pg_temp.ok(public.quartinho_api_buscar(t, 'VARA telescopica') ->> 'itens_encontrados' = '1', 'sem acento nem caixa');
  perform pg_temp.ok(public.quartinho_api_buscar(t, '20 lb parede') ->> 'itens_encontrados' = '1', 'acha por detalhe e local');
  perform pg_temp.ok(public.quartinho_api_buscar(t, '100%') ->> 'itens_encontrados' = '0', '% não é curinga');
  r := public.quartinho_api_contexto(t);
  perform pg_temp.ok(r #>> '{areas,0,categorias,0,categoria}' = 'Varas' and r #> '{areas,0,categorias,0,quantidade}' = '{"un":3}'
                     and r #>> '{areas,0,categorias,0,valor_pago}' = '289.90', 'contexto conta por categoria');
  perform pg_temp.ok(r -> 'locais' = '["Suporte da parede"]', 'locais em uso');

  -- 3. comprar de novo não duplica: vira outro lote e preserva o que já se sabia
  r := public.quartinho_api_adicionar(t, '[{"nome":"vara lumis intense","categoria":"Varas","detalhes":{"Ação":"Rápida"}}]');
  perform pg_temp.ok(not (r -> 0 ->> 'novo')::boolean and r #>> '{0,item,quantidade}' = '2', 'soma no item existente');
  perform pg_temp.ok(r #> '{0,item,detalhes}' = '{"Libragem":"10-20 lb","Comprimento":"1,83 m","Ação":"Rápida"}'
                     and r #>> '{0,item,local}' = 'Suporte da parede' and r #>> '{0,item,nome}' = 'Vara Lumis Intense', 'mescla sem apagar');
  r := public.quartinho_api_adicionar(t, '[{"nome":"Vara Lumis Intense","categoria":"Varas","marca":"Outra"}]');
  perform pg_temp.ok((r -> 0 ->> 'novo')::boolean, 'marca diferente é outro item');
  perform pg_temp.falha(format('select public.quartinho_api_adicionar(%L, %L)', t,
    '[{"nome":"Multifilamento 30 lb","categoria":"Linhas","unidade":"m","quantidade":300}]'), 'medido em "carretel"');

  -- 4. tudo ou nada, com erro que ensina
  select count(*) into n from quartinho.item;
  perform pg_temp.falha(format('select public.quartinho_api_adicionar(%L, %L)', t,
    '[{"nome":"Boia","categoria":"Varas"},{"nome":"Remo","categoria":"Barcos"}]'), 'Item 2 (Remo): Categoria "Barcos" não existe. Use uma destas: Pesca › Varas');
  perform pg_temp.ok((select count(*) from quartinho.item) = n, 'nada gravado quando um falha');
  perform pg_temp.falha(format('select public.quartinho_api_adicionar(%L, %L)', t,
    '[{"nome":"X","categoria":"Pesca"}]'), 'Categoria "Pesca" não existe');
  perform pg_temp.falha(format('select public.quartinho_api_adicionar(%L, %L)', t,
    '[{"nome":"X","categoria":"e"}]'), 'mais de uma');
  perform pg_temp.falha(format('select public.quartinho_api_adicionar(%L, %L)', t,
    '[{"nome":"X","categoria":"Varas","validade":"10/01/2027"}]'), 'Use AAAA-MM-DD');
  perform pg_temp.falha(format('select public.quartinho_api_adicionar(%L, %L)', t,
    format('[{"nome":"X","categoria":"Varas","comprado_em":"%s"}]', h + 5)), 'no futuro');
  perform pg_temp.falha(format('select public.quartinho_api_adicionar(%L, %L)', t,
    '[{"nome":"X","categoria":"Varas","comprado_em":"2026-05-01","validade":"2025-05-01"}]'), 'anterior à compra');
  perform pg_temp.falha(format('select public.quartinho_api_adicionar(%L, %L)', t,
    '[{"nome":"X","categoria":"Varas","quantidade":-1}]'), 'maior que zero');

  -- 5. despensa: validade por lote e gasta primeiro o que vence antes
  perform public.quartinho_api_adicionar(t, format('[
    {"nome":"Leite","categoria":"leite","quantidade":2,"validade":"%s","minimo":3},
    {"nome":"Leite","categoria":"leite","quantidade":6,"validade":"%s"},
    {"nome":"Arroz","categoria":"Grãos e massas","quantidade":1.5,"unidade":"kg"}]', h + 60, h + 5)::jsonb);
  select id into i from quartinho.item where casa_id = c and nome = 'Leite';
  r := public.quartinho_api_usar(t, 'leites', 5);
  perform pg_temp.ok(r ->> 'quantidade' = '3' and r #>> '{lotes,0,quantidade}' = '1'
                     and r #>> '{lotes,0,validade}' = (h + 5)::text, 'gasta o que vence antes');
  perform pg_temp.ok(r ->> 'vencimento' = 'vence_logo' and r ->> 'estoque' = 'ok', 'vence logo, estoque no mínimo é ok');
  r := public.quartinho_api_usar(t, 'Leite', 2);
  perform pg_temp.ok(r ->> 'quantidade' = '1' and r ->> 'validade' = (h + 60)::text and r ->> 'estoque' = 'baixo'
                     and not r ? 'vencimento', 'atravessa lotes; lote zerado não conta validade');
  perform pg_temp.falha(format('select public.quartinho_api_usar(%L, ''Leite'', 2)', t), 'Só tem 1 un');
  perform pg_temp.falha(format('select public.quartinho_api_usar(%L, ''Leite'', 0)', t), 'maior que zero');
  r := public.quartinho_api_usar(t, 'arroz', 0.25);
  perform pg_temp.ok(r ->> 'quantidade' = '1.25', 'quantidade fracionada');
  perform pg_temp.falha(format('select public.quartinho_api_usar(%L, ''vara'')', t), 'Pergunte qual');
  perform pg_temp.falha(format('select public.quartinho_api_usar(%L, ''foguete'')', t), 'Não achei');

  -- 6. contagem para baixo, para cima e a partir do zero
  perform pg_temp.ok(public.quartinho_api_contar(t, 'Leite', 0) ->> 'estoque' = 'acabou', 'zerou');
  r := public.quartinho_api_contar(t, 'Leite', 4);
  perform pg_temp.ok(r ->> 'quantidade' = '4' and r ->> 'validade' = (h + 60)::text, 'depois de zerar, volta para o último lote gasto');
  perform public.quartinho_ajustar(c, i, 3);
  perform public.quartinho_ajustar(c, i, 4);
  perform pg_temp.ok((select sum(quantidade) = 4 from quartinho.lote where item_id = i), 'menos um e mais um volta ao mesmo');
  perform pg_temp.falha(format('select public.quartinho_ajustar(%L, %L, -1)', c, i), 'negativa');
  r := public.quartinho_api_adicionar(t, '[{"nome":"Azeite","categoria":"Temperos","quantidade":0}]');
  perform pg_temp.ok(r #>> '{0,item,estoque}' = 'acabou', 'quantidade 0 cadastra sem estoque');
  perform pg_temp.ok(public.quartinho_api_editar(t, 'Azeite', '{"minimo":0}') ->> 'estoque' = 'ok', 'mínimo 0 cala o aviso');
  perform pg_temp.ok(not public.quartinho_api_editar(t, 'Azeite', '{"minimo":""}') ? 'minimo', 'texto vazio limpa');

  -- 7. avisos
  r := public.quartinho_api_adicionar(t, format('[{"nome":"Iogurte","categoria":"Geladeira","validade":"%s"}]', h - 1)::jsonb);
  l := (r #>> '{0,item,lotes,0,id}')::uuid;
  r := public.quartinho_api_avisos(t, 10);
  perform pg_temp.ok(r #>> '{vencidos,0,nome}' = 'Iogurte' and r #>> '{vencidos,0,dias}' = '-1', 'vencido ontem');
  perform pg_temp.ok(jsonb_array_length(r -> 'vencendo') = 0 and jsonb_array_length(r -> 'para_comprar') = 1, 'janela de 10 dias');
  r := public.quartinho_api_editar_lote(t, l, format('{"validade":"%s"}', h)::jsonb);
  perform pg_temp.ok(r ->> 'vencimento' = 'vence_logo' and r ->> 'quantidade' = '1', 'vence hoje ainda não venceu; o resto do lote fica');

  -- 8. edição
  r := public.quartinho_api_editar(t, 'Carretilha Titan', '{"local":"Caixa azul","detalhes":{"Mão":"Esquerda"}}');
  perform pg_temp.ok(r ->> 'marca' = 'Marine Sports' and r ->> 'local' = 'Caixa azul', 'editar mantém o que não veio');
  r := public.quartinho_api_editar(t, 'Carretilha Titan', '{"detalhes":{"Mão":"","Rolamentos":"7"}}');
  perform pg_temp.ok(r -> 'detalhes' = '{"Rolamentos":"7"}', 'detalhe vazio sai');
  r := public.quartinho_api_criar_categoria(t, 'Barracas', 'camping', '{Lugares}', '⛺');
  perform pg_temp.ok(r ->> 'criada' = 'camping › Barracas', 'cria área nova junto');
  perform pg_temp.falha(format('select public.quartinho_api_criar_categoria(%L, ''varas'', ''Pesca'')', t), 'Já existe');

  -- 9. app: item com a primeira compra, categoria e troca de link
  select id into k from quartinho.categoria where casa_id = c and nome = 'Anzóis';
  i := public.quartinho_salvar_item(c, null, jsonb_build_object('nome', 'Maruseigo 14', 'categoria_id', k), '{"quantidade":50,"preco":12.5}');
  perform pg_temp.falha(format('select public.quartinho_apagar_categoria(%L, %L)', c, k), 'Ainda tem item');
  perform pg_temp.falha(format('select public.quartinho_apagar_categoria(%L, (select pai_id from quartinho.categoria where id = %L))', c, k), 'Ainda tem item');
  perform pg_temp.falha(format('select public.quartinho_salvar_categoria(%L, %L, ''{"pai_id":""}'')', c, k), 'não vira categoria');
  perform pg_temp.falha(format('select public.quartinho_salvar_item(%L, null, ''{"nome":"x"}'')', c), 'Escolha uma categoria');

  -- 10. um quartinho não mexe no outro
  perform pg_temp.falha(format('select public.quartinho_apagar_item(%L, %L)', c2, i), 'não é deste quartinho');
  perform pg_temp.falha(format('select public.quartinho_ajustar(%L, %L, 0)', c2, i), 'não é deste quartinho');
  perform pg_temp.falha(format('select public.quartinho_salvar_lote(%L, %L, null, ''{}'')', c2, i), 'não é deste quartinho');
  perform pg_temp.falha(format('select public.quartinho_salvar_item(%L, null, %L)', c2, jsonb_build_object('nome', 'x', 'categoria_id', k)), 'categoria deste quartinho');
  perform pg_temp.falha(format('select public.quartinho_salvar_item(%L, %L, %L)', c, i, jsonb_build_object('casa_id', c2, 'nome', '')), 'Dê um nome');
  perform public.quartinho_salvar_item(c, i, jsonb_build_object('casa_id', c2, 'id', gen_random_uuid(), 'obs', 'ok'));
  perform pg_temp.ok((select casa_id = c and obs = 'ok' from quartinho.item where id = i), 'casa_id e id do JSON são ignorados');
  perform pg_temp.falha(format('select public.quartinho_salvar_categoria(%L, %L, ''{"nome":"x"}'')', c2, k), 'não é deste quartinho');
  perform pg_temp.falha(format('select public.quartinho_api_apagar(%L, %L)', t2, i), 'não é deste quartinho');
  perform pg_temp.falha(format('select public.quartinho_api_editar_lote(%L, %L, ''{}'')', t2, l), 'Lote não encontrado');
  perform pg_temp.ok(public.quartinho_api_buscar(t2) ->> 'itens_encontrados' = '0', 'o outro continua vazio');
  perform pg_temp.falha('select public.quartinho_api_contexto(''qrt_errado'')', 'Token inválido');
  perform pg_temp.falha('select public.quartinho_api_contexto(null)', 'Token inválido');
  perform pg_temp.falha('select public.quartinho_meus()', 'Confirme o e-mail');

  -- 11. trocar chaves e apagar
  select count(*) into n from quartinho.item where casa_id = c;
  k := public.quartinho_trocar_link(c);
  perform pg_temp.falha(format('select public.quartinho_abrir(%L)', c), 'não encontrado');
  perform pg_temp.ok((select count(*) from quartinho.item where casa_id = k) = n and public.quartinho_api_buscar(t) is not null,
                     'link novo leva tudo e não derruba a IA');
  perform public.quartinho_trocar_token(k);
  perform pg_temp.falha(format('select public.quartinho_api_buscar(%L)', t), 'Token inválido');
  perform public.quartinho_apagar(k);
  perform pg_temp.ok(not exists (select 1 from quartinho.item where casa_id = k)
                     and not exists (select 1 from quartinho.categoria where casa_id = k)
                     and not exists (select 1 from quartinho.lote), 'apagar leva categorias, itens e lotes');
  perform pg_temp.ok(exists (select 1 from quartinho.casa where id = c2), 'e deixa o outro');
end $$;

-- 12. portas fechadas: anon só enxerga o gateway
do $$
begin
  perform pg_temp.ok(not has_schema_privilege('anon', 'quartinho', 'usage'), 'anon sem acesso ao schema');
  perform pg_temp.ok(not exists (select 1 from pg_proc where pronamespace = 'quartinho'::regnamespace
                                  and has_function_privilege('anon', oid, 'execute')), 'internas fechadas');
  perform pg_temp.ok(not exists (select 1 from pg_class where relnamespace = 'quartinho'::regnamespace and relkind = 'r'
                                  and (not relrowsecurity or has_table_privilege('anon', oid, 'select'))), 'tabelas com RLS e sem grant');
  perform pg_temp.ok((select bool_and(prosecdef and proconfig is not null and has_function_privilege('anon', oid, 'execute'))
                        from pg_proc where pronamespace = 'public'::regnamespace and proname like 'quartinho\_%'), 'gateway aberto, com search_path fixo');
end $$;
set local role anon;
do $$ begin perform public.quartinho_criar('anon', 'anon@exemplo.com'); end $$;
reset role;

select 'checks ok: ' || current_setting('t.n');
rollback;
