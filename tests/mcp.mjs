// Exercita o servidor MCP como um cliente faria. Cria dois quartinhos de teste e apaga no fim.
// Rodar: npm run test:mcp [-- <url do supabase> <publishable key>]; sem argumentos usa o config.js.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.window = {};
new Function(readFileSync(new URL("../config.js", import.meta.url), "utf8"))();
const [SUPABASE = window.QUARTINHO_CONFIG.SUPABASE_URL, CHAVE = window.QUARTINHO_CONFIG.SUPABASE_ANON_KEY] = process.argv.slice(2);
const BASE = `${SUPABASE}/functions/v1/quartinho-mcp`;

async function rpc(fn, corpo) {
  const r = await fetch(`${SUPABASE}/rest/v1/rpc/quartinho_${fn}`, {
    method: "POST", headers: { apikey: CHAVE, "content-type": "application/json" }, body: JSON.stringify(corpo),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(t);
  return t ? JSON.parse(t) : null;
}
async function envia(url, corpo) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
  return [r.status, r.status === 202 ? null : await r.json()];
}
const metodo = async (url, method, params) => (await envia(url, { jsonrpc: "2.0", id: 1, method, params }))[1];
const cliente = (url) => async (name, args = {}) => {
  const { result } = await metodo(url, "tools/call", { name, arguments: args });
  return result.isError ? { erro: result.content[0].text } : JSON.parse(result.content[0].text);
};

const criados = [];
async function novo(nome) {
  const { id } = await rpc("criar", { p_nome: nome, p_email: "teste-mcp@example.com" });
  criados.push(id);
  return { id, token: (await rpc("abrir", { p_casa: id })).casa.api_token };
}

try {
  const casa = await novo("Teste Casa"), sitio = await novo("Teste Sítio");

  // ------------------------------------------------------------ um quartinho
  const url = `${BASE}/${casa.token}`;
  const chama = cliente(url);
  assert.equal((await metodo(url, "initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name, "quartinhoai");
  assert.equal((await envia(url, { jsonrpc: "2.0", method: "notifications/initialized" }))[0], 202);
  assert.equal((await fetch(url)).status, 405);
  assert.match((await metodo(BASE, "ping")).error.message, /Token ausente/);
  const { tools } = (await metodo(url, "tools/list")).result;
  assert.equal(tools.length, 10);
  assert.ok(tools.every((t) => !t.inputSchema.properties.quartinho), "com um só, o campo quartinho não aparece");

  assert.equal((await chama("adicionar_itens", { itens: [
    { nome: "Vara Intense", categoria: "varas", marca: "Lumis", quantidade: 2, preco: 580, detalhes: { Libragem: "10-20 lb" } },
    { nome: "SLX 151", categoria: "Carretilhas", marca: "Shimano" },
    { nome: "Leite", categoria: "Café, leite e matinais", quantidade: 6, minimo: 2 },
  ] })).length, 3);
  assert.equal((await chama("contexto")).areas[0].categorias[0].quantidade.un, 2);
  assert.equal((await chama("buscar_itens", { texto: "lumis" })).itens_encontrados, 1);
  assert.equal((await chama("usar_item", { item: "leite", quantidade: 5 })).estoque, "baixo");
  const lote = (await chama("contar_item", { item: "leite", quantidade: 3 })).lotes[0].id;
  assert.equal((await chama("editar_lote", { lote_id: lote, validade: "2020-01-01" })).vencimento, "vencido");
  assert.equal((await chama("avisos")).vencidos[0].nome, "Leite");
  assert.equal((await chama("editar_item", { item: "slx", local: "Caixa azul" })).local, "Caixa azul");
  assert.match((await chama("adicionar_itens", { itens: [{ nome: "Remo", categoria: "Barcos" }] })).erro, /Use uma destas/);
  assert.equal((await chama("criar_categoria", { nome: "Boias", area: "Pesca" })).criada, "Pesca › Boias");
  assert.equal((await chama("apagar_item", { item: "slx" })).apagado.nome, "SLX 151");
  assert.match((await chama("xpto")).erro, /desconhecida/);

  // -------------------------------------------------------- dois na mesma URL
  const urlDois = `${url}/${sitio.token}`;
  const dois = cliente(urlDois);
  const lista = (await metodo(urlDois, "tools/list")).result.tools;
  assert.ok(lista.every((t) => t.inputSchema.properties.quartinho));
  assert.deepEqual(lista.filter((t) => t.inputSchema.required.includes("quartinho")).map((t) => t.name).sort(),
    ["adicionar_itens", "apagar_item", "contar_item", "criar_categoria", "editar_item", "editar_lote", "usar_item"]);
  assert.match((await metodo(urlDois, "initialize", {})).result.instructions, /mais de um quartinho/);
  assert.deepEqual((await dois("contexto")).quartinhos.map((q) => q.quartinho), ["Teste Casa", "Teste Sítio"]);

  // gravar sem dizer onde não grava em lugar nenhum
  const vara = { itens: [{ nome: "Vara do sítio", categoria: "Varas" }] };
  assert.match((await dois("adicionar_itens", vara)).erro, /qual quartinho.*Teste Casa, Teste Sítio/);
  assert.match((await dois("adicionar_itens", { quartinho: "Praia", ...vara })).erro, /não está nesta conexão/);
  assert.equal((await dois("buscar_itens", { texto: "vara do sitio" })).quartinhos.reduce((n, q) => n + q.resultado.itens_encontrados, 0), 0);

  // nome sem acento serve, e a gravação cai só no quartinho dito
  assert.equal((await dois("adicionar_itens", { quartinho: "teste sitio", ...vara })).quartinho, "Teste Sítio");
  assert.deepEqual((await dois("buscar_itens", { categoria: "Varas" })).quartinhos.map((q) => q.resultado.quantidade_total.un), [2, 1]);
  assert.match((await dois("usar_item", { quartinho: "Teste Sítio", item: "Vara Intense" })).erro, /Vara Intense/);

  // categoria que só existe num deles não esconde o outro
  const boias = (await dois("buscar_itens", { categoria: "Boias" })).quartinhos;
  assert.equal(boias[0].resultado.itens_encontrados, 0);
  assert.match(boias[1].erro, /Boias/);

  // nomes iguais ganham número; chave trocada sai de cena sem derrubar a outra
  await rpc("ajustes", { p_casa: sitio.id, p_nome: "Teste Casa", p_email: "teste-mcp@example.com" });
  assert.deepEqual((await dois("contexto")).quartinhos.map((q) => q.quartinho), ["Teste Casa", "Teste Casa (2)"]);
  assert.equal((await dois("contexto", { quartinho: "Teste Casa (2)" })).areas[0].categorias[0].quantidade.un, 1);
  await rpc("trocar_token", { p_casa: sitio.id });
  const resto = await dois("contexto");
  assert.equal(resto.quartinhos.length, 1);
  assert.match(resto.falhas[0], /2ª chave.*inválido/);
  console.log("mcp ok");
} finally {
  for (const id of criados) await rpc("apagar", { p_casa: id });
  console.log(`${criados.length} quartinhos de teste apagados`);
}
