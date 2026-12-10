import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/features/admin/require-admin";
import { esquemaDominios, esquemaId, respostaDeErroRpc } from "@/features/hotel-replies/leitura-admin";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

/** Domínios de resposta do broker (M15.1): só o administrador edita. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin();
  if (!guard.ok) {
    return NextResponse.json({ ok: false, erro: guard.erro }, { status: guard.status });
  }
  const { id } = await params;
  const corpo = esquemaDominios.safeParse(await request.json().catch(() => null));
  if (!esquemaId.safeParse(id).success || !corpo.success) {
    return NextResponse.json({ ok: false, erro: "Requisição inválida." }, { status: 400 });
  }

  const { data, error } = await createServiceRoleClient()
    .schema("reconfirmacao")
    .rpc("atualizar_dominios_broker", { p_broker_id: id, p_dominios: corpo.data.dominios, p_ator: guard.user.id });
  if (error) return respostaDeErroRpc(error);
  return NextResponse.json({ ok: true, dominios: data });
}
