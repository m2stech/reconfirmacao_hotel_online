import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { executarLeituraProducao } from "@/features/hotel-replies/mailbox-run";
import { respostaDaLeitura } from "@/features/hotel-replies/mailbox-route";

export const maxDuration = 60;

// Cooldown simples contra clique duplo (em memória da instância). A
// exclusividade real é o lease no banco: com outra leitura em andamento a
// rota responde 409 "leitura em andamento".
const COOLDOWN_MS = 30_000;
let ultimoDisparoEm = 0;

/**
 * Botão "Verificar respostas": o MESMO mecanismo do job (leitura
 * centralizada, M15.1), autenticado por sessão.
 */
export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, erro: "Não autenticado." }, { status: 401 });
  }

  const agora = Date.now();
  if (agora - ultimoDisparoEm < COOLDOWN_MS) {
    const restanteMs = COOLDOWN_MS - (agora - ultimoDisparoEm);
    return NextResponse.json(
      { ok: false, erro: `Aguarde ${Math.ceil(restanteMs / 1000)}s antes de verificar novamente.` },
      { status: 429 }
    );
  }
  ultimoDisparoEm = agora;

  const resultado = await executarLeituraProducao(createServiceRoleClient(), { origem: "manual" });
  return respostaDaLeitura(resultado);
}
