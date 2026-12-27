# QuartinhoAí

Inventário pessoal: equipamento de pesca, despensa e cozinha. Quantas varas, carretilhas e linhas você tem, onde estão, quanto custaram e o que está para vencer. Funciona pelo app e por conversa, com um conector MCP para o Claude e outros clientes.

**App:** https://danielcordeiro.github.io/quartinhoai/

Irmão do [Rachaí](https://github.com/danielcordeiro/rachai) e do [Controlaí](https://github.com/danielcordeiro/controlai): front estático no GitHub Pages, sem build, e o mesmo projeto Supabase.

## Como as coisas são guardadas

```
quartinho (casa)
└── área            Pesca, Despensa, Cozinha…
    └── categoria   Varas, Carretilhas, Linhas…  (sugere detalhes: Libragem, Comprimento…)
        └── item    Vara Intense · Lumis · Parede · mínimo 1
            └── lote   2 un · comprado em 10/03 · validade · R$ 579,80
```

- **Quantidade, data da compra, validade e preço ficam no lote** (cada compra). Dois pacotes de arroz podem vencer em datas diferentes. As três últimas são opcionais.
- **Usar gasta primeiro o que vence antes.** Lote zerado fica guardado como histórico.
- **Estoque:** `acabou` com zero, `baixo` com menos que o mínimo. Mínimo 0 nunca avisa.
- Quilo não soma com unidade: categoria com unidades misturadas mostra o número de itens.

## Conector MCP

Na aba **IA** do app, copie a URL e cole no Claude em *Customize → Connectors → Add custom connector*. No Claude Code:

```sh
claude mcp add --transport http quartinhoai https://<projeto>.supabase.co/functions/v1/quartinho-mcp/qrt_…
```

Para usar **mais de um quartinho** na mesma conexão, marque os outros na aba IA: a URL passa a levar uma chave por quartinho (`…/quartinho-mcp/qrt_casa/qrt_sitio`, até 10). As consultas trazem todos, separados por nome; para gravar, a IA informa o campo `quartinho`. Cada chave só abre o seu, e trocar uma não derruba as outras.

| Ferramenta | Para quê |
|---|---|
| `contexto` | quantos há em cada categoria, locais em uso, avisos |
| `buscar_itens` | procurar por texto, categoria ou área |
| `adicionar_itens` | cadastrar ou registrar compra, até 100 de uma vez, tudo ou nada |
| `usar_item` | dar baixa |
| `contar_item` | corrigir a contagem |
| `editar_item`, `editar_lote`, `apagar_item` | correções |
| `avisos` | vencidos, vencendo e lista de compras |
| `criar_categoria` | categoria nova, e a área se ela não existir |

As ferramentas falam por nome, não por id. Se o nome não existe ou serve para mais de um item, o erro lista as opções e a IA se corrige.

## Segurança

- As tabelas ficam no schema `quartinho`, que a API não expõe, com RLS ligada e nenhuma policy. O acesso é só pelas funções `public.quartinho_*` (`security definer`, `search_path` fixo), que conferem a posse em toda chamada.
- O **link** (`#/q/<uuid>`) e a **chave da IA** (`qrt_…`) são credenciais separadas. Cada uma se troca sem afetar a outra.
- O e-mail só recupera o link: a função lê o endereço do JWT do Supabase Auth, nunca de um campo digitado.
- A chave em `config.js` é a *publishable key*, pública por design.

## Estrutura

```
index.html, styles.css, config.js, privacy.html
js/app.js          telas e rotas
js/inventario.js   contas puras (busca, contagem, avisos, planilha)
js/db.js           RPCs e Auth
js/ui.js           DOM, números, folha, toast
js/xlsx.js         gerador de .xlsx sem dependência
supabase/schema.sql                    tabelas, regras e RPCs do app
supabase/api-ia.sql                    funções da IA e permissões
supabase/functions/quartinho-mcp/      servidor MCP (Edge Function)
supabase/checks.sql, testar.sh         testes do SQL
tests/unit.mjs, tests/mcp.mjs          contas do app e servidor MCP
```

## Testar

```sh
npm test                              # contas do app
PGPASSWORD=… npm run test:sql         # SQL num Postgres local; cria e derruba o banco quartinho_teste
npm run test:mcp                      # MCP publicado (config.js): cria dois quartinhos de teste e apaga no fim
```

Para abrir o app: qualquer servidor estático na raiz (`npx serve`). Ele fala com o Supabase de verdade.

## Publicar

1. **SQL:** `schema.sql` e depois `api-ia.sql`. Os dois são idempotentes.
2. **MCP:** deploy de `supabase/functions/quartinho-mcp` com `verify_jwt` **desligado** (quem autoriza é a chave na URL).
3. **Front:** suba a `VERSAO` em `js/app.js` e faça push na `main`. O GitHub Pages publica.
4. **Recuperação por e-mail:** a URL do app precisa estar em *Supabase → Authentication → URL Configuration → Redirect URLs*.
