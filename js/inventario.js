// Contas do inventário feitas no aparelho. Puro: os testes importam direto.
// O que define estoque e vencimento do ITEM vem pronto do banco (_itens).
import { fmtNumero, fmtData } from "./ui.js";

/** Igual ao _norm do banco: sem acento, caixa nem espaço extra. */
export const norm = (s) =>
  String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Toda palavra da busca tem que aparecer; o "s" final cai ("varas" acha "vara"). */
export function filtrar(itens, busca) {
  const palavras = norm(busca).split(" ").filter(Boolean).map((p) => p.replace(/(..)s$/, "$1"));
  return itens.filter((i) => {
    const t = norm([i.nome, i.marca, i.categoria, i.local, i.obs, ...Object.entries(i.detalhes).flat()].join(" "));
    return palavras.every((p) => t.includes(p));
  });
}

/** O número da etiqueta. Quilo não soma com unidade: misturou, conta os itens. */
export function contagem(itens) {
  const unidades = new Set(itens.map((i) => i.unidade.toLowerCase()));
  if (unidades.size !== 1) return { numero: fmtNumero(itens.length), rotulo: itens.length === 1 ? "item" : "itens" };
  const total = itens.reduce((s, i) => s + Number(i.quantidade), 0);
  const [un] = unidades;
  return { numero: fmtNumero(Math.round(total * 1000) / 1000), rotulo: un === "un" ? "" : itens[0].unidade };
}

/** Total pago, em centavos na soma para não acumular erro de ponto flutuante. */
export const valorPago = (itens) =>
  itens.flatMap((i) => i.lotes).reduce((s, l) => s + Math.round(Number(l.preco ?? 0) * 100), 0) / 100;

const dias = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000;

export function prazo(validade, hoje) {
  const d = dias(validade) - dias(hoje);
  if (d === 0) return "vence hoje";
  if (d === 1) return "vence amanhã";
  if (d === -1) return "venceu ontem";
  if (d < 0) return `venceu há ${-d} dias`;
  return d <= 60 ? `vence em ${d} dias` : `vence em ${fmtData(validade)}`;
}

/** Avisos por LOTE: só o pacote que vence aparece, não a prateleira inteira. */
export function avisos(itens, hoje, janela = 30) {
  const lotes = itens
    .flatMap((item) => item.lotes.map((lote) => ({ item, lote })))
    .filter(({ lote }) => lote.quantidade > 0 && lote.validade && dias(lote.validade) - dias(hoje) <= janela)
    .sort((a, b) => a.lote.validade.localeCompare(b.lote.validade));
  return {
    vencidos: lotes.filter(({ lote }) => lote.validade < hoje),
    vencendo: lotes.filter(({ lote }) => lote.validade >= hoje),
    comprar: itens.filter((i) => i.estoque !== "ok"),
  };
}

export const nomeCompleto = (i) => [i.nome, i.marca].filter(Boolean).join(" · ");

/** Texto para colar no WhatsApp. Com mínimo definido, já diz quanto falta. */
export function listaDeCompras(itens) {
  return itens.map((i) => {
    const falta = Math.max(0, Number(i.minimo ?? 0) - Number(i.quantidade));
    return `- ${[i.nome, i.marca].filter(Boolean).join(" ")}${falta ? ` (${fmtNumero(falta)} ${i.unidade})` : ""}`;
  }).join("\n");
}

/** Uma linha por compra; item sem compra registrada também sai. */
export function planilha(itens) {
  const t = (v) => ({ v, t: "texto" });
  return {
    nomeAba: "Itens",
    cabecalho: ["Área", "Categoria", "Item", "Marca", "Quantidade", "Unidade", "Onde fica", "Comprado em", "Validade", "Preço", "Detalhes", "Notas"],
    larguras: [12, 22, 32, 18, 11, 10, 20, 13, 12, 12, 40, 30],
    linhas: itens.flatMap((i) => {
      const [area, categoria] = i.categoria.split(" › ");
      const detalhes = Object.entries(i.detalhes).map(([k, v]) => `${k}: ${v}`).join("; ");
      return (i.lotes.length ? i.lotes : [{ quantidade: 0 }]).map((l) => [
        t(area), t(categoria), t(i.nome), t(i.marca), { v: l.quantidade, t: "numero" }, t(i.unidade), t(i.local),
        { v: l.comprado_em, t: "data" }, { v: l.validade, t: "data" }, { v: l.preco, t: "moeda" }, t(detalhes), t(i.obs),
      ]);
    }),
  };
}
