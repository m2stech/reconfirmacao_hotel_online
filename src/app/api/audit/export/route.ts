import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { createClient } from "@/lib/supabase/server";
import { aplicarFiltros, filtrosFromSearchParams } from "@/features/audit/query";
import { STATUS_LABEL, type StatusAuditoria } from "@/features/audit/status";

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, erro: "Não autenticado." }, { status: 401 });
  }

  const filtros = filtrosFromSearchParams(request.nextUrl.searchParams);

  let query = supabase
    .schema("reconfirmacao")
    .from("audit_status")
    .select("*")
    .order("last_email_send_at", { ascending: false, nullsFirst: false });
  query = aplicarFiltros(query, filtros);

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ ok: false, erro: "Falha ao exportar reservas." }, { status: 500 });
  }

  // M15: categorias, regimes e localizadores externos vêm do resumo gravado
  // na reserva (valores distintos das acomodações unidos por " | ").
  const ids = (data ?? []).map((linha) => linha.reservation_id).filter((id): id is string => id !== null);
  const resumoPorId = new Map<string, { tipo_habitacao: string | null; regime_alimentar: string | null; localizador_externo: string | null }>();
  for (let inicio = 0; inicio < ids.length; inicio += 200) {
    const { data: resumos, error: erroResumos } = await supabase
      .schema("reconfirmacao")
      .from("reservations")
      .select("id, tipo_habitacao, regime_alimentar, localizador_externo")
      .in("id", ids.slice(inicio, inicio + 200));
    if (erroResumos) {
      return NextResponse.json({ ok: false, erro: "Falha ao exportar reservas." }, { status: 500 });
    }
    for (const resumo of resumos ?? []) resumoPorId.set(resumo.id, resumo);
  }

  const linhas = (data ?? []).map((linha) => ({
    Localizador: linha.localizador,
    Agência: linha.agencia ?? "",
    Hotel: linha.hotel_nome ?? "",
    Fornecedor: linha.fornecedor ?? "",
    "Check-in": linha.data_checkin ?? "",
    "Check-out": linha.data_checkout ?? "",
    Acomodações: linha.qtd_acomodacoes ?? "",
    Quartos: linha.qtd_quartos ?? "não informado",
    Categorias: resumoPorId.get(linha.reservation_id ?? "")?.tipo_habitacao ?? "",
    Regimes: resumoPorId.get(linha.reservation_id ?? "")?.regime_alimentar ?? "",
    "Localizadores externos": resumoPorId.get(linha.reservation_id ?? "")?.localizador_externo ?? "",
    "Confirmação parcial": linha.confirmacao_parcial ? "Sim" : "",
    Status: STATUS_LABEL[linha.status as StatusAuditoria] ?? linha.status ?? "",
    "Regime alimentar confirmado": linha.regime_alimentar_confirmado === null ? "" : linha.regime_alimentar_confirmado ? "Sim" : "Não",
    Pagamento: linha.pagamento_manual ?? "",
    "Tipo de pendência": linha.tipo_pendencia_manual ?? "",
    "Primeiro envio em": linha.first_email_send_at ?? "",
    "Último envio em": linha.last_email_send_at ?? "",
    "Última resposta em": linha.last_hotel_reply_at ?? "",
  }));

  const planilha = XLSX.utils.json_to_sheet(linhas);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, planilha, "Auditoria");
  const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });

  return new NextResponse(buffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="auditoria-reservas-${new Date().toISOString().slice(0, 10)}.xlsx"`,
    },
  });
}
