import "server-only";

// M15.1 — implementações reais da leitura centralizada sobre o Supabase:
// - `criarRepositorioLeitura`: SOMENTE LEITURA (índice, ids conhecidos,
//   contexto de reserva) — também usado pela simulação/replay;
// - `criarDestinoRpc`: grava exclusivamente pelas RPCs com token de lease
//   (service_role). Nenhum INSERT direto em hotel_replies/respostas_ambiguas
//   — o banco recusaria (trigger exigir_gravacao_pela_leitura).

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/supabase/types";
import { lerTodasAsPaginas } from "@/lib/supabase/paginar";
import { extrairLocalizadoresExternos } from "@/lib/graph/correspondencia";
import { carregarReservas } from "@/features/reservations/load";
import type { EnvioIndexado, EnvioBrokerIndexado, ReservaComLocalizadorExterno } from "./correlation";
import type { AcomodacaoParaIA } from "./acomodacoes";
import {
  LeasePerdido,
  ehLeasePerdido,
  type ContextoReserva,
  type DestinoLeitura,
  type IndiceLeitura,
  type ReservaIndexada,
  type RepositorioLeitura,
} from "./mailbox-reader";

type TypedClient = SupabaseClient<Database>;

/** Tamanho mínimo de um código de localizador externo (env, validado). */
export function tamanhoMinimoLocalizadorExterno(): number {
  const r = z.coerce.number().int().min(4).max(64).default(8).safeParse(process.env.LOCALIZADOR_EXTERNO_TAMANHO_MINIMO ?? undefined);
  return r.success ? r.data : 8;
}

const DOMINIO = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

/**
 * Domínios internos da empresa (env DOMINIOS_INTERNOS, separados por vírgula;
 * inválidos são ignorados). O domínio da caixa autorizada é sempre interno
 * (somado pelo leitor).
 */
export function dominiosInternosConfigurados(): string[] {
  return (process.env.DOMINIOS_INTERNOS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter((d) => DOMINIO.test(d));
}

type ReservaEmbutida = { localizador: string; data_checkin: string | null; data_checkout: string | null; localizador_externo: string | null };
type BrokerEmbutido = { id: string; email: string | null; dominios_resposta: string[] | null };

/**
 * Domínios que autorizam a correlação por `localizador_externo` para um
 * envio ao broker. Codex A2: só `brokers.dominios_resposta`, aprovado pelo
 * administrador (migration 20261210120100/120400). NUNCA o domínio de
 * `brokers.email` ou de `broker_sends.destinatario` — ambos editáveis por
 * qualquer consultor ativo (upsertBroker/registrarEnvioBroker), o que
 * permitiria ampliar quem pode "responder como broker" sem aprovação,
 * fazendo o cadastro bypassar a lista explicitamente aprovada.
 */
export function dominiosAutorizadosDoBroker(broker: BrokerEmbutido | null): string[] {
  return [...new Set((broker?.dominios_resposta ?? []).map((d) => d.toLowerCase()))];
}

/**
 * Codex (achado médio): `created_at` é o instante de PERSISTÊNCIA no banco,
 * não o instante em que o Graph de fato enviou. Quando o Graph confirmou o
 * envio e devolveu `sentDateTime` (gravado em `sent_at_graph`), ele é o
 * valor mais fiel para "esta mensagem é posterior ao envio" — created_at
 * continua sendo o fallback para o legado e para envios cujo GET de
 * metadados falhou.
 */
export function dataEfetivaEnvio(e: { created_at: string; sent_at_graph: string | null }): string {
  return e.sent_at_graph ?? e.created_at;
}

function primeira<T>(valor: T | T[] | null | undefined): T | null {
  if (Array.isArray(valor)) return valor[0] ?? null;
  return valor ?? null;
}

function emLotes<T>(itens: readonly T[], tamanho = 200): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) lotes.push(itens.slice(i, i + tamanho));
  return lotes;
}

export function criarRepositorioLeitura(supabase: TypedClient): RepositorioLeitura {
  const db = () => supabase.schema("reconfirmacao");

  return {
    async carregarIndice(): Promise<IndiceLeitura> {
      const colunasReserva = "reservations(localizador, data_checkin, data_checkout, localizador_externo)";
      const emails = await lerTodasAsPaginas((inicio, fim) =>
        db()
          .from("email_sends")
          .select(`id, reservation_id, tipo, destinatario, assunto, graph_conversation_id, internet_message_id, graph_message_id, created_at, sent_at_graph, created_by, ${colunasReserva}`)
          .eq("status", "enviado")
          .order("id")
          .range(inicio, fim)
      );
      const brokers = await lerTodasAsPaginas((inicio, fim) =>
        db()
          .from("broker_sends")
          .select(`id, reservation_id, broker_id, destinatario, assunto, graph_conversation_id, internet_message_id, graph_message_id, created_at, sent_at_graph, created_by, ${colunasReserva}, brokers(id, email, dominios_resposta)`)
          .eq("status", "enviado")
          .order("id")
          .range(inicio, fim)
      );

      const envios: EnvioIndexado[] = [];
      const reservas = new Map<string, ReservaIndexada>();
      const reservaDe = (id: string, r: ReservaEmbutida): ReservaIndexada => {
        let existente = reservas.get(id);
        if (!existente) {
          existente = {
            reservationId: id,
            localizador: r.localizador,
            dataCheckin: r.data_checkin,
            dataCheckout: r.data_checkout,
            enviosHotel: [],
            datasEnviosSucesso: [],
            dominiosPorEnvioBroker: new Map(),
            enviosBroker: [],
            ultimoEnvioHotelQualquerStatus: null,
          };
          reservas.set(id, existente);
        }
        return existente;
      };

      for (const e of emails) {
        const r = primeira(e.reservations as ReservaEmbutida | ReservaEmbutida[] | null);
        if (!r) continue;
        envios.push({
          reservationId: e.reservation_id,
          emailSendId: e.id,
          destinatario: e.destinatario,
          conversationId: e.graph_conversation_id,
          internetMessageId: e.internet_message_id,
          graphMessageId: e.graph_message_id,
          assunto: e.assunto,
          localizador: r.localizador,
          dataEnvio: dataEfetivaEnvio(e),
          origem: "hotel",
          dataCheckin: r.data_checkin,
          dataCheckout: r.data_checkout,
        });
        const reserva = reservaDe(e.reservation_id, r);
        reserva.enviosHotel.push({ id: e.id, dataEnvio: dataEfetivaEnvio(e), tipo: e.tipo, createdBy: e.created_by });
        reserva.datasEnviosSucesso.push(dataEfetivaEnvio(e));
      }

      const enviosBrokerPorReserva = new Map<string, EnvioBrokerIndexado[]>();
      const externoDaReserva = new Map<string, string | null>();
      for (const b of brokers) {
        const r = primeira(b.reservations as ReservaEmbutida | ReservaEmbutida[] | null);
        if (!r) continue;
        const broker = primeira(b.brokers as BrokerEmbutido | BrokerEmbutido[] | null);
        envios.push({
          reservationId: b.reservation_id,
          emailSendId: null,
          brokerSendId: b.id,
          destinatario: b.destinatario,
          conversationId: b.graph_conversation_id,
          internetMessageId: b.internet_message_id,
          graphMessageId: b.graph_message_id,
          assunto: b.assunto,
          localizador: r.localizador,
          dataEnvio: dataEfetivaEnvio(b),
          origem: "broker",
          dataCheckin: r.data_checkin,
          dataCheckout: r.data_checkout,
        });
        const unicos = dominiosAutorizadosDoBroker(broker);
        const reserva = reservaDe(b.reservation_id, r);
        reserva.datasEnviosSucesso.push(dataEfetivaEnvio(b));
        reserva.dominiosPorEnvioBroker.set(b.id, { brokerId: broker?.id ?? b.broker_id ?? null, dominios: unicos });
        reserva.enviosBroker.push({ id: b.id, dataEnvio: dataEfetivaEnvio(b), tipo: "broker", createdBy: b.created_by });
        enviosBrokerPorReserva.set(b.reservation_id, [
          ...(enviosBrokerPorReserva.get(b.reservation_id) ?? []),
          { brokerSendId: b.id, brokerId: broker?.id ?? b.broker_id ?? null, dataEnvio: dataEfetivaEnvio(b), dominiosAutorizados: unicos },
        ]);
        externoDaReserva.set(b.reservation_id, r.localizador_externo);
      }

      // Codex A1 (revisão final): a âncora de FK (email_send_id é
      // obrigatória) precisa existir para TODA reserva com envio ao broker —
      // não só as que NUNCA tiveram envio bem-sucedido ao hotel. Uma reserva
      // pode ter um envio ao hotel bem-sucedido, mas só DEPOIS do
      // recebimento da resposta do broker (ex.: o consultor corrigiu o
      // e-mail e reenviou ao hotel depois); nesse caso `envioVigente(
      // enviosHotel, recebidoEm)` em mailbox-reader.ts dá null PARA AQUELA
      // mensagem especificamente, mesmo com `enviosHotel.length > 0` — e a
      // versão anterior só preenchia `ultimoEnvioHotelQualquerStatus` quando
      // `enviosHotel.length === 0`, deixando esse caso sem âncora (voltava a
      // "sem_envio_vigente", descartando a resposta do broker em silêncio).
      // A decisão de qual envio é "vigente" continua sendo feita por
      // mensagem, em mailbox-reader.ts, considerando a situação da reserva
      // NO INSTANTE do recebimento — este índice só garante que SEMPRE há
      // uma âncora de FK disponível quando ela for necessária.
      const comBroker = [...enviosBrokerPorReserva.keys()];
      for (const lote of emLotes(comBroker)) {
        const { data: qualquerEnvio, error: erroQualquerEnvio } = await db()
          .from("email_sends")
          .select("id, reservation_id, created_at, created_by, tipo")
          .in("reservation_id", lote)
          .order("created_at", { ascending: false });
        if (erroQualquerEnvio) throw erroQualquerEnvio;
        const vistos = new Set<string>();
        for (const e of qualquerEnvio ?? []) {
          if (vistos.has(e.reservation_id)) continue;
          vistos.add(e.reservation_id);
          const reserva = reservas.get(e.reservation_id);
          if (reserva) reserva.ultimoEnvioHotelQualquerStatus = { id: e.id, dataEnvio: e.created_at, tipo: e.tipo, createdBy: e.created_by };
        }
      }

      // Localizadores externos: só das reservas com envio ao broker (sem ele
      // o critério não se aplica). Por acomodação + resumo da reserva.
      const minimo = tamanhoMinimoLocalizadorExterno();
      const codigosPorReserva = new Map<string, Set<string>>();
      for (const id of comBroker) {
        codigosPorReserva.set(id, new Set(extrairLocalizadoresExternos(externoDaReserva.get(id) ?? null, minimo)));
      }
      for (const lote of emLotes(comBroker)) {
        const quartos = await lerTodasAsPaginas((inicio, fim) =>
          db().from("reservation_rooms").select("reservation_id, ordem, localizador_externo").in("reservation_id", lote).order("reservation_id").order("ordem").range(inicio, fim)
        );
        for (const q of quartos) {
          const conjunto = codigosPorReserva.get(q.reservation_id) ?? new Set<string>();
          for (const c of extrairLocalizadoresExternos(q.localizador_externo, minimo)) conjunto.add(c);
          codigosPorReserva.set(q.reservation_id, conjunto);
        }
      }

      const reservasExternas: ReservaComLocalizadorExterno[] = [];
      for (const id of comBroker) {
        const reserva = reservas.get(id);
        const codigos = [...(codigosPorReserva.get(id) ?? [])];
        if (!reserva || codigos.length === 0) continue;
        reservasExternas.push({
          reservationId: id,
          localizador: reserva.localizador,
          dataCheckin: reserva.dataCheckin,
          dataCheckout: reserva.dataCheckout,
          codigosExternos: codigos,
          enviosBroker: enviosBrokerPorReserva.get(id) ?? [],
        });
      }

      return { envios, reservasExternas, reservas };
    },

    async listarFalhasParaReprocessar(limite: number) {
      const { data, error } = await db()
        .from("leitura_falhas")
        .select("internet_message_id, graph_message_id")
        .eq("situacao", "pendente")
        .not("reprocessar_solicitado_em", "is", null)
        .not("graph_message_id", "is", null)
        .order("reprocessar_solicitado_em", { ascending: true })
        .limit(limite);
      if (error) throw error;
      return (data ?? []).map((l) => ({ internetMessageId: l.internet_message_id, graphMessageId: l.graph_message_id as string }));
    },

    async carregarIdsConhecidos(): Promise<Set<string>> {
      const respostas = await lerTodasAsPaginas((inicio, fim) =>
        db().from("hotel_replies").select("internet_message_id").order("internet_message_id").range(inicio, fim)
      );
      const ambiguas = await lerTodasAsPaginas((inicio, fim) =>
        db().from("respostas_ambiguas").select("internet_message_id").order("internet_message_id").range(inicio, fim)
      );
      const falhas = await lerTodasAsPaginas((inicio, fim) =>
        db().from("leitura_falhas").select("internet_message_id").in("situacao", ["esgotada", "descartada"]).order("internet_message_id").range(inicio, fim)
      );
      return new Set([...respostas, ...ambiguas, ...falhas].map((l) => l.internet_message_id));
    },

    async carregarContexto(reservationId: string): Promise<ContextoReserva | null> {
      const [reserva] = await carregarReservas(supabase, [reservationId]);
      if (!reserva) return null;

      const { data: linhaReserva, error: erroReserva } = await db().from("reservations").select("status_manual").eq("id", reservationId).single();
      if (erroReserva) throw erroReserva;

      const { data: envios, error: erroEnvios } = await db().from("email_sends").select("id, created_by").eq("reservation_id", reservationId);
      if (erroEnvios) throw erroEnvios;
      const idsEnvios = (envios ?? []).map((e) => e.id);

      const { data: enviosBroker, error: erroBroker } = await db()
        .from("broker_sends")
        .select("destinatario, created_by, brokers(email)")
        .eq("reservation_id", reservationId)
        .eq("status", "enviado");
      if (erroBroker) throw erroBroker;

      const emailsHotel: string[] = [];
      if (reserva.hotelId) {
        const { data: emails, error } = await db().from("hotel_emails").select("email").eq("hotel_id", reserva.hotelId);
        if (error) throw error;
        emailsHotel.push(...(emails ?? []).map((e) => e.email));
      }
      const emailsBroker = new Set<string>();
      for (const b of enviosBroker ?? []) {
        emailsBroker.add(b.destinatario);
        const cadastro = primeira(b.brokers as { email: string | null } | { email: string | null }[] | null);
        if (cadastro?.email) emailsBroker.add(cadastro.email);
      }

      const respostas =
        idsEnvios.length === 0
          ? []
          : await lerTodasAsPaginas((inicio, fim) =>
              db()
                .from("hotel_replies")
                .select("id, recebido_em, created_at, confirmacoes_acomodacoes, acomodacoes_da_mensagem, reserva_confirmada, regime_alimentar_confirmado, pendencias, metodo_interpretacao, numeros_confirmacao")
                .in("email_send_id", idsEnvios)
                .order("id")
                .range(inicio, fim)
            );

      const usuarios = [...new Set((envios ?? []).map((e) => e.created_by).filter((u): u is string => u !== null))];
      const emailPorUsuario = new Map<string, string>();
      if (usuarios.length > 0) {
        const { data: perfis, error } = await supabase.from("profiles").select("id, email").in("id", usuarios);
        if (error) throw error;
        for (const p of perfis ?? []) if (p.email) emailPorUsuario.set(p.id, p.email);
      }

      const acomodacoes: AcomodacaoParaIA[] = reserva.acomodacoes.map((a) => ({
        acomodacao: a.ordem,
        localizadorExterno: a.localizadorExterno,
        categoria: a.categoria,
        regimeAlimentar: a.regimeAlimentar,
        hospedes: a.hospedes.map((h) => h.nome),
        quantidadeHabitacoes: a.quantidadeHabitacoes,
      }));

      return {
        reservationId,
        localizador: reserva.localizador,
        statusManual: linhaReserva?.status_manual ?? null,
        acomodacoes,
        contatosParaOrigem: { emailsHotel, emailsBroker: [...emailsBroker] },
        emailPorUsuario,
        dadosParaIA: {
          hotel: reserva.hotelNome ?? "",
          localizador: reserva.localizador,
          hospedes: reserva.hospedes.map((h) => h.nome).join(", "),
          dataCheckin: reserva.dataCheckin ?? "",
          dataCheckout: reserva.dataCheckout ?? "",
          regimeAlimentar: reserva.regimeAlimentar ?? "",
          fornecedor: reserva.fornecedor ?? "",
          agencia: reserva.agencia,
          acomodacoes,
          confirmacoesRegistradas: null,
        },
        respostas: respostas.map((r) => ({
          id: r.id,
          recebidoEm: r.recebido_em,
          createdAt: r.created_at,
          confirmacoesAcomodacoes: r.confirmacoes_acomodacoes,
          acomodacoesDaMensagem: r.acomodacoes_da_mensagem,
          reservaConfirmada: r.reserva_confirmada,
          regimeAlimentarConfirmado: r.regime_alimentar_confirmado,
          pendencias: r.pendencias,
          metodo: r.metodo_interpretacao,
          numeros: Array.isArray(r.numeros_confirmacao)
            ? (r.numeros_confirmacao as { numero_confirmacao?: string }[]).map((n) => n?.numero_confirmacao ?? "").filter(Boolean)
            : [],
        })),
      };
    },
  };
}

/** Erro do PostgREST/RPC → LeasePerdido quando o banco recusou por lease. */
function relancar(erro: unknown): never {
  if (ehLeasePerdido(erro)) throw new LeasePerdido();
  if (erro instanceof Error) throw erro;
  const e = erro as { message?: string; code?: string; details?: string };
  const falha = new Error(`RPC: ${e?.message ?? String(erro)}${e?.code ? ` (${e.code})` : ""}`);
  throw falha;
}

/** Destino de PRODUÇÃO: grava só via RPC, sempre com o token do lease. */
export function criarDestinoRpc(supabase: TypedClient, token: string, ator: string, duracaoLeaseSegundos = 90): DestinoLeitura {
  const rpc = supabase.schema("reconfirmacao");
  return {
    async registrarResposta({ resposta, reencadeamento, notificacao, auditoria }) {
      const { data, error } = await rpc.rpc("registrar_resposta", {
        p_token: token,
        p_ator: ator,
        p_resposta: resposta as unknown as Json,
        p_reencadeamento: reencadeamento as unknown as Json,
        p_notificacao: (notificacao ?? null) as unknown as Json,
        p_auditoria: (auditoria ?? null) as unknown as Json,
      });
      if (error) relancar(error);
      const r = data as { situacao: "registrada" | "ja_registrada"; id: string };
      return { situacao: r.situacao, id: r.id };
    },
    async registrarAmbigua({ ambigua, notificacao }) {
      const { data, error } = await rpc.rpc("registrar_resposta_ambigua", {
        p_token: token,
        p_ambigua: ambigua as unknown as Json,
        p_notificacao: (notificacao ?? null) as unknown as Json,
      });
      if (error) relancar(error);
      return { situacao: (data as { situacao: "registrada" | "ja_registrada" }).situacao };
    },
    async registrarFalha({ falha, notificacao }) {
      const { data, error } = await rpc.rpc("registrar_falha_leitura", {
        p_token: token,
        p_falha: falha as unknown as Json,
        p_notificacao: (notificacao ?? null) as unknown as Json,
      });
      if (error) relancar(error);
      return data as { situacao: string; tentativas: number };
    },
    async resolverFalha(internetMessageId) {
      const { error } = await rpc.rpc("resolver_falha_leitura", { p_token: token, p_internet_message_id: internetMessageId });
      if (error) relancar(error);
    },
    async sugerirDominio({ brokerId, dominio, internetMessageId, reservationId, criterio }) {
      const { error } = await rpc.rpc("sugerir_dominio_broker", {
        p_token: token,
        p_broker_id: brokerId,
        p_dominio: dominio,
        p_internet_message_id: internetMessageId,
        p_reservation_id: reservationId,
        p_criterio: criterio as Database["reconfirmacao"]["Enums"]["criterio_correspondencia"],
      });
      if (error) relancar(error);
    },
    async avancarCursor(recebidoEm, chave) {
      const { data, error } = await rpc.rpc("avancar_cursor_leitura", { p_token: token, p_recebido_em: recebidoEm, p_chave: chave });
      if (error) relancar(error);
      return data === true;
    },
    async renovarLease() {
      const { data, error } = await rpc.rpc("renovar_lease_leitura", { p_token: token, p_duracao_segundos: duracaoLeaseSegundos });
      if (error) relancar(error);
      return data === true;
    },
  };
}

/** Destino em MEMÓRIA (simulação): nenhuma escrita, só registra o que faria. */
export function criarDestinoSimulacao(): DestinoLeitura & { chamadas: { tipo: string; dados: unknown }[] } {
  const chamadas: { tipo: string; dados: unknown }[] = [];
  let seq = 0;
  return {
    chamadas,
    async registrarResposta(args) {
      chamadas.push({ tipo: "resposta", dados: args });
      seq += 1;
      return { situacao: "registrada", id: `simulada-${seq}` };
    },
    async registrarAmbigua(args) {
      chamadas.push({ tipo: "ambigua", dados: args });
      return { situacao: "registrada" };
    },
    async registrarFalha(args) {
      chamadas.push({ tipo: "falha", dados: args });
      return { situacao: "pendente", tentativas: 1 };
    },
    async resolverFalha(id) {
      chamadas.push({ tipo: "resolver_falha", dados: id });
    },
    async sugerirDominio(args) {
      chamadas.push({ tipo: "sugestao_dominio", dados: args });
    },
    async avancarCursor() {
      return false;
    },
    async renovarLease() {
      return true;
    },
  };
}
