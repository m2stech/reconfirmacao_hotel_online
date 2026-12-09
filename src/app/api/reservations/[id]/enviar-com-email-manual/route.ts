import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { reservaParaEnvio } from "@/features/email-sends/dto";
import { enviarReconfirmacaoInicial } from "@/features/email-sends/send";
import { carregarReserva } from "@/features/reservations/load";
import { statusHttpDeFalhaDeEnvio } from "@/features/hotels/contact-eligibility";

const bodySchema = z.object({
  email: z.string().trim().email(),
});

// Usado quando o Tavily não encontrou e-mail de contato do hotel na
// importação (status EMAIL_NAO_ENCONTRADO — ver migration
// 20261026130000). O consultor insere o e-mail manualmente aqui; ele entra
// em hotel_emails já como 'confirmado' (humano validou na hora, mesmo nível
// de confiança de uma confirmação em /hoteis) e o envio inicial é disparado
// imediatamente, sem exigir um segundo passo em outra tela.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, erro: "Não autenticado." }, { status: 401 });
  }

  const payload = bodySchema.safeParse(await request.json());
  if (!payload.success) {
    return NextResponse.json({ ok: false, erro: "E-mail inválido." }, { status: 400 });
  }
  const email = payload.data.email;

  let reserva;
  try {
    reserva = await carregarReserva(supabase, id);
  } catch {
    reserva = null;
  }
  if (!reserva) {
    return NextResponse.json({ ok: false, erro: "Reserva não encontrada." }, { status: 404 });
  }
  const hotel = reserva.hotelNome ? { nome: reserva.hotelNome, pais: reserva.hotelPais } : null;
  if (!reserva.hotelId || !hotel) {
    return NextResponse.json({ ok: false, erro: "Reserva sem hotel vinculado." }, { status: 400 });
  }

  // Guarda contra duplo-clique / retry de rede: sem isso, uma segunda
  // chamada desta rota para a mesma reserva dispararia um segundo e-mail
  // real de reconfirmação ao hotel — email_sends não tem constraint de
  // banco que impeça duas linhas reconfirmacao_inicial para a mesma
  // reserva (achado do supabase-rls-reviewer, 2026-10-26).
  const { count: enviosExistentes } = await supabase
    .schema("reconfirmacao")
    .from("email_sends")
    .select("id", { count: "exact", head: true })
    .eq("reservation_id", reserva.id)
    .eq("tipo", "reconfirmacao_inicial");

  if ((enviosExistentes ?? 0) > 0) {
    return NextResponse.json(
      { ok: false, erro: "Esta reserva já teve um envio de reconfirmação inicial — use reenviar em vez de enviar de novo." },
      { status: 409 }
    );
  }

  const { error: erroEmail } = await supabase
    .schema("reconfirmacao")
    .from("hotel_emails")
    .insert({
      hotel_id: reserva.hotelId,
      email,
      fonte: "manual",
      confiabilidade: "confirmado",
    });

  // unique(hotel_id, email) pode falhar em corrida (dois consultores
  // confirmando o mesmo hotel) ou duplo-clique — não é uma falha real,
  // o e-mail já está confirmado no banco, então segue para o envio.
  // Exceção (M14 RF02): se o endereço já existe como `obsoleto`, o insert
  // falha pelo mesmo motivo mas o e-mail continua obsoleto — o chokepoint
  // de `send.ts` recusa o envio antes do Graph (409 abaixo). Reativar um
  // obsoleto só pelo fluxo explícito "Corrigir e-mail e país".
  const erroEhDuplicataDeEmail = erroEmail?.code === "23505";
  if (erroEmail && !erroEhDuplicataDeEmail) {
    return NextResponse.json({ ok: false, erro: "Falha ao salvar e-mail do hotel." }, { status: 500 });
  }

  const resultado = await enviarReconfirmacaoInicial(
    supabase,
    reservaParaEnvio(reserva, { nome: hotel.nome, pais: hotel.pais }, email),
    user.id
  );

  if (!resultado.sucesso) {
    return NextResponse.json({ ok: false, erro: resultado.erro }, { status: statusHttpDeFalhaDeEnvio(resultado) });
  }

  return NextResponse.json({ ok: true, emailSendId: resultado.emailSendId });
}
