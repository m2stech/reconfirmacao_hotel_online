import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { confirmarImportacao } from "@/features/reservations/import-confirm";
import { importacaoSuspensa, MENSAGEM_IMPORTACAO_SUSPENSA } from "@/features/reservations/import-pipeline";

// M15: a confirmação recebe O ARQUIVO (multipart) e reprocessa tudo no
// servidor pelo mesmo pipeline do preview — nunca confia em reservas em
// JSON vindas do navegador. Cada reserva nova é gravada pela RPC atômica
// `reconfirmacao.importar_reserva` (dedupe no banco, sob lock) e o e-mail só
// sai quando a RPC devolve `criada: true` — duplo clique, duas abas ou dois
// consultores resultam em uma única reserva e um único envio.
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

  let arquivo: FormDataEntryValue | null;
  try {
    arquivo = (await request.formData()).get("arquivo");
  } catch {
    arquivo = null;
  }
  if (!(arquivo instanceof File)) {
    return NextResponse.json({ ok: false, erro: "Nenhum arquivo enviado." }, { status: 400 });
  }

  const resultado = await confirmarImportacao(supabase, {
    buffer: Buffer.from(await arquivo.arrayBuffer()),
    arquivoNome: arquivo.name,
    userId: user.id,
  });

  if (!resultado.ok) {
    const { status, ...corpo } = resultado;
    return NextResponse.json(corpo, { status });
  }
  return NextResponse.json(resultado);
}
