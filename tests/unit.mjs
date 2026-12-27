// Contas puras do app. Rodar: npm test
import assert from "node:assert/strict";
import { parseNumero, fmtNumero, fmtData } from "../js/ui.js";
import { norm, filtrar, contagem, valorPago, prazo, avisos, listaDeCompras, planilha } from "../js/inventario.js";
import { montaXLSX, serialData } from "../js/xlsx.js";

// número digitado
for (const [texto, esperado] of [
  ["1,5", 1.5], ["2.5", 2.5], ["0.250", 0.25], ["0,250", 0.25], ["1.500", 1500], ["1.234,56", 1234.56],
  ["R$ 289,90", 289.9], ["12", 12], [",5", 0.5], ["0", 0],
  ["", null], ["  ", null], ["abc", null], ["-1", null], ["1,2,3", null], ["1.2.3", null], ["5kg", null],
]) assert.equal(parseNumero(texto), esperado, `parseNumero("${texto}")`);
assert.equal(fmtNumero(1234.5), "1.234,5");
assert.equal(fmtData("2026-09-19"), "19/09/2026");

const item = (x) => ({
  nome: "", marca: "", categoria: "Pesca › Varas", local: "", obs: "", detalhes: {}, unidade: "un",
  quantidade: 1, minimo: null, estoque: "ok", lotes: [], ...x,
});
const vara = item({ nome: "Vara Intense", marca: "Lumis", local: "Parede", detalhes: { Comprimento: "1,83 m" }, quantidade: 2,
  lotes: [{ quantidade: 2, preco: 289.9, comprado_em: "2026-03-10", validade: null }] });
const linha = item({ nome: "Multifilamento", categoria: "Pesca › Linhas", unidade: "carretel", quantidade: 3 });
const leite = item({ nome: "Leite", categoria: "Despensa › Café, leite e matinais", quantidade: 1, minimo: 3, estoque: "baixo", lotes: [
  { quantidade: 0, validade: "2026-01-01", preco: 0.1 }, { quantidade: 1, validade: "2026-12-30", preco: 0.2 }] });
const iogurte = item({ nome: "Iogurte", categoria: "Cozinha › Geladeira", lotes: [{ quantidade: 1, validade: "2026-12-26" }] });
const todos = [vara, linha, leite, iogurte];

// busca
assert.equal(norm("  Anzóis   DE Aço "), "anzois de aco");
assert.deepEqual(filtrar(todos, "varas lumis"), [vara]);
assert.deepEqual(filtrar(todos, "1,83 parede"), [vara]);
assert.deepEqual(filtrar(todos, "vara leite"), []);
assert.equal(filtrar(todos, " ").length, 4);

// contagem: unidades diferentes não se somam
assert.deepEqual(contagem([vara, item({ quantidade: 5 })]), { numero: "7", rotulo: "" });
assert.deepEqual(contagem([linha]), { numero: "3", rotulo: "carretel" });
assert.deepEqual(contagem([vara, linha]), { numero: "2", rotulo: "itens" });
assert.deepEqual(contagem([item({ unidade: "kg", quantidade: 0.1 }), item({ unidade: "kg", quantidade: 0.2 })]), { numero: "0,3", rotulo: "kg" });
assert.deepEqual(contagem([]), { numero: "0", rotulo: "itens" });
assert.equal(valorPago(todos), 290.2);

// prazo e avisos, virando mês e ano
const hoje = "2026-12-27";
for (const [data, texto] of [
  ["2026-12-27", "vence hoje"], ["2026-12-28", "vence amanhã"], ["2026-12-26", "venceu ontem"], ["2026-12-20", "venceu há 7 dias"],
  ["2027-01-01", "vence em 5 dias"], ["2027-06-01", "vence em 01/06/2027"],
]) assert.equal(prazo(data, hoje), texto);
const a = avisos(todos, hoje);
assert.deepEqual(a.vencidos.map((x) => x.item.nome), ["Iogurte"], "lote zerado não conta como vencido");
assert.deepEqual(a.vencendo.map((x) => x.item.nome), ["Leite"]);
assert.deepEqual(a.comprar, [leite]);
assert.equal(avisos(todos, hoje, 2).vencendo.length, 0);
assert.equal(listaDeCompras([leite, item({ nome: "Azeite", marca: "Gallo", quantidade: 0 })]), "- Leite (2 un)\n- Azeite Gallo");

// planilha: uma linha por compra, e o item sem compra também sai
const p = planilha(todos);
assert.equal(p.linhas.length, 5);
assert.ok(p.linhas.every((l) => l.length === p.cabecalho.length && l.length === p.larguras.length));
assert.deepEqual(p.linhas[0].slice(0, 5).map((c) => c.v), ["Pesca", "Varas", "Vara Intense", "Lumis", 2]);
const zip = montaXLSX(p);
assert.deepEqual([...zip.slice(0, 4)], [0x50, 0x4b, 3, 4]);
assert.ok(new TextDecoder().decode(zip).includes("Vara Intense"));
assert.equal(serialData("2026-01-01"), 46023);

console.log("unit ok");
