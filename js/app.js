// QuartinhoAí: app (ES modules, sem build).
// Rotas: #/ · #/recuperar · #/q/<uuid>[/c/<categoria> | /avisos | /ia | /ajustes]
import { db, auth, voltaDoEmail, erroDoEmail } from "./db.js";
import { el, parseNumero, fmtNumero, fmtReais, fmtData, toast, copiar, baixar, botao, campo, folha } from "./ui.js";
import {
  filtrar, contagem, valorPago, prazo, avisos, nomeCompleto, listaDeCompras, planilha,
} from "./inventario.js";
import { montaXLSX } from "./xlsx.js";

// Aparece em Ajustes. Muda a cada publicação, para conferir no aparelho que subiu.
const VERSAO = "1.1.0";
const BASE = `${location.origin}${location.pathname}`;

const estado = { id: null, dados: null, erro: null, busca: "", recemCriado: false, juntos: new Map() };

// ---------------------------------------------------------- quartinhos do aparelho
const CHAVE = "quartinho:casas";
function lembrados() {
  try { return JSON.parse(localStorage.getItem(CHAVE)) || []; } catch { return []; }
}
function lembrar(id, nome) {
  gravar([{ id, nome }, ...lembrados().filter((c) => c.id !== id)].slice(0, 8));
}
const esquecer = (id) => gravar(lembrados().filter((c) => c.id !== id));
function gravar(lista) {
  try { localStorage.setItem(CHAVE, JSON.stringify(lista)); } catch { /* navegação privada: segue sem lembrar */ }
}

// ---------------------------------------------------------------- rotas e carga
function rota() {
  const h = location.hash.slice(1);
  const m = h.match(/^\/q\/([0-9a-f-]{36})(?:\/(c|avisos|ia|ajustes)(?:\/([0-9a-f-]{36}))?)?/i);
  if (m) return { tela: m[2] || "caixa", id: m[1].toLowerCase(), categoria: m[3] };
  return { tela: h.startsWith("/recuperar") ? "recuperar" : "inicio" };
}
const link = (resto = "") => `#/q/${estado.id}${resto}`;

function navegar() {
  document.querySelectorAll("dialog").forEach((d) => d.close());
  const r = rota();
  window.scrollTo(0, 0);
  if (r.id && r.id !== estado.id) {
    Object.assign(estado, { id: r.id, dados: null, erro: null, busca: "", juntos: new Map() });
    recarregar();
  }
  if (!r.id) estado.id = estado.dados = null;
  desenhar();
}

// Duas cargas no ar: só a última pedida desenha. Com ajuste de quantidade na fila,
// a resposta já nasceu velha: descarta, porque o fim da fila recarrega.
let pedido = 0;
async function recarregar() {
  const meu = ++pedido;
  const id = estado.id;
  try {
    const dados = await db.abrir(id);
    if (meu !== pedido || id !== estado.id || fila.size) return;
    Object.assign(estado, { dados, erro: null });
    lembrar(id, dados.casa.nome);
  } catch (e) {
    if (meu !== pedido || id !== estado.id) return;
    if (estado.dados) toast(e.message, "erro");
    else estado.erro = e.message;
  }
  desenhar();
}

// A IA pode ter mexido enquanto o app estava em segundo plano.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && estado.dados && !fila.size && !document.querySelector("dialog")) recarregar();
});

function desenhar() {
  const r = rota();
  // redesenhar troca os botões por outros: devolve o foco para o equivalente
  const foco = document.activeElement?.dataset?.foco;
  let tela;
  if (r.tela === "inicio") tela = telaInicio();
  else if (r.tela === "recuperar") tela = telaRecuperar();
  else if (estado.erro) tela = telaErro();
  else if (!estado.dados) tela = [topo(), el("main", { class: "pagina" }, el("div", { class: "carregando", role: "status", "aria-label": "Carregando" }))];
  else {
    const corpo = { caixa: telaCaixa, c: telaCategoria, avisos: telaAvisos, ia: telaIA, ajustes: telaAjustes }[r.tela](r);
    tela = [topo(estado.dados.casa.nome), el("main", { class: "pagina" }, corpo), abas(r.tela)];
  }
  document.getElementById("app").replaceChildren(...tela);
  if (foco) document.querySelector(`[data-foco="${foco}"]`)?.focus({ preventScroll: true });
  if (estado.recemCriado && estado.dados) { estado.recemCriado = false; folhaBoasVindas(); }
}

function topo(nome) {
  return el("header", { class: "topo" }, [
    el("a", { class: "marca", href: nome ? link() : "#/" }, [
      el("img", { src: "assets/logo.svg", alt: "", width: 34, height: 34 }),
      el("span", { class: "fita", text: "QuartinhoAí" }),
    ]),
    nome && el("a", { class: "topo__nome", href: "#/", "aria-label": `${nome}. Trocar ou criar outro quartinho` }, [
      el("span", { text: nome }), el("span", { "aria-hidden": "true", text: "⇄" }),
    ]),
  ]);
}

function abas(atual) {
  const a = avisos(estado.dados.itens, estado.dados.hoje);
  const n = a.vencidos.length + a.vencendo.length + a.comprar.length;
  const aba = (tela, resto, icone, texto, selo) => el("a", {
    class: "aba", href: link(resto), "aria-current": (atual === "c" ? "caixa" : atual) === tela && "page",
  }, [el("span", { class: "aba__icone", "aria-hidden": "true", text: icone }), texto,
    selo > 0 && el("span", { class: "aba__selo", "aria-label": `${selo} avisos`, text: selo })]);
  return el("nav", { class: "abas", "aria-label": "Seções" }, [
    aba("caixa", "", "🧰", "Itens"),
    aba("avisos", "/avisos", "🔔", "Avisos", n),
    aba("ia", "/ia", "✨", "IA"),
    aba("ajustes", "/ajustes", "⚙️", "Ajustes"),
  ]);
}

// ---------------------------------------------------------------------- início
function telaInicio() {
  const nome = el("input", { placeholder: "Ex.: Quartinho de casa", maxlength: 80 });
  const email = el("input", { type: "email", placeholder: "voce@email.com", autocomplete: "email", required: true });
  const criar = botao("Montar meu quartinho", "btn--cheio", async () => {
    if (!email.reportValidity()) return;
    const casa = await db.criar(nome.value, email.value);
    lembrar(casa.id, casa.nome);
    estado.recemCriado = true;
    location.hash = `#/q/${casa.id}`;
  });
  const enter = (e) => { if (e.key === "Enter") criar.click(); };
  nome.addEventListener("keydown", enter);
  email.addEventListener("keydown", enter);
  const meus = lembrados();

  return [topo(), el("main", { class: "pagina inicio" }, [
    el("section", { class: "chamada" }, [
      el("div", { class: "boia", "aria-hidden": "true" }, el("img", { src: "assets/logo.svg", alt: "" })),
      el("h1", { text: "Quantas varas você tem mesmo?" }),
      el("p", { text: "Varas, carretilhas, linhas, o que tem na despensa e na cozinha. Quantos são, onde estão guardados e o que está para vencer. Pelo app ou conversando com o Claude." }),
    ]),
    meus.length > 0 && el("section", { class: "cartao" }, [
      el("h2", { text: "Neste aparelho" }),
      el("ul", { class: "linhas" }, meus.map((c) => el("li", {}, el("a", { class: "linha", href: `#/q/${c.id}` }, [
        el("b", { text: c.nome }), el("span", { "aria-hidden": "true", text: "›" }),
      ])))),
    ]),
    el("section", { class: "cartao" }, [
      el("h2", { text: meus.length ? "Montar outro" : "Montar o seu" }),
      campo("Nome (opcional)", nome),
      campo("Seu e-mail", email, "Só para recuperar o acesso se você perder o link."),
      criar,
    ]),
    el("p", { class: "rodape" }, [
      el("a", { href: "#/recuperar", text: "Perdi meu link" }), " · ", el("a", { href: "privacy.html", text: "Privacidade" }),
    ]),
  ])];
}

function telaErro() {
  return [topo(), el("main", { class: "pagina" }, el("section", { class: "cartao" }, [
    el("h2", { text: "Não consegui abrir" }),
    el("p", { text: estado.erro }),
    botao("Tentar de novo", "btn--cheio", async () => { estado.erro = null; desenhar(); await recarregar(); }),
    el("a", { class: "btn", href: "#/recuperar", text: "Recuperar pelo e-mail" }),
  ]))];
}

function folhaBoasVindas() {
  const url = BASE + link();
  folha("Guarde este link", [
    el("p", { text: "É ele que abre o seu quartinho, em qualquer aparelho. Quem tiver o link entra: trate como senha." }),
    el("code", { class: "chave", text: url }),
    el("p", { class: "dica", text: "Perdeu? Dá para recuperar pelo e-mail que você cadastrou." }),
  ], [botao("Copiar link", "btn--cheio", () => copiar(url, "Link copiado."))]);
}

// ------------------------------------------------------------------- recuperar
function telaRecuperar() {
  const corpo = el("section", { class: "cartao" }, el("div", { class: "carregando" }));
  auth.sessao().then((s) => (s ? listarMeus(corpo, s.user.email) : pedirEmail(corpo)), () => pedirEmail(corpo));
  return [topo(), el("main", { class: "pagina" }, corpo)];
}

function pedirEmail(corpo) {
  const email = el("input", { type: "email", placeholder: "voce@email.com", autocomplete: "email", required: true });
  const enviar = botao("Enviar link de acesso", "btn--cheio", async () => {
    if (!email.reportValidity()) return;
    const e = email.value.trim().toLowerCase();
    await auth.enviar(e);
    const codigo = el("input", { inputmode: "numeric", autocomplete: "one-time-code", maxlength: 8, placeholder: "000000" });
    corpo.replaceChildren(
      el("h2", { text: "Confira seu e-mail" }),
      el("p", {}, ["Mandamos uma mensagem para ", el("b", { text: e }), ". Abra o link dela ou, se vier um código, digite aqui."]),
      campo("Código", codigo),
      botao("Confirmar código", "btn--cheio", async () => {
        await auth.confirmar(e, codigo.value.trim());
        await listarMeus(corpo, e);
      }),
      botao("Usar outro e-mail", "", () => pedirEmail(corpo)),
    );
  });
  email.addEventListener("keydown", (ev) => { if (ev.key === "Enter") enviar.click(); });
  corpo.replaceChildren(...[
    el("h2", { text: "Recuperar meu quartinho" }),
    erroDoEmail && el("p", { class: "alerta", text: erroDoEmail }),
    el("p", { text: "Enviamos um link para o e-mail do cadastro. Só quem abre essa caixa de entrada vê os quartinhos." }),
    campo("E-mail cadastrado", email), enviar, el("a", { class: "btn", href: "#/", text: "Voltar" }),
  ].filter(Boolean));
}

async function listarMeus(corpo, email) {
  let lista = [], erro = null;
  try { lista = await auth.meus(); } catch (e) { erro = e.message; }
  corpo.replaceChildren(
    el("h2", { text: "Seus quartinhos" }),
    el("p", { class: "dica", text: `E-mail confirmado: ${email}` }),
    erro || !lista.length
      ? el("p", { text: erro || "Nenhum quartinho com este e-mail." })
      : el("ul", { class: "linhas" }, lista.map((c) => el("li", {}, el("a", { class: "linha", href: `#/q/${c.id}` }, [
        el("b", { text: c.nome }), el("span", { text: `${c.itens} ${c.itens === 1 ? "item" : "itens"} ›` }),
      ])))),
    botao("Sair desta confirmação", "", async () => { await auth.sair(); location.hash = "#/"; }),
  );
}

// ----------------------------------------------------------------------- caixa
const areas = () => estado.dados.categorias.filter((c) => !c.pai_id);
const filhas = (area) => estado.dados.categorias.filter((c) => c.pai_id === area.id);
const itensDe = (categoria) => estado.dados.itens.filter((i) => i.categoria_id === categoria.id);

function telaCaixa() {
  const resultado = el("div");
  const mostrar = () => resultado.replaceChildren(...(estado.busca.trim() ? resultadoBusca() : areas().map(caixa)));
  const busca = el("input", {
    type: "search", class: "busca", placeholder: "Procurar: vara 1,83, caixa azul, arroz…",
    "aria-label": "Procurar item", value: estado.busca, dataset: { foco: "busca" },
    onInput: (e) => { estado.busca = e.target.value; mostrar(); },
  });
  mostrar();
  const a = avisos(estado.dados.itens, estado.dados.hoje);
  const resumo = [
    a.vencidos.length && `${a.vencidos.length} ${a.vencidos.length === 1 ? "vencido" : "vencidos"}`,
    a.vencendo.length && `${a.vencendo.length} para vencer`,
    a.comprar.length && `${a.comprar.length} para comprar`,
  ].filter(Boolean).join(" · ");
  return [
    busca,
    resumo && el("a", { class: `faixa ${a.vencidos.length ? "faixa--vencido" : ""}`, href: link("/avisos") }, [
      el("b", { text: resumo }), el("span", { text: "ver ›" }),
    ]),
    resultado,
    el("button", { type: "button", class: "novo", text: "+ Item", dataset: { foco: "novo" }, onClick: () => folhaItem() }),
  ];
}

function resultadoBusca() {
  const achados = filtrar(estado.dados.itens, estado.busca);
  if (!achados.length) return [el("p", { class: "vazio", text: `Nada com “${estado.busca.trim()}”.` })];
  const c = contagem(achados);
  return [
    el("p", { class: "dica", role: "status", text: `${achados.length} ${achados.length === 1 ? "item" : "itens"}${c.rotulo.startsWith("ite") ? "" : `, ${c.numero} ${c.rotulo || "un"} no total`}` }),
    listaItens(achados, true),
  ];
}

/** A área como uma caixa de pesca aberta: um nicho por categoria que tem coisa. */
function caixa(area) {
  const categorias = filhas(area);
  const cheias = categorias.filter((c) => itensDe(c).length);
  const vazias = categorias.filter((c) => !itensDe(c).length);
  const pago = valorPago(cheias.flatMap(itensDe));
  return el("section", { class: "caixa" }, [
    el("header", { class: "caixa__tampa" }, [
      el("h2", { class: "fita", text: area.nome }),
      pago > 0 && el("span", { class: "caixa__pago", text: `${fmtReais(pago)} em compras` }),
    ]),
    cheias.length > 0 && el("div", { class: "nichos" }, cheias.map((c, n) => {
      const { numero, rotulo } = contagem(itensDe(c));
      return el("a", { class: "nicho", href: link(`/c/${c.id}`), style: `--n:${n}`, dataset: { foco: c.id } }, [
        el("span", { class: "nicho__icone", "aria-hidden": "true", text: c.icone }),
        el("span", { class: "nicho__numero" }, [numero, rotulo && el("small", { text: ` ${rotulo}` })]),
        el("span", { class: "nicho__nome", text: c.nome }),
      ]);
    })),
    vazias.length > 0 && el("div", { class: "vagos" }, vazias.map((c) => el("button", {
      type: "button", class: "vago", dataset: { foco: c.id }, "aria-label": `Adicionar em ${c.nome}`,
      onClick: () => folhaItem(null, c.id),
    }, [el("span", { "aria-hidden": "true", text: `${c.icone} ` }), c.nome]))),
  ]);
}

function telaCategoria(r) {
  const c = estado.dados.categorias.find((x) => x.id === r.categoria);
  if (!c) return [el("p", { class: "vazio" }, ["Esta categoria não existe mais. ", el("a", { href: link(), text: "Ver a caixa" })])];
  const area = areas().find((a) => a.id === c.pai_id);
  const itens = itensDe(c);
  const { numero, rotulo } = contagem(itens);
  const pago = valorPago(itens);
  return [
    el("a", { class: "volta", href: link(), text: `‹ ${area.nome}` }),
    el("header", { class: "cabeca" }, [
      el("h1", { class: "fita", text: c.nome }),
      el("p", { class: "cabeca__numero" }, [numero, rotulo && el("small", { text: ` ${rotulo}` })]),
      pago > 0 && el("p", { class: "dica", text: `${fmtReais(pago)} em compras` }),
    ]),
    itens.length ? listaItens(itens) : el("p", { class: "vazio", text: "Nada guardado aqui ainda." }),
    el("button", { type: "button", class: "novo", text: "+ Item", dataset: { foco: "novo" }, onClick: () => folhaItem(null, c.id) }),
  ];
}

// ------------------------------------------------------------------ item na lista
function listaItens(itens, comCategoria) {
  return el("ul", { class: "itens" }, itens.map((i) => {
    const linha2 = [comCategoria && i.categoria.split(" › ")[1], ...Object.values(i.detalhes)].filter(Boolean).join(" · ");
    return el("li", { class: `item item--${i.estoque}` }, [
      el("button", { type: "button", class: "item__abrir", dataset: { foco: `i${i.id}` }, onClick: () => folhaItem(i) }, [
        el("b", { text: i.nome }), i.marca && el("span", { class: "item__marca", text: ` ${i.marca}` }),
        linha2 && el("span", { class: "item__linha", text: linha2 }),
        i.local && el("span", { class: "item__linha", text: `📍 ${i.local}` }),
        i.vencimento && el("span", { class: `selo selo--${i.vencimento}`, text: prazo(i.validade, estado.dados.hoje) }),
        i.estoque !== "ok" && el("span", { class: "selo", text: i.estoque === "acabou" ? "acabou" : `abaixo de ${fmtNumero(i.minimo)}` }),
      ]),
      passo(i),
    ]);
  }));
}

function passo(i) {
  const q = Number(i.quantidade);
  const b = (texto, nome, total) => el("button", {
    type: "button", text: texto, "aria-label": `${nome} ${i.nome}`, disabled: total < 0,
    dataset: { foco: `${texto}${i.id}` }, onClick: () => mudarQuantidade(i, total),
  });
  return el("div", { class: "passo" }, [
    b("−", "Tirar 1 de", q > 0 ? Math.max(0, Math.round((q - 1) * 1000) / 1000) : -1),
    el("button", {
      type: "button", class: "passo__numero", "aria-label": `${fmtNumero(q)} ${i.unidade} de ${i.nome}. Corrigir a contagem`,
      dataset: { foco: `q${i.id}` }, onClick: () => folhaContagem(i),
    }, [fmtNumero(q), i.unidade !== "un" && el("small", { text: i.unidade })]),
    b("+", "Somar 1 em", Math.round((q + 1) * 1000) / 1000),
  ]);
}

// Toque rápido no + várias vezes: a tela muda na hora e o servidor recebe o total,
// um pedido por vez por item. Total, e não diferença: repetir não estraga a conta.
const fila = new Map();
async function mudarQuantidade(item, total) {
  const casa = estado.id;
  item.quantidade = total;
  const rodando = fila.has(item.id);
  fila.set(item.id, total);
  desenhar();
  if (rodando) return;
  try {
    for (let enviado; enviado !== fila.get(item.id);) {
      enviado = fila.get(item.id);
      await db.ajustar(casa, item.id, enviado);
    }
  } catch (e) { toast(e.message, "erro"); }
  fila.delete(item.id);
  if (!fila.size) await recarregar();
}

function folhaContagem(i) {
  const n = el("input", { inputmode: "decimal", value: fmtNumero(i.quantidade).replace(/\./g, "") });
  const salvar = botao("Salvar", "btn--cheio", async () => {
    const total = numero(n, "Quantidade");
    if (total == null) throw new Error("Diga quanto tem.");
    d.close();
    await mudarQuantidade(i, total);
  });
  n.addEventListener("keydown", (e) => { if (e.key === "Enter") salvar.click(); });
  const d = folha(i.nome, [campo(`Quanto tem agora (${i.unidade})`, n, "Comprou mais? Abra o item e use “Registrar compra”, que guarda data e validade.")], [salvar]);
  n.select();
}

/** Lê o campo numérico: vazio = null, inválido = erro com o nome do campo. */
function numero(input, nome) {
  if (!input.value.trim()) return null;
  const v = parseNumero(input.value);
  if (v == null) { input.focus(); throw new Error(`${nome}: número inválido.`); }
  return v;
}

// --------------------------------------------------------------- folha do item
function camposDeCompra(lote = {}, unidade = () => "un") {
  const br = (v) => (v == null ? "" : String(v).replace(".", ","));
  const quantidade = el("input", { inputmode: "decimal", value: br(lote.quantidade ?? 1) });
  const comprado = el("input", { type: "date", max: estado.dados.hoje, value: lote.comprado_em || "" });
  const validade = el("input", { type: "date", value: lote.validade || "" });
  const preco = el("input", { inputmode: "decimal", placeholder: "0,00", value: br(lote.preco) });
  return {
    quantidade: campo("Quantidade", quantidade),
    datas: el("div", { class: "lado" }, [campo("Comprado em", comprado), campo("Validade", validade)]),
    preco: campo("Total pago (R$)", preco),
    ler: () => ({
      quantidade: numero(quantidade, "Quantidade") ?? 0,
      comprado_em: comprado.value, validade: validade.value, preco: numero(preco, "Total pago"),
    }),
  };
}

const lista = (id, valores) => el("datalist", { id }, [...new Set(valores.filter(Boolean))].sort().map((value) => el("option", { value })));

function folhaItem(item = null, categoriaId = null) {
  const todos = estado.dados.itens;
  const v = item || { nome: "", marca: "", unidade: "un", local: "", obs: "", detalhes: {}, categoria_id: categoriaId };
  const nome = el("input", { maxlength: 120, value: v.nome, placeholder: "Ex.: Vara Intense 1,83 m" });
  const categoria = el("select", {}, areas().map((a) => el("optgroup", { label: a.nome }, filhas(a).map((c) =>
    el("option", { value: c.id, text: c.nome, selected: c.id === v.categoria_id })))));
  const marca = el("input", { maxlength: 60, value: v.marca, list: "marcas" });
  const local = el("input", { maxlength: 80, value: v.local, list: "locais", placeholder: "Ex.: Caixa azul" });
  const unidade = el("input", { maxlength: 12, value: v.unidade, list: "unidades" });
  const minimo = el("input", { inputmode: "decimal", value: v.minimo == null ? "" : String(v.minimo).replace(".", ",") });
  const obs = el("textarea", { rows: 2, maxlength: 1000, value: v.obs });

  // os detalhes seguem a categoria (vara tem libragem, anzol tem numeração), sem perder o que já foi digitado
  const digitado = { ...v.detalhes };
  const detalhes = el("div", { class: "grade" });
  const montarDetalhes = () => {
    const c = estado.dados.categorias.find((x) => x.id === categoria.value);
    const chaves = [...new Set([...(c?.campos || []), ...Object.keys(digitado).filter((k) => digitado[k])])];
    detalhes.replaceChildren(...chaves.map((k) =>
      campo(k, el("input", { maxlength: 80, value: digitado[k] || "", onInput: (e) => { digitado[k] = e.target.value; } }))));
  };
  categoria.addEventListener("change", montarDetalhes);
  montarDetalhes();

  const compra = item ? null : camposDeCompra();
  const salvar = botao(item ? "Salvar" : "Guardar", "btn--cheio", async () => {
    if (!nome.value.trim()) { nome.focus(); throw new Error("Dê um nome para o item."); }
    const dados = {
      nome: nome.value, categoria_id: categoria.value, marca: marca.value, unidade: unidade.value,
      local: local.value, minimo: numero(minimo, "Avisar abaixo de"), obs: obs.value, detalhes: digitado,
    };
    const lote = compra?.ler();
    // quantidade 0 cadastra sem estoque: serve de lista de desejos
    await db.salvarItem(estado.id, item?.id ?? null, dados, lote?.quantidade > 0 ? lote : null);
    d.close();
    toast(item ? "Salvo." : "Guardado.");
    await recarregar();
  });

  const d = folha(item ? item.nome : "Novo item", [
    campo("Nome", nome),
    campo("Categoria", categoria),
    compra ? el("div", { class: "lado" }, [compra.quantidade, campo("Unidade", unidade)]) : null,
    el("div", { class: "lado" }, [campo("Marca", marca), campo("Onde fica", local)]),
    detalhes,
    compra && el("fieldset", {}, [el("legend", { text: "Compra (opcional)" }), compra.datas, compra.preco]),
    item && secaoCompras(item, () => d.close()),
    el("div", { class: "lado" }, [
      item && campo("Unidade", unidade),
      campo("Avisar abaixo de", minimo, "Vazio avisa só quando acabar. 0 nunca avisa."),
    ]),
    campo("Notas", obs),
    lista("marcas", todos.map((i) => i.marca)),
    lista("locais", todos.map((i) => i.local)),
    lista("unidades", ["un", "kg", "g", "L", "ml", "m", "pacote", "caixa", "carretel", ...todos.map((i) => i.unidade)]),
    item && botao("Apagar item", "btn--perigo", async () => {
      if (!confirm(`Apagar "${item.nome}" e o histórico de compras dele? Não tem volta.`)) return;
      await db.apagarItem(estado.id, item.id);
      d.close();
      toast("Apagado.");
      await recarregar();
    }),
  ].filter(Boolean), [salvar]);
  if (!item) nome.focus();
}

function secaoCompras(item, fechar) {
  return el("section", { class: "compras" }, [
    el("h3", { text: "Compras" }),
    item.lotes.length > 0 && el("ul", { class: "linhas" }, item.lotes.map((l) => el("li", {}, el("button", {
      type: "button", class: `linha ${l.quantidade > 0 ? "" : "linha--gasta"}`, onClick: () => { fechar(); folhaCompra(item, l); },
    }, [
      el("b", { text: `${fmtNumero(l.quantidade)} ${item.unidade}` }),
      el("span", { text: [
        l.comprado_em && `comprado em ${fmtData(l.comprado_em)}`,
        l.validade && (l.quantidade > 0 ? prazo(l.validade, estado.dados.hoje) : `validade ${fmtData(l.validade)}`),
        l.preco != null && fmtReais(l.preco),
      ].filter(Boolean).join(" · ") || "sem data" }),
    ])))),
    el("button", { type: "button", class: "btn", text: "Registrar compra", onClick: () => { fechar(); folhaCompra(item); } }),
  ]);
}

function folhaCompra(item, lote = null) {
  const c = camposDeCompra(lote || { comprado_em: estado.dados.hoje });
  const fim = async (msg) => { d.close(); toast(msg); await recarregar(); };
  const d = folha(lote ? `Compra de ${item.nome}` : `Comprei ${item.nome}`, [
    c.quantidade,
    lote && el("p", { class: "dica", text: "Quanto resta desta compra." }),
    c.datas, c.preco,
    lote && botao("Apagar esta compra", "btn--perigo", async () => {
      if (!confirm("Apagar esta compra? A quantidade dela sai do estoque.")) return;
      await db.apagarLote(estado.id, item.id, lote.id);
      await fim("Compra apagada.");
    }),
  ].filter(Boolean), [botao("Salvar", "btn--cheio", async () => {
    await db.salvarLote(estado.id, item.id, lote?.id ?? null, c.ler());
    await fim(lote ? "Salvo." : "Compra registrada.");
  })]);
}

// ---------------------------------------------------------------------- avisos
function telaAvisos() {
  const { hoje, itens } = estado.dados;
  const a = avisos(itens, hoje);
  const grupo = (titulo, linhas, extra) => linhas.length > 0 && el("section", { class: "cartao" }, [
    el("h2", { text: titulo }), el("ul", { class: "linhas" }, linhas), extra,
  ]);
  const porLote = ({ item, lote }) => el("li", {}, el("button", { type: "button", class: "linha", onClick: () => folhaItem(item) }, [
    el("b", { text: nomeCompleto(item) }),
    el("span", { text: `${fmtNumero(lote.quantidade)} ${item.unidade} · ${prazo(lote.validade, hoje)}${item.local ? ` · ${item.local}` : ""}` }),
  ]));
  const vazio = !a.vencidos.length && !a.vencendo.length && !a.comprar.length;
  return [
    el("h1", { class: "fita", text: "Avisos" }),
    vazio && el("p", { class: "vazio", text: "Nada vencendo e nada faltando." }),
    grupo("Vencidos", a.vencidos.map(porLote)),
    grupo("Vencem em até 30 dias", a.vencendo.map(porLote)),
    grupo("Para comprar", a.comprar.map((i) => el("li", {}, el("button", { type: "button", class: "linha", onClick: () => folhaCompra(i) }, [
      el("b", { text: nomeCompleto(i) }),
      el("span", { text: i.estoque === "acabou" ? "acabou" : `tem ${fmtNumero(i.quantidade)}, mínimo ${fmtNumero(i.minimo)}` }),
    ]))), botao("Copiar lista de compras", "", () => copiar(listaDeCompras(a.comprar), "Lista copiada."))),
  ];
}

// -------------------------------------------------------------------------- IA
function telaIA() {
  // uma chave por quartinho, em sequência: o servidor MCP junta todos numa conexão
  const chaves = [estado.dados.casa.api_token, ...estado.juntos.values()].join("/");
  const url = `${window.QUARTINHO_CONFIG.SUPABASE_URL}/functions/v1/quartinho-mcp/${chaves}`;
  const claude = `claude mcp add --transport http quartinhoai ${url}`;
  return [
    el("h1", { class: "fita", text: "IA" }),
    el("section", { class: "cartao" }, [
      el("h2", { text: "Conectar no Claude" }),
      juntarQuartinhos(),
      el("ol", { class: "passos" }, [
        el("li", { text: "Copie a URL abaixo." }),
        el("li", { text: "No Claude: Customize → Connectors → Add custom connector." }),
        el("li", { text: "Cole a URL e salve. Não preencha OAuth." }),
      ]),
      el("code", { class: "chave", text: url }),
      botao("Copiar URL", "btn--cheio", () => copiar(url, "URL copiada.")),
      el("p", { class: "dica", text: "A URL carrega sua chave: quem tiver ela lê e altera seus itens." }),
    ]),
    el("section", { class: "cartao" }, [
      el("h2", { text: "Depois é só falar" }),
      el("ul", { class: "falas" }, [
        "Quantas varas, carretilhas e linhas eu tenho?",
        "Comprei uma Shimano SLX por 1.190 hoje, guardei na caixa azul",
        "Perdi 2 iscas de superfície no sábado",
        "O que está vencendo na despensa?",
        "Monta a lista do que falta para a pescaria",
      ].map((t) => el("li", { text: t }))),
    ]),
    el("section", { class: "cartao" }, [
      el("h2", { text: "Claude Code e outros clientes MCP" }),
      el("code", { class: "chave", text: claude }),
      botao("Copiar comando", "", () => copiar(claude, "Comando copiado.")),
      el("p", { class: "dica", text: "Outros clientes: servidor MCP remoto (Streamable HTTP), sem autenticação extra, com a mesma URL." }),
    ]),
    el("section", { class: "cartao" }, [
      el("h2", { text: "Trocar a chave" }),
      el("p", { text: "Desconecta este quartinho de todas as IAs. O link do app continua o mesmo." }),
      botao("Gerar chave nova", "btn--perigo", async () => {
        if (!confirm("Gerar uma chave nova? Os conectores atuais param até você colar a URL nova.")) return;
        await db.trocarToken(estado.id);
        await recarregar();
        toast("Chave trocada. Atualize a URL no conector.");
      }),
    ]),
  ];
}

/** Outros quartinhos deste aparelho que podem entrar na mesma conexão. */
function juntarQuartinhos() {
  const outros = lembrados().filter((c) => c.id !== estado.id);
  if (!outros.length) {
    return el("p", { class: "dica", text: "Tem mais de um quartinho? Abra o outro neste aparelho e ele aparece aqui, para usar os dois na mesma conexão." });
  }
  return el("fieldset", {}, [
    el("legend", { text: "Juntar na mesma conexão" }),
    ...outros.map((c) => el("label", { class: "marcar" }, [
      el("input", { type: "checkbox", checked: estado.juntos.has(c.id), dataset: { foco: `j${c.id}` }, onChange: async (e) => {
        const { checked } = e.target;
        const casa = estado.id;
        try {
          const chave = checked && (await db.abrir(c.id)).casa.api_token;
          if (casa !== estado.id) return;
          if (checked) estado.juntos.set(c.id, chave); else estado.juntos.delete(c.id);
        } catch (erro) { toast(`${c.nome}: ${erro.message}`, "erro"); }
        desenhar();
      } }),
      c.nome,
    ])),
    el("p", { class: "dica", text: "Mudou a seleção? A URL muda junto: atualize no conector." }),
  ]);
}

// --------------------------------------------------------------------- ajustes
function telaAjustes() {
  const { casa, itens, hoje } = estado.dados;
  const url = BASE + link();
  const nome = el("input", { maxlength: 80, value: casa.nome });
  const email = el("input", { type: "email", required: true, value: casa.email });
  return [
    el("h1", { class: "fita", text: "Ajustes" }),
    el("section", { class: "cartao" }, [
      campo("Nome do quartinho", nome),
      campo("E-mail de recuperação", email),
      botao("Salvar", "btn--cheio", async () => {
        if (!email.reportValidity()) return;
        await db.ajustes(estado.id, nome.value, email.value);
        toast("Salvo.");
        await recarregar();
      }),
    ]),
    el("section", { class: "cartao" }, [
      el("h2", { text: "Categorias" }),
      ...areas().map((a) => el("details", { class: "area" }, [
        el("summary", { text: `${a.icone} ${a.nome}` }),
        el("ul", { class: "linhas" }, filhas(a).map((c) => el("li", {}, el("button", {
          type: "button", class: "linha", onClick: () => folhaCategoria(c),
        }, [el("b", { text: `${c.icone} ${c.nome}` }), el("span", { text: c.campos.join(", ") })])))),
        el("div", { class: "lado" }, [
          el("button", { type: "button", class: "btn", text: "+ Categoria", onClick: () => folhaCategoria({ pai_id: a.id }) }),
          el("button", { type: "button", class: "btn", text: "Editar área", onClick: () => folhaCategoria(a) }),
        ]),
      ])),
      el("button", { type: "button", class: "btn", text: "+ Área", onClick: () => folhaCategoria({ pai_id: null }) }),
    ]),
    el("section", { class: "cartao" }, [
      el("h2", { text: "Planilha" }),
      el("p", { text: "Tudo em Excel, uma linha por compra." }),
      botao("Baixar .xlsx", "", () => baixar(`quartinho-${hoje}.xlsx`, montaXLSX(planilha(itens)),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")),
    ]),
    el("section", { class: "cartao" }, [
      el("h2", { text: "Link de acesso" }),
      el("code", { class: "chave", text: url }),
      botao("Copiar link", "btn--cheio", () => copiar(url, "Link copiado.")),
      botao("O link vazou: trocar", "", async () => {
        if (!confirm("Trocar o link? O atual para de funcionar em todos os aparelhos. A IA continua conectada.")) return;
        const novo = await db.trocarLink(estado.id);
        esquecer(estado.id);
        lembrar(novo, casa.nome);
        estado.recemCriado = true;
        location.replace(`#/q/${novo}`);
      }),
      botao("Esquecer neste aparelho", "", () => { esquecer(estado.id); location.hash = "#/"; }),
    ]),
    el("section", { class: "cartao" }, [
      el("h2", { text: "Apagar tudo" }),
      el("p", { text: "Itens, compras, categorias e o e-mail. Baixe a planilha antes, se quiser guardar." }),
      botao("Apagar este quartinho", "btn--perigo", async () => {
        if (prompt(`Não tem volta. Para confirmar, digite o nome: ${casa.nome}`)?.trim() !== casa.nome) return;
        await db.apagar(estado.id);
        esquecer(estado.id);
        location.hash = "#/";
        toast("Quartinho apagado.");
      }),
    ]),
    el("p", { class: "rodape" }, [`QuartinhoAí ${VERSAO} · `, el("a", { href: "privacy.html", text: "Privacidade" })]),
  ];
}

function folhaCategoria(c) {
  const ehArea = !c.pai_id;
  const nome = el("input", { maxlength: 40, value: c.nome || "" });
  const icone = el("input", { maxlength: 8, value: c.icone || "📦" });
  const campos = el("input", { value: (c.campos || []).join(", "), placeholder: "Ex.: Libragem, Comprimento" });
  const pai = el("select", {}, areas().map((a) => el("option", { value: a.id, text: a.nome, selected: a.id === c.pai_id })));
  const fim = async (msg) => { d.close(); toast(msg); await recarregar(); };
  const d = folha(c.id ? c.nome : ehArea ? "Nova área" : "Nova categoria", [
    el("div", { class: "lado lado--icone" }, [campo("Ícone", icone), campo("Nome", nome)]),
    !ehArea && campo("Área", pai),
    !ehArea && campo("Detalhes", campos, "O que perguntar ao cadastrar um item. Separe por vírgula."),
    c.id && botao(ehArea ? "Apagar área" : "Apagar categoria", "btn--perigo", async () => {
      if (!confirm(`Apagar "${c.nome}"?`)) return;
      await db.apagarCategoria(estado.id, c.id);
      await fim("Apagada.");
    }),
  ].filter(Boolean), [botao("Salvar", "btn--cheio", async () => {
    await db.salvarCategoria(estado.id, c.id ?? null, {
      nome: nome.value, icone: icone.value,
      ...(ehArea ? {} : { pai_id: pai.value, campos: campos.value.split(",").map((x) => x.trim()).filter(Boolean) }),
    });
    await fim("Salvo.");
  })]);
}

// ------------------------------------------------------------------------ boot
window.addEventListener("hashchange", navegar);
if (voltaDoEmail) {
  // o supabase-js lê o token do fragmento de forma assíncrona: trocar a rota
  // antes disso apagaria o token e a sessão nunca seria criada
  auth.sessao().catch(() => null).then(() => {
    history.replaceState(null, "", `${location.pathname}#/recuperar`);
    navegar();
  });
} else navegar();
