import { NextResponse } from "next/server";
import { requireAdmin } from "@/features/admin/require-admin";
import { carregarPainelLeitura } from "@/features/hotel-replies/leitura-admin";
import { createClient } from "@/lib/supabase/server";

export async function GET() {
  const guard = await requireAdmin();
  if (!guard.ok) {
    return NextResponse.json({ ok: false, erro: guard.erro }, { status: guard.status });
  }
  try {
    const painel = await carregarPainelLeitura(await createClient());
    return NextResponse.json({ ok: true, ...painel });
  } catch {
    return NextResponse.json({ ok: false, erro: "Falha ao carregar a leitura da caixa." }, { status: 500 });
  }
}
