// DOM, números, avisos na tela e a folha (modal). Sem regra de inventário aqui.

/** Cria um elemento. attrs: class, text, dataset, value, on{Evento} e atributos. */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "value") node.value = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on")) node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...[children].flat().filter((c) => c != null && c !== false));
  return node;
}

/**
 * Número digitado do jeito brasileiro: "1,5" = 1.5, "1.234,56" = 1234.56.
 * Só ponto é decimal ("2.5", "0.250"), menos quando parece milhar ("1.500").
 * Vazio, negativo ou texto = null.
 */
export function parseNumero(texto) {
  let s = String(texto ?? "").replace(/R\$|\s/g, "");
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  return /^\d*\.?\d+$/.test(s) ? Number(s) : null;
}

export const fmtNumero = (n) => Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
export const fmtReais = (n) => Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
/** "2026-09-19" -> "19/09/2026" (texto puro: a data nunca anda por causa de fuso). */
export const fmtData = (iso) => String(iso).split("-").reverse().join("/");

/** Mora dentro da folha aberta, se houver: ela cobre e deixa inerte o resto da página. */
export function toast(msg, tipo = "ok") {
  document.querySelector(".toast")?.remove();
  const t = el("div", { class: `toast toast--${tipo}`, role: tipo === "erro" ? "alert" : "status", text: msg });
  (document.querySelector("dialog[open]") || document.body).append(t);
  setTimeout(() => t.remove(), tipo === "erro" ? 5000 : 2600);
}

export async function copiar(texto, aviso = "Copiado.") {
  try {
    await navigator.clipboard.writeText(texto);
    toast(aviso);
  } catch {
    toast("Não consegui copiar. Selecione o texto e copie na mão.", "erro");
  }
}

export function baixar(nome, bytes, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = el("a", { href: url, download: nome });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Botão que trava enquanto a ação roda (clique duplo e Enter repetido) e mostra o erro. */
export function botao(texto, classe, acao, extra = {}) {
  let rodando = false;
  const b = el("button", { type: "button", class: `btn ${classe}`, text: texto, ...extra });
  b.addEventListener("click", async () => {
    if (rodando) return;
    rodando = true;
    b.setAttribute("aria-busy", "true");
    try { await acao(); } catch (e) { toast(e.message, "erro"); }
    rodando = false;
    b.removeAttribute("aria-busy");
  });
  return b;
}

let seq = 0;
/** Campo com rótulo associado (for/id): o leitor de tela anuncia o nome. */
export function campo(rotulo, input, dica) {
  input.id = `c${++seq}`;
  return el("div", { class: "campo" }, [
    el("label", { for: input.id, text: rotulo }),
    input,
    dica && el("p", { class: "dica", text: dica }),
  ]);
}

/**
 * Folha sobre a tela. O <dialog> nativo já dá Esc, foco preso, fundo inerte e a
 * volta do foco para quem abriu. O rodapé fica grudado embaixo, à mão do polegar.
 */
export function folha(titulo, conteudo, rodape) {
  const d = el("dialog", { class: "folha", "aria-label": titulo }, [
    el("header", { class: "folha__topo" }, [
      el("h2", { text: titulo }),
      el("button", { type: "button", class: "icone", "aria-label": "Fechar", text: "✕", onClick: () => d.close() }),
    ]),
    el("div", { class: "folha__corpo" }, conteudo),
    rodape && el("footer", { class: "folha__pe" }, rodape),
  ]);
  // só fecha se o toque COMEÇOU no fundo: arrastar para selecionar texto e soltar fora não conta
  let noFundo = false;
  d.addEventListener("pointerdown", (e) => { noFundo = e.target === d; });
  d.addEventListener("click", (e) => { if (noFundo && e.target === d) d.close(); });
  d.addEventListener("close", () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}
