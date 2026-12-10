// Helpers puros do exportador de histórico em PDF (M16) — mantidos fora de
// export-historico-pdf.ts (que é "use client"/DOM-bound com jsPDF e não é
// testado automaticamente, no mesmo padrão do export-pdf.ts anterior) para
// que a parte determinística tenha cobertura de teste.

/** Base64 em chunks — evita call-stack overflow de `String.fromCharCode(...bytes)` em arquivos grandes (fontes). */
export function arrayBufferParaBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const TAMANHO_CHUNK = 8192;
  let binario = "";
  for (let indice = 0; indice < bytes.length; indice += TAMANHO_CHUNK) {
    const chunk = bytes.subarray(indice, indice + TAMANHO_CHUNK);
    binario += String.fromCharCode(...chunk);
  }
  if (typeof btoa === "function") return btoa(binario);
  return Buffer.from(binario, "binary").toString("base64");
}

/** RF07.2: nome de arquivo que identifica a reserva sem confundi-la com outra de mesmo localizador. */
export function sanitizarNomeArquivo(valor: string): string {
  return valor
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function nomeArquivoHistorico(localizador: string, dataCheckin: string | null, reservaId: string): string {
  const checkin = dataCheckin ?? "sem-data";
  return `reconfirmacao-${sanitizarNomeArquivo(localizador)}-${sanitizarNomeArquivo(checkin)}-${sanitizarNomeArquivo(reservaId)}.pdf`;
}

const FORMATADOR_DATA_HORA_SP = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});

/** RF07.1: datas/horários de comunicações e da geração do documento, sempre em America/Sao_Paulo. */
export function formatarDataHoraSaoPaulo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return "—";
  return FORMATADOR_DATA_HORA_SP.format(data);
}

/** Datas de check-in/checkout são datas de hospedagem (YYYY-MM-DD) — nunca passam por fuso horário (RF07.1). */
export function formatarDataHospedagem(iso: string | null): string {
  if (!iso) return "—";
  const [ano, mes, dia] = iso.split("-");
  return ano && mes && dia ? `${dia}/${mes}/${ano}` : iso;
}
