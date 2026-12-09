import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  importacaoSuspensa,
  MENSAGEM_IMPORTACAO_SUSPENSA,
  prepararImportacao,
} from "@/features/reservations/import-pipeline";

// M15: preview e confirmação passam pela MESMA função (`prepararImportacao`):
// parse por linha → hotel → agrupamento (Agência + Hotel + Localizador +
// Check-in + Check-out + Fornecedor) → classificação no banco
// (`reconfirmacao.classificar_reservas`, fonte única de assinatura, dedupe e
// regra de legado). Nada aqui é gravado.
export async function POST(request: NextRequest) {
  if (importacaoSuspensa()) {
    return NextResponse.json({ ok: false, erro: MENSAGEM_IMPORTACAO_SUSPENSA }, { status: 503 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, erro: "Não autenticado." }, { status: 401 });
  }

  const formData = await request.formData();
  const arquivo = formData.get("arquivo");
  if (!(arquivo instanceof File)) {
    return NextResponse.json({ ok: false, erro: "Nenhum arquivo enviado." }, { status: 400 });
  }

  const preparacao = await prepararImportacao(supabase, Buffer.from(await arquivo.arrayBuffer()));
  if (!preparacao.ok) {
    const { status, ...corpo } = preparacao;
    return NextResponse.json(corpo, { status });
  }

  return NextResponse.json({
    ok: true,
    arquivoNome: arquivo.name,
    avisosGerais: preparacao.avisosGerais,
    reservas: preparacao.grupos,
  });
}
