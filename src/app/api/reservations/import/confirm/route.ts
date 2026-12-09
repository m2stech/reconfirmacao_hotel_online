import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { enviarReconfirmacaoInicial } from "@/features/email-sends/send";
import { escolherEmailElegivel } from "@/features/hotels/contact-eligibility";
import { criarHotelComEnriquecimentoTavily } from "@/features/hotels/enrich";
import { buscarHoteisParaMatch } from "@/features/hotels/queries";
import { encontrarMelhorMatch } from "@/features/hotels/match";

const reservaSchema = z.object({
  localizador: z.string().min(1),
  localizadorExterno: z.string().nullable(),
  hotelNome: z.string().min(1),
  fornecedor: z.string().nullable(),
  dataCheckin: z.string().nullable(),
  dataCheckout: z.string().nullable(),
  tipoHabitacao: z.string().nullable(),
  regimeAlimentar: z.string().nullable(),
  hospedes: z.array(z.object({ nome: z.string() })),
  linhasOriginais: z.number(),
  hotelId: z.string().nullable(),
  hotelMatchConfianca: z.number(),
  jaProcessado: z.boolean(),
  jaProcessadoEm: z.string().nullable(),
});

const confirmarImportacaoSchema = z.object({
  arquivoNome: z.string().min(1),
  reservas: z.array(reservaSchema).min(1),
});

type ResultadoEnvioRelatorio = {
  localizador: string;
  hotelNome: string;
  sucesso: boolean;
  motivo?: string;
};

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, erro: "Não autenticado." }, { status: 401 });
  }

  const payload = confirmarImportacaoSchema.safeParse(await request.json());
  if (!payload.success) {
    return NextResponse.json(
      { ok: false, erro: "Payload de importação inválido.", detalhes: payload.error.issues },
      { status: 400 }
    );
  }
  const body = payload.data;

  // Resolve o hotel_id real de cada reserva ANTES de checar dedupe — nunca
  // confiar cegamente no reserva.hotelId do payload, que vem do preview
  // gerado no client e pode estar desatualizado (ex. consultor confirma a
  // mesma importação duas vezes sem recarregar a tela: bug real encontrado
  // em teste manual do Milestone 8, que duplicou ~47 hotéis e reservas).
  // Hotel sem match é criado agora, já enriquecido via Tavily numa única
  // chamada por nome de hotel novo distinto neste upload — o matching fuzzy
  // é refeito aqui contra o estado atual do banco, nunca contra o hotelId
  // stale do client, para nunca duplicar um hotel que já existe.
  const hoteisAtuais = await buscarHoteisParaMatch(supabase);
  const hotelIdPorNomeNovo = new Map<string, string>();
  for (const nomeHotel of new Set(
    body.reservas.filter((r) => !r.hotelId).map((r) => r.hotelNome)
  )) {
    const matchAtual = encontrarMelhorMatch(nomeHotel, hoteisAtuais);
    if (matchAtual.hotelId) {
      hotelIdPorNomeNovo.set(nomeHotel, matchAtual.hotelId);
      continue;
    }
    const { hotelId } = await criarHotelComEnriquecimentoTavily(supabase, nomeHotel);
    hotelIdPorNomeNovo.set(nomeHotel, hotelId);
    // Hotel recém-criado entra na lista de candidatos imediatamente — se
    // outro nome novo deste mesmo upload for uma variação de grafia dele
    // (ex. "Hotel X" e "Hotel X Ltda" na mesma planilha), o segundo reusa
    // o hotel que o primeiro acabou de criar em vez de criar de novo.
    hoteisAtuais.push({ id: hotelId, nome: nomeHotel, nomesAlternativos: [] });
  }

  const reservasComHotelResolvido = body.reservas.map((reserva) => ({
    ...reserva,
    hotelId: reserva.hotelId ?? hotelIdPorNomeNovo.get(reserva.hotelNome) ?? null,
  }));

  // Chave de dedupe é (localizador, hotel) — a chave real de consolidação do
  // domínio (Milestone 5), que bate com a constraint unique(hotel_id,
  // localizador) da tabela. Usa sempre o hotel_id já resolvido acima, nunca
  // o nome do hotel como fallback — evita o descasamento de chave que
  // causava a falha de dedupe descrita acima.
  const chaveDedupe = (localizador: string, hotelId: string | null) => `${localizador}::${hotelId ?? "sem-hotel"}`;

  const localizadores = reservasComHotelResolvido.map((reserva) => reserva.localizador);
  const { data: existentes, error: erroConsulta } = await supabase
    .schema("reconfirmacao")
    .from("reservations")
    .select("localizador, hotel_id")
    .in("localizador", localizadores);

  if (erroConsulta) {
    return NextResponse.json({ ok: false, erro: "Falha ao checar reservas já existentes." }, { status: 500 });
  }

  const jaExistentes = new Set(
    (existentes ?? []).map((linha) => chaveDedupe(linha.localizador, linha.hotel_id))
  );
  const novasReservas = reservasComHotelResolvido.filter(
    (reserva) => !jaExistentes.has(chaveDedupe(reserva.localizador, reserva.hotelId))
  );

  if (novasReservas.length === 0) {
    return NextResponse.json({
      ok: true,
      importadas: 0,
      puladas: body.reservas.length,
      mensagem: "Todos os localizadores já existem no banco — nada foi importado.",
    });
  }

  const linhasParaInserir = novasReservas.map((reserva) => ({
    localizador: reserva.localizador,
    localizador_externo: reserva.localizadorExterno,
    hotel_id: reserva.hotelId,
    fornecedor: reserva.fornecedor,
    data_checkin: reserva.dataCheckin,
    data_checkout: reserva.dataCheckout,
    tipo_habitacao: reserva.tipoHabitacao,
    regime_alimentar: reserva.regimeAlimentar,
    hospedes: reserva.hospedes,
    roomlist_arquivo: body.arquivoNome,
    created_by: user.id,
  }));

  const { data: inseridas, error: erroInsercao } = await supabase
    .schema("reconfirmacao")
    .from("reservations")
    .insert(linhasParaInserir)
    .select("id, localizador, hotel_id");

  if (erroInsercao) {
    return NextResponse.json({ ok: false, erro: "Falha ao gravar reservas." }, { status: 500 });
  }

  // Envio real de e-mail de reconfirmação (Milestone 7) — 1 e-mail por
  // reserva consolidada (localizador+hotel), nunca reenvio silencioso: a
  // dedupe já aconteceu acima por (localizador, hotel_id já resolvido),
  // então toda reserva recém-inserida aqui é de fato nova e deve ser
  // enviada agora.
  const relatorioEnvios: ResultadoEnvioRelatorio[] = [];
  let enviadas = 0;
  let semHotelOuEmail = 0;
  let comErroDeEnvio = 0;

  for (const [indice, inserida] of (inseridas ?? []).entries()) {
    // Índice posicional: novasReservas já tem hotelId resolvido (igual ao
    // hotel_id gravado), insert() preserva a ordem do array enviado.
    const reservaOriginal = novasReservas[indice];
    if (!reservaOriginal) continue;

    if (!inserida.hotel_id) {
      semHotelOuEmail += 1;
      relatorioEnvios.push({
        localizador: inserida.localizador,
        hotelNome: reservaOriginal.hotelNome,
        sucesso: false,
        motivo: "Hotel não cadastrado no banco de contatos — reserva gravada, e-mail não enviado.",
      });
      continue;
    }

    const { data: hotel, error: erroHotel } = await supabase
      .schema("reconfirmacao")
      .from("hotels")
      .select("nome, pais, hotel_emails(email, confiabilidade)")
      .eq("id", inserida.hotel_id)
      .single();

    // Envio automático usa qualquer e-mail disponível — confirmado por
    // humano ou sugerido pelo Tavily (Milestone 8). A confirmação manual em
    // /hoteis deixou de ser pré-requisito do primeiro envio (mudança
    // 2026-10-26, pedido explícito do usuário: volume de reservas torna
    // inviável revisar e-mail por e-mail antes de cada import). Prioriza
    // confirmado quando existir mais de um. M14 RF02: nunca `obsoleto` —
    // antes, `?? emailsDoHotel[0]` pegava um obsoleto quando o hotel não
    // tinha confirmado (regressão de 2026-10-26).
    const emailsDoHotel = hotel?.hotel_emails ?? [];
    const emailHotel = escolherEmailElegivel(emailsDoHotel, { aceitarSugerido: true });

    if (erroHotel || !hotel || !emailHotel) {
      semHotelOuEmail += 1;
      relatorioEnvios.push({
        localizador: inserida.localizador,
        hotelNome: reservaOriginal.hotelNome,
        sucesso: false,
        motivo: "Hotel sem nenhum e-mail de contato elegível (ausente ou obsoleto) — reserva gravada, e-mail não enviado (insira o e-mail no detalhe da reserva ou em /hoteis).",
      });
      continue;
    }

    const resultado = await enviarReconfirmacaoInicial(
      supabase,
      {
        id: inserida.id,
        localizador: reservaOriginal.localizador,
        localizadorExterno: reservaOriginal.localizadorExterno,
        dataCheckin: reservaOriginal.dataCheckin,
        dataCheckout: reservaOriginal.dataCheckout,
        tipoHabitacao: reservaOriginal.tipoHabitacao,
        regimeAlimentar: reservaOriginal.regimeAlimentar,
        fornecedor: reservaOriginal.fornecedor,
        hospedes: reservaOriginal.hospedes,
        hotelNome: hotel.nome,
        hotelPais: hotel.pais,
        hotelId: inserida.hotel_id,
        destinatario: emailHotel.email,
      },
      user.id
    );

    if (resultado.sucesso) {
      enviadas += 1;
      relatorioEnvios.push({ localizador: inserida.localizador, hotelNome: hotel.nome, sucesso: true });
    } else {
      comErroDeEnvio += 1;
      relatorioEnvios.push({
        localizador: inserida.localizador,
        hotelNome: hotel.nome,
        sucesso: false,
        motivo: resultado.erro,
      });
    }
  }

  return NextResponse.json({
    ok: true,
    importadas: inseridas?.length ?? 0,
    puladas: body.reservas.length - novasReservas.length,
    enviadas,
    semHotelOuEmail,
    comErroDeEnvio,
    relatorioEnvios,
  });
}
