import { NextResponse, type NextRequest } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { requisicaoAutenticadaComoCron } from "@/lib/jobs/cron-auth";
import { executarLeituraProducao } from "@/features/hotel-replies/mailbox-run";
import { respostaDaLeitura } from "@/features/hotel-replies/mailbox-route";

export const maxDuration = 60;

/**
 * Leitura centralizada da caixa (M15.1) — disparada pelo agendador externo
 * (a cada 15 min) e pelo Vercel Cron. Execução curta e idempotente: lease
 * com token impede execuções simultâneas; o cursor persistido no banco
 * garante a continuidade entre disparos (nada em memória).
 */
export async function GET(request: NextRequest) {
  if (!requisicaoAutenticadaComoCron(request)) {
    return NextResponse.json({ ok: false, erro: "Não autorizado." }, { status: 401 });
  }
  const resultado = await executarLeituraProducao(createServiceRoleClient(), { origem: "cron" });
  return respostaDaLeitura(resultado);
}
