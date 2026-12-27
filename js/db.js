// Acesso ao Supabase. Os dados só passam pelas RPC public.quartinho_*: a chave
// pública não alcança as tabelas, que ficam num schema fora da API.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cfg = window.QUARTINHO_CONFIG;

// Lido antes de o supabase-js limpar a URL: voltou do link do e-mail (ou com erro)?
const volta = new URLSearchParams(`${location.hash.replace(/^#/, "")}&${location.search.replace(/^\?/, "")}`);
export const voltaDoEmail = volta.has("access_token") || volta.has("code") || volta.has("error");
export const erroDoEmail = volta.has("error") ? "O link expirou ou já foi usado. Peça um novo." : null;

const supabase = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
  // a origem github.io é a mesma do Rachaí e do Controlaí: chave própria
  auth: { storageKey: "quartinho.auth" },
});

function amigavel(error) {
  const m = String(error.message || "").toLowerCase();
  if (m.includes("rate limit") || m.includes("too many") || m.includes("security purposes"))
    return "Muitas tentativas seguidas. Espere alguns minutos e tente de novo.";
  if (m.includes("token has expired") || m.includes("otp")) return "Código inválido ou expirado. Peça um novo.";
  if (m.includes("failed to fetch") || m.includes("networkerror") || m.includes("load failed"))
    return "Sem conexão. Verifique a internet e tente de novo.";
  return error.message || "Erro ao falar com o servidor.";
}

async function conferir(promessa) {
  const { data, error } = await promessa;
  if (error) throw new Error(amigavel(error));
  return data;
}
const rpc = (fn, params) => conferir(supabase.rpc(`quartinho_${fn}`, params));

export const db = {
  criar: (nome, email) => rpc("criar", { p_nome: nome, p_email: email }),
  abrir: (casa) => rpc("abrir", { p_casa: casa }),
  salvarItem: (casa, item, dados, lote = null) => rpc("salvar_item", { p_casa: casa, p_item: item, p_dados: dados, p_lote: lote }),
  apagarItem: (casa, item) => rpc("apagar_item", { p_casa: casa, p_item: item }),
  ajustar: (casa, item, total) => rpc("ajustar", { p_casa: casa, p_item: item, p_total: total }),
  salvarLote: (casa, item, lote, dados) => rpc("salvar_lote", { p_casa: casa, p_item: item, p_lote: lote, p_dados: dados }),
  apagarLote: (casa, item, lote) => rpc("apagar_lote", { p_casa: casa, p_item: item, p_lote: lote }),
  salvarCategoria: (casa, categoria, dados) => rpc("salvar_categoria", { p_casa: casa, p_categoria: categoria, p_dados: dados }),
  apagarCategoria: (casa, categoria) => rpc("apagar_categoria", { p_casa: casa, p_categoria: categoria }),
  ajustes: (casa, nome, email) => rpc("ajustes", { p_casa: casa, p_nome: nome, p_email: email }),
  trocarLink: (casa) => rpc("trocar_link", { p_casa: casa }),
  trocarToken: (casa) => rpc("trocar_token", { p_casa: casa }),
  apagar: (casa) => rpc("apagar", { p_casa: casa }),
};

// O Auth serve só para recuperar o link: quem prova a posse da caixa de entrada é
// o Supabase, e a RPC lê o e-mail do token, nunca de um campo digitado.
export const auth = {
  enviar: (email) => conferir(supabase.auth.signInWithOtp({
    email, options: { emailRedirectTo: location.origin + location.pathname },
  })),
  confirmar: (email, token) => conferir(supabase.auth.verifyOtp({ email, token, type: "email" })),
  sessao: async () => (await supabase.auth.getSession()).data.session,
  meus: () => rpc("meus"),
  sair: () => supabase.auth.signOut({ scope: "local" }),
};
