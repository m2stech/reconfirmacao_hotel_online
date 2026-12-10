// Script manual de homologação visual do M16 (PRD §14.1) — gera os 3 PDFs
// sintéticos para validação visual antes do deploy. NÃO faz parte do build
// nem da suíte de testes; roda só sob demanda via `vite-node`. Dados 100%
// fictícios (PRD §7: nenhum efeito colateral real).
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { construirHistoricoPdf, type ReservaParaHistoricoPdf } from "../src/features/audit/export-historico-pdf";
import { montarHistoricoComunicacoes, type EnvioEmailHistorico, type EnvioBrokerHistorico } from "../src/features/audit/comunicacoes-historico";
import type { EstadoAcomodacao } from "../src/features/audit/acomodacoes";

// Mock de fetch só para os caminhos estáticos de fonte (`public/fonts/...`),
// que em produção são servidos pelo Next.js e aqui são lidos direto do disco.
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("/fonts/")) {
    const caminho = path.join(process.cwd(), "public", url);
    const bytes = await readFile(caminho);
    return {
      ok: true,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    } as Response;
  }
  return originalFetch(input, init);
}) as typeof fetch;

const SAIDA_DIR = path.join(process.cwd(), "scripts", "__saida-homologacao-m16__");

async function salvar(nomeArquivo: string, doc: Awaited<ReturnType<typeof construirHistoricoPdf>>) {
  await mkdir(SAIDA_DIR, { recursive: true });
  const arrayBuffer = doc.output("arraybuffer") as ArrayBuffer;
  await writeFile(path.join(SAIDA_DIR, nomeArquivo), Buffer.from(arrayBuffer));
  console.log(`Gerado: ${path.join(SAIDA_DIR, nomeArquivo)}`);
}

// ---------------------------------------------------------------------------
// Cenário 1 — reserva simples, confirmada, uma acomodação, sem broker.
// ---------------------------------------------------------------------------
async function cenario1() {
  const reserva: ReservaParaHistoricoPdf = {
    id: "00000000-0000-0000-0000-000000000001",
    localizador: "SNOW-0001",
    localizador_externo: "EXT-100",
    fornecedor: null,
    agencia: "Agência Fictícia Viagens",
    data_checkin: "2027-02-10",
    data_checkout: "2027-02-15",
    status_manual: null,
    tipo_habitacao: null,
    regime_alimentar: null,
    hospedes: [{ nome: "Hóspede Fictício Um" }],
    hotels: { nome: "Hotel Fictício Praia" },
    reservation_rooms: [
      {
        ordem: 1,
        localizador_externo: "EXT-100",
        categoria: "Standard",
        regime_alimentar: "Café da manhã",
        hospedes: [{ nome: "Hóspede Fictício Um" }],
        quantidade_habitacoes: 1,
        legado: false,
      },
    ],
  };
  const estadoAcomodacoes: EstadoAcomodacao[] = [
    { acomodacao: 1, quantidade: 1, quartos_confirmados: 1, numeros_confirmacao: ["11111"], situacao: "CONFIRMADA" },
  ];
  const envios: EnvioEmailHistorico[] = [
    {
      id: "e1",
      tipo: "reconfirmacao_inicial",
      status: "enviado",
      destinatario: "reservas@hotelficticiopraia.invalid",
      assunto: "Reconfirmação - Hotel Fictício Praia - Checkin: 10/02/2027",
      corpo_html:
        "<p>Prezados,</p><p>Gostaríamos de confirmar a reserva do hóspede Hóspede Fictício Um, de 10/02/2027 a 15/02/2027, apartamento Standard, café da manhã.</p><p>Poderiam nos informar o HCN?</p>",
      created_at: "2027-01-20T13:00:00.000Z",
      hotel_replies: [
        {
          id: "r1",
          recebido_em: "2027-01-21T09:30:00.000Z",
          corpo_texto:
            "Boa tarde, confirmamos a reserva sem alterações. HCN: 11111. Regime de café da manhã confirmado para todos os hóspedes. Atenciosamente, Reservas Hotel Fictício Praia.",
          origem: "hotel",
          remetente_email: "reservas@hotelficticiopraia.invalid",
          remetente_nome: "Reservas Hotel Fictício Praia",
          assunto: "RE: Reconfirmação - Hotel Fictício Praia - Checkin: 10/02/2027",
        },
      ],
    },
  ];
  const eventos = montarHistoricoComunicacoes(envios, []);
  const doc = await construirHistoricoPdf({
    reserva,
    estadoAcomodacoes,
    statusAtual: "CONFIRMADA",
    eventos,
    usuarioResponsavel: "consultor.ficticio@m2stech.tur.br",
  });
  await salvar("1-reserva-simples-confirmada.pdf", doc);
}

// ---------------------------------------------------------------------------
// Cenário 2 — múltiplas acomodações, confirmação parcial.
// ---------------------------------------------------------------------------
async function cenario2() {
  const reserva: ReservaParaHistoricoPdf = {
    id: "00000000-0000-0000-0000-000000000002",
    localizador: "SNOW-0002",
    localizador_externo: null,
    fornecedor: "Broker Fictício Turismo",
    agencia: "Agência Fictícia Viagens",
    data_checkin: "2027-03-05",
    data_checkout: "2027-03-10",
    status_manual: "REVISAR_DIVERGENCIA",
    tipo_habitacao: null,
    regime_alimentar: null,
    hospedes: [],
    hotels: { nome: "Hotel Fictício Montanha" },
    reservation_rooms: [
      {
        ordem: 1,
        localizador_externo: "EXT-201",
        categoria: "Superior",
        regime_alimentar: "Café da manhã",
        hospedes: [{ nome: "Hóspede Fictício A" }, { nome: "Hóspede Fictício B" }],
        quantidade_habitacoes: 2,
        legado: false,
      },
      {
        ordem: 2,
        localizador_externo: "EXT-202",
        categoria: "Standard",
        regime_alimentar: "Meia pensão",
        hospedes: [{ nome: "Hóspede Fictício C" }],
        quantidade_habitacoes: 1,
        legado: false,
      },
    ],
  };
  const estadoAcomodacoes: EstadoAcomodacao[] = [
    { acomodacao: 1, quantidade: 2, quartos_confirmados: 1, numeros_confirmacao: ["22201"], situacao: "PARCIAL" },
    { acomodacao: 2, quantidade: 1, quartos_confirmados: 0, numeros_confirmacao: [], situacao: "PENDENTE" },
  ];
  const envios: EnvioEmailHistorico[] = [
    {
      id: "e1",
      tipo: "reconfirmacao_inicial",
      status: "enviado",
      destinatario: "reservas@hotelficticiomontanha.invalid",
      assunto: "Reconfirmação - Hotel Fictício Montanha - Checkin: 05/03/2027",
      corpo_html: "<p>Prezados, solicitamos a reconfirmação das duas acomodações da reserva em anexo.</p>",
      created_at: "2027-02-10T13:00:00.000Z",
      hotel_replies: [
        {
          id: "r1",
          recebido_em: "2027-02-12T09:00:00.000Z",
          corpo_texto:
            "Confirmamos apenas 1 dos 2 quartos da acomodação Superior (HCN 22201). A acomodação Standard ainda está pendente de disponibilidade — retornaremos em breve.",
          origem: "hotel",
          remetente_email: "reservas@hotelficticiomontanha.invalid",
          remetente_nome: "Reservas Hotel Fictício Montanha",
          assunto: "RE: Reconfirmação - Hotel Fictício Montanha - Checkin: 05/03/2027",
        },
      ],
    },
    {
      id: "e2",
      tipo: "cobranca",
      status: "enviado",
      destinatario: "reservas@hotelficticiomontanha.invalid",
      assunto: "Cobrança - Reconfirmação - Hotel Fictício Montanha - Checkin: 05/03/2027",
      corpo_html:
        "<p>Prezados, ainda aguardamos retorno sobre a acomodação Standard pendente.</p><p>Prezados, solicitamos a reconfirmação das duas acomodações da reserva em anexo.</p>",
      created_at: "2027-02-20T10:00:00.000Z",
      hotel_replies: [],
    },
  ];
  const eventos = montarHistoricoComunicacoes(envios, []);
  const doc = await construirHistoricoPdf({
    reserva,
    estadoAcomodacoes,
    statusAtual: "REVISAR_DIVERGENCIA",
    eventos,
    usuarioResponsavel: "consultor.ficticio@m2stech.tur.br",
  });
  await salvar("2-multiplas-acomodacoes-confirmacao-parcial.pdf", doc);
}

// ---------------------------------------------------------------------------
// Cenário 3 — histórico extenso: hotel, Snow e broker, incluindo falha de
// entrega, aviso automático, reenvio, cobrança e encaminhamento ao broker.
// ---------------------------------------------------------------------------
async function cenario3() {
  const reserva: ReservaParaHistoricoPdf = {
    id: "00000000-0000-0000-0000-000000000003",
    localizador: "SNOW-0003",
    localizador_externo: "EXT-300",
    fornecedor: "Broker Fictício Global",
    agencia: "Agência Fictícia Viagens",
    data_checkin: "2027-04-01",
    data_checkout: "2027-04-08",
    status_manual: null,
    tipo_habitacao: null,
    regime_alimentar: null,
    hospedes: [{ nome: "Hóspede Fictício Extenso" }],
    hotels: { nome: "Hotel Fictício Cidade" },
    reservation_rooms: [
      {
        ordem: 1,
        localizador_externo: "EXT-300",
        categoria: "Luxo",
        regime_alimentar: "Pensão completa",
        hospedes: [{ nome: "Hóspede Fictício Extenso" }],
        quantidade_habitacoes: 1,
        legado: false,
      },
    ],
  };
  const estadoAcomodacoes: EstadoAcomodacao[] = [
    { acomodacao: 1, quantidade: 1, quartos_confirmados: 1, numeros_confirmacao: ["33301"], situacao: "CONFIRMADA" },
  ];
  const corpoOriginal =
    "Prezados, solicitamos a reconfirmação desta reserva de luxo com pensão completa, aguardamos retorno com o HCN e status de pagamento.";
  const envios: EnvioEmailHistorico[] = [
    {
      id: "e1",
      tipo: "reconfirmacao_inicial",
      status: "erro",
      destinatario: "reservas-antigo@hotelficticiocidade.invalid",
      assunto: "Reconfirmação - Hotel Fictício Cidade - Checkin: 01/04/2027",
      corpo_html: `<p>${corpoOriginal}</p>`,
      created_at: "2027-03-01T10:00:00.000Z",
      erro_detalhe: "Endereço de e-mail inexistente (bounce 550 5.1.1).",
      hotel_replies: [
        {
          id: "r-bounce",
          recebido_em: "2027-03-01T10:05:00.000Z",
          corpo_texto: "Mailbox does not exist: reservas-antigo@hotelficticiocidade.invalid",
          metodo_interpretacao: "falha_entrega",
        },
      ],
    },
    {
      id: "e2",
      tipo: "reenvio",
      status: "enviado",
      destinatario: "reservas@hotelficticiocidade.invalid",
      assunto: "Reconfirmação - Hotel Fictício Cidade - Checkin: 01/04/2027",
      corpo_html: `<p>${corpoOriginal}</p>`,
      created_at: "2027-03-02T10:00:00.000Z",
      hotel_replies: [
        {
          id: "r-aviso",
          recebido_em: "2027-03-02T10:10:00.000Z",
          corpo_texto: "Sua mensagem foi recebida e será respondida em até 48 horas. Este é um aviso automático.",
          metodo_interpretacao: "aviso_automatico",
        },
        {
          id: "r-hotel-1",
          recebido_em: "2027-03-04T14:00:00.000Z",
          corpo_texto:
            "Confirmamos a reserva de luxo com pensão completa. HCN: 33301. Pagamento já processado integralmente pelo broker.",
          origem: "hotel",
          remetente_email: "reservas@hotelficticiocidade.invalid",
          remetente_nome: "Reservas Hotel Fictício Cidade",
          assunto: "RE: Reconfirmação - Hotel Fictício Cidade - Checkin: 01/04/2027",
        },
      ],
    },
    {
      id: "e3",
      tipo: "cobranca",
      status: "enviado",
      destinatario: "reservas@hotelficticiocidade.invalid",
      assunto: "Cobrança - Reconfirmação - Hotel Fictício Cidade - Checkin: 01/04/2027",
      corpo_html: `<p>Reiteramos nosso pedido:</p><p>${corpoOriginal}</p>`,
      created_at: "2027-03-03T10:00:00.000Z",
      hotel_replies: [],
    },
    {
      id: "e4",
      tipo: "resposta_manual",
      status: "enviado",
      destinatario: "reservas@hotelficticiocidade.invalid",
      assunto: "RE: Reconfirmação - Hotel Fictício Cidade - Checkin: 01/04/2027",
      corpo_html: "<p>Muito obrigado pela confirmação e pela atenção!</p>",
      created_at: "2027-03-05T09:00:00.000Z",
      hotel_replies: [
        {
          id: "r-broker",
          recebido_em: "2027-03-06T11:00:00.000Z",
          corpo_texto: "Confirmamos que o pagamento ao hotel foi processado integralmente de nossa parte. Qualquer dúvida, estamos à disposição.",
          origem: "broker",
          remetente_email: "atendimento@brokerficticioglobal.invalid",
          remetente_nome: "Atendimento Broker Fictício Global",
          assunto: "RE: Cópia - Reconfirmação - Hotel Fictício Cidade - Checkin: 01/04/2027",
        },
      ],
    },
  ];
  const enviosBroker: EnvioBrokerHistorico[] = [
    {
      id: "eb1",
      status: "enviado",
      destinatario: "atendimento@brokerficticioglobal.invalid",
      assunto: "Cópia - Reconfirmação - Hotel Fictício Cidade - Checkin: 01/04/2027",
      corpo_html: `<p>${corpoOriginal}</p>`,
      created_at: "2027-03-04T15:00:00.000Z",
    },
  ];
  const eventos = montarHistoricoComunicacoes(envios, enviosBroker);
  const doc = await construirHistoricoPdf({
    reserva,
    estadoAcomodacoes,
    statusAtual: "CONFIRMADA",
    eventos,
    usuarioResponsavel: "consultor.ficticio@m2stech.tur.br",
  });
  await salvar("3-historico-extenso-hotel-snow-broker.pdf", doc);
}

async function main() {
  await cenario1();
  await cenario2();
  await cenario3();
}

main().catch((erro) => {
  console.error(erro);
  process.exit(1);
});
