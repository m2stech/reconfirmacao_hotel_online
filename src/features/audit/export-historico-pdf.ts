"use client";

// M16 — exportação completa do histórico de comunicações em PDF (PRD §9).
// Substitui a exportação individual de respostas (antigo
// hotel-replies/export-pdf.ts). Gerado 100% no navegador a partir dos dados
// já carregados pela tela de detalhamento — sem chamadas novas ao Graph,
// OpenAI ou Tavily, sem persistir o PDF em nenhum lugar.

import type { Acomodacao, EstadoAcomodacao } from "./acomodacoes";
import { descreverEstado, formatarData } from "./acomodacoes";
import type { EventoHistorico } from "./comunicacoes-historico";
import { arrayBufferParaBase64, formatarDataHoraSaoPaulo, nomeArquivoHistorico } from "./pdf-utils";

export type ReservaParaHistoricoPdf = {
  id: string;
  localizador: string;
  localizador_externo: string | null;
  fornecedor: string | null;
  agencia: string | null;
  data_checkin: string | null;
  data_checkout: string | null;
  status_manual: string | null;
  /** Categoria/regime da reserva legada (pré-M15, sem reservation_rooms) — mesmo fallback do diálogo de detalhe. */
  tipo_habitacao: string | null;
  regime_alimentar: string | null;
  hospedes: { nome: string }[];
  hotels: { nome: string } | null;
  reservation_rooms: Acomodacao[];
};

const COR_NAVY = "#122b45";
const COR_AZUL = "#008fbd";
const COR_LARANJA = "#f26522";
const COR_BORDA = "#d9e4eb";
const COR_MUTED = "#5c7180";
const COR_TEXTO = "#1a1a1a";
const COR_FALHA = "#b42318";

// Cor da barra lateral do evento — só reforço visual; a identificação real
// (RF09.3) é sempre o rótulo entre colchetes, legível em preto e branco.
const COR_POR_TIPO: Record<EventoHistorico["tipo"], string> = {
  envio_hotel: COR_AZUL,
  resposta_manual_hotel: COR_AZUL,
  cobranca: COR_LARANJA,
  resposta_hotel: COR_NAVY,
  resposta_broker: COR_MUTED,
  encaminhamento_broker: COR_MUTED,
  aviso_automatico: COR_BORDA,
  falha_entrega: COR_FALHA,
};

const TAG_POR_TIPO: Record<EventoHistorico["tipo"], string> = {
  envio_hotel: "[ENVIADO AO HOTEL]",
  resposta_manual_hotel: "[ENVIADO AO HOTEL]",
  cobranca: "[COBRANÇA]",
  resposta_hotel: "[RECEBIDO DO HOTEL]",
  resposta_broker: "[RECEBIDO DO BROKER]",
  encaminhamento_broker: "[ENCAMINHADO AO BROKER]",
  aviso_automatico: "[AVISO AUTOMÁTICO]",
  falha_entrega: "[FALHA DE ENTREGA]",
};

const ORIGEM_LABEL: Record<NonNullable<EventoHistorico["origemRegistrada"]>, string> = {
  hotel: "hotel",
  broker: "broker",
  indeterminada: "origem indeterminada",
  nao_registrada: "origem não registrada (registro anterior ao M14)",
};

const NOTA_TRANSPARENCIA =
  "Este documento apresenta o histórico de comunicações registrado pelo sistema de reconfirmação de hotéis até a data de sua geração. " +
  "Mensagens antigas não capturadas ainda podem estar pendentes de recuperação; comunicações realizadas diretamente pelo Outlook podem não estar " +
  "registradas; anexos e imagens originais podem não estar disponíveis; registros legados podem possuir metadados incompletos.";

async function carregarFonteDejaVu(): Promise<{ regular: string; bold: string } | null> {
  try {
    const [regularResp, boldResp] = await Promise.all([
      fetch("/fonts/DejaVuSans.ttf"),
      fetch("/fonts/DejaVuSans-Bold.ttf"),
    ]);
    if (!regularResp.ok || !boldResp.ok) return null;
    const [regularBuf, boldBuf] = await Promise.all([regularResp.arrayBuffer(), boldResp.arrayBuffer()]);
    return {
      regular: arrayBufferParaBase64(regularBuf),
      bold: arrayBufferParaBase64(boldBuf),
    };
  } catch {
    // Sem a fonte Unicode, o PDF ainda é gerado com a fonte padrão do jsPDF
    // (WinAnsi — cobre PT/ES/EN) em vez de falhar a exportação por completo.
    return null;
  }
}

export type DadosHistoricoPdf = {
  reserva: ReservaParaHistoricoPdf;
  estadoAcomodacoes: EstadoAcomodacao[] | null;
  statusAtual: string | null;
  eventos: EventoHistorico[];
  usuarioResponsavel: string;
};

/**
 * Monta o documento jsPDF em memória, sem salvar — separado de
 * `baixarHistoricoComoPdf` para permitir geração em contexto de teste/
 * homologação (ex. script Node para os 3 PDFs sintéticos do PRD §14.1),
 * onde `doc.save(...)` (que dispara download no navegador) não se aplica.
 */
export async function construirHistoricoPdf({
  reserva,
  estadoAcomodacoes,
  statusAtual,
  eventos,
  usuarioResponsavel,
}: DadosHistoricoPdf) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "pt", format: "a4" });

  const fontes = await carregarFonteDejaVu();
  let fonteBase = "helvetica";
  if (fontes) {
    doc.addFileToVFS("DejaVuSans.ttf", fontes.regular);
    doc.addFont("DejaVuSans.ttf", "DejaVuSans", "normal");
    doc.addFileToVFS("DejaVuSans-Bold.ttf", fontes.bold);
    doc.addFont("DejaVuSans-Bold.ttf", "DejaVuSans", "bold");
    fonteBase = "DejaVuSans";
  }
  doc.setFont(fonteBase, "normal");

  const margem = 48;
  const larguraPagina = doc.internal.pageSize.getWidth();
  const alturaPagina = doc.internal.pageSize.getHeight();
  const larguraUtil = larguraPagina - margem * 2;
  const alturaCabecalho = 54;
  const alturaRodape = 34;
  let y = alturaCabecalho + 24;

  function novaPagina() {
    doc.addPage();
    y = alturaCabecalho + 24;
  }

  function garantirEspaco(altura: number) {
    if (y + altura > alturaPagina - alturaRodape) novaPagina();
  }

  function titulo(texto: string, tamanho = 13) {
    garantirEspaco(tamanho + 10);
    doc.setFont(fonteBase, "bold");
    doc.setFontSize(tamanho);
    doc.setTextColor(COR_NAVY);
    doc.text(texto, margem, y);
    y += tamanho + 8;
  }

  function campo(rotulo: string, valor: string, larguraRotulo = 120) {
    doc.setFont(fonteBase, "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(COR_MUTED);
    const partesValor: string[] = doc.splitTextToSize(valor, larguraUtil - larguraRotulo);
    partesValor.forEach((parte, indice) => {
      garantirEspaco(13);
      if (indice === 0) doc.text(`${rotulo}:`, margem, y);
      doc.setFont(fonteBase, "normal");
      doc.setTextColor(COR_TEXTO);
      doc.text(parte, margem + larguraRotulo, y);
      y += 13;
    });
  }

  function linhaSeparadora() {
    garantirEspaco(10);
    doc.setDrawColor(COR_BORDA);
    doc.line(margem, y, margem + larguraUtil, y);
    y += 14;
  }

  // ---------------------------------------------------------------------
  // Identificação da reserva (RF02)
  // ---------------------------------------------------------------------
  titulo(`Histórico de reconfirmação — ${reserva.localizador}`, 15);
  campo("Hotel", reserva.hotels?.nome ?? "—");
  campo("Agência", reserva.agencia ?? "—");
  campo("Fornecedor/Broker", reserva.fornecedor ?? "—");
  campo(
    "Localizador externo",
    reserva.reservation_rooms.length > 0
      ? reserva.reservation_rooms.map((a) => a.localizador_externo ?? "—").join(", ")
      : reserva.localizador_externo ?? "—"
  );
  campo("Check-in / Check-out", `${formatarData(reserva.data_checkin)} a ${formatarData(reserva.data_checkout)}`);
  const statusTexto = reserva.status_manual
    ? `${statusAtual ?? reserva.status_manual} (definido manualmente)`
    : statusAtual ?? "—";
  campo("Situação atual", statusTexto);
  y += 6;

  // ---------------------------------------------------------------------
  // Acomodações e confirmações (RF03)
  // ---------------------------------------------------------------------
  titulo("Acomodações e confirmações");
  const acomodacoes =
    reserva.reservation_rooms.length > 0
      ? reserva.reservation_rooms
      : [
          {
            ordem: 1,
            localizador_externo: reserva.localizador_externo,
            categoria: reserva.tipo_habitacao,
            regime_alimentar: reserva.regime_alimentar,
            hospedes: reserva.hospedes,
            quantidade_habitacoes: null,
            legado: true,
          } as Acomodacao,
        ];
  for (const acomodacao of acomodacoes) {
    garantirEspaco(14);
    doc.setFont(fonteBase, "bold");
    doc.setFontSize(10);
    doc.setTextColor(COR_TEXTO);
    doc.text(`Acomodação ${acomodacao.ordem}`, margem, y);
    y += 13;
    campo("Categoria / regime", `${acomodacao.categoria ?? "—"} · ${acomodacao.regime_alimentar ?? "—"}`);
    campo(
      "Quartos",
      acomodacao.quantidade_habitacoes === null ? "não informado" : String(acomodacao.quantidade_habitacoes)
    );
    campo("Hóspedes", acomodacao.hospedes.map((h) => h.nome).join(", ") || "—");
    const estado = estadoAcomodacoes?.find((e) => e.acomodacao === acomodacao.ordem);
    campo("Confirmação", descreverEstado(estado));
    y += 6;
  }
  if (eventos.length === 0) {
    campo("Observação", "Não há comunicações registradas pelo sistema para esta reserva.");
  }

  // ---------------------------------------------------------------------
  // Histórico de comunicações (RF04-RF05)
  // ---------------------------------------------------------------------
  linhaSeparadora();
  titulo("Histórico de comunicações");

  for (const evento of eventos) {
    garantirEspaco(40);
    const corBarra = COR_POR_TIPO[evento.tipo];
    const yInicioBloco = y;

    doc.setFont(fonteBase, "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(COR_TEXTO);
    const cabecalho = `${evento.sequencial}. ${TAG_POR_TIPO[evento.tipo]} ${evento.rotulo}`;
    doc.text(cabecalho, margem + 8, y);
    y += 12;

    doc.setFont(fonteBase, "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(COR_MUTED);
    const dataTexto = formatarDataHoraSaoPaulo(evento.dataHoraIso);
    const metaLinhas = [
      `${dataTexto} · De: ${evento.remetente} · Para: ${evento.destinatario}`,
      evento.assunto ? `Assunto: ${evento.assunto}` : null,
      evento.origemRegistrada ? `Origem registrada: ${ORIGEM_LABEL[evento.origemRegistrada]}` : null,
      !evento.entregue ? `NÃO ENTREGUE — ${evento.detalheFalha ?? "falha no envio"}` : null,
      evento.referenciaCitacaoSequencial
        ? `(Conteúdo idêntico ao da comunicação nº ${evento.referenciaCitacaoSequencial}, já exibida acima.)`
        : null,
    ].filter((linha): linha is string => Boolean(linha));
    for (const linha of metaLinhas) {
      garantirEspaco(11);
      if (linha.startsWith("NÃO ENTREGUE")) doc.setTextColor(COR_FALHA);
      doc.text(doc.splitTextToSize(linha, larguraUtil - 16), margem + 16, y);
      const numeroLinhasEscritas = doc.splitTextToSize(linha, larguraUtil - 16).length;
      y += 10 * numeroLinhasEscritas + 1;
      doc.setTextColor(COR_MUTED);
    }

    const conteudo = evento.conteudo.trim();
    if (conteudo.length > 0) {
      doc.setFont(fonteBase, "normal");
      doc.setFontSize(9);
      doc.setTextColor(COR_TEXTO);
      y += 3;
      for (const paragrafo of conteudo.split("\n")) {
        if (paragrafo.length === 0) {
          garantirEspaco(8);
          y += 8;
          continue;
        }
        const linhasParagrafo: string[] = doc.splitTextToSize(paragrafo, larguraUtil - 16);
        for (const linha of linhasParagrafo) {
          garantirEspaco(12);
          doc.text(linha, margem + 16, y);
          y += 12;
        }
      }
    }

    // Barra lateral discreta do tipo de evento (reforço visual, não único identificador).
    doc.setFillColor(corBarra);
    doc.rect(margem, yInicioBloco - 9, 3, y - yInicioBloco + 4, "F");

    y += 10;
  }

  if (eventos.length > 0) {
    linhaSeparadora();
  }
  doc.setFont(fonteBase, "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(COR_MUTED);
  const notaLinhas: string[] = doc.splitTextToSize(NOTA_TRANSPARENCIA, larguraUtil);
  for (const linha of notaLinhas) {
    garantirEspaco(10);
    doc.text(linha, margem, y);
    y += 10;
  }

  // ---------------------------------------------------------------------
  // Cabeçalho e rodapé em todas as páginas (RF06.2/9.4)
  // ---------------------------------------------------------------------
  const totalPaginas = doc.getNumberOfPages();
  const geradoEm = formatarDataHoraSaoPaulo(new Date().toISOString());
  for (let pagina = 1; pagina <= totalPaginas; pagina++) {
    doc.setPage(pagina);

    doc.setFillColor(COR_NAVY);
    doc.rect(0, 0, larguraPagina, alturaCabecalho, "F");
    doc.setFont(fonteBase, "bold");
    doc.setFontSize(12);
    doc.setTextColor("#ffffff");
    doc.text("SNOW OPERADORA", margem, 24);
    doc.setFont(fonteBase, "normal");
    doc.setFontSize(9);
    doc.text(`Histórico de reconfirmação de hospedagem · Localizador ${reserva.localizador}`, margem, 40);

    doc.setDrawColor(COR_BORDA);
    doc.line(margem, alturaPagina - alturaRodape, larguraPagina - margem, alturaPagina - alturaRodape);
    doc.setFont(fonteBase, "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(COR_MUTED);
    doc.text(`Gerado em ${geradoEm} · Exportado por ${usuarioResponsavel}`, margem, alturaPagina - alturaRodape + 14);
    doc.text(`Página ${pagina} de ${totalPaginas}`, larguraPagina - margem, alturaPagina - alturaRodape + 14, {
      align: "right",
    });
  }

  return doc;
}

export async function baixarHistoricoComoPdf(dados: DadosHistoricoPdf) {
  const doc = await construirHistoricoPdf(dados);
  doc.save(nomeArquivoHistorico(dados.reserva.localizador, dados.reserva.data_checkin, dados.reserva.id));
}
