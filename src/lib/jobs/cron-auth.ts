import "server-only";

// Autenticação dos jobs: o agendador externo (n8n) chama a rota com
// `Authorization: Bearer <CRON_SECRET>`. Sem isso, qualquer rota de job
// ficaria acessível publicamente sem nenhuma autenticação de sessão (não há
// usuário logado num disparo de job).

import type { NextRequest } from "next/server";

export function requisicaoAutenticadaComoCron(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;

  const cabecalho = request.headers.get("authorization");
  return cabecalho === `Bearer ${secret}`;
}
