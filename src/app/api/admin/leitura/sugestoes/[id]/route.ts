import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/features/admin/require-admin";
import { esquemaDecisaoSugestao, esquemaId, respostaDeErroRpc } from "@/features/hotel-replies/leitura-admin";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

/** Aprovar (inclui no cadastro do broker) ou descartar uma sugestão de domínio. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin();
  if (!guard.ok) {
    return NextResponse.json({ ok: false, erro: guard.erro }, { status: guard.status });
  }
  const { id } = await params;
  const corpo = esquemaDecisaoSugestao.safeParse(await request.json().catch(() => null));
  if (!esquemaId.safeParse(id).success || !corpo.success) {
    return NextResponse.json({ ok: false, erro: "Requisição inválida." }, { status: 400 });
  }

  const { error } = await createServiceRoleClient()
    .schema("reconfirmacao")
    .rpc("decidir_dominio_sugerido", { p_sugestao_id: id, p_decisao: corpo.data.decisao, p_ator: guard.user.id });
  if (error) return respostaDeErroRpc(error);
  return NextResponse.json({ ok: true });
}
