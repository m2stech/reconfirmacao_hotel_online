// Tipos e funções de exibição de acomodações/confirmações compartilhados
// entre o diálogo de detalhe (reservation-detail-dialog.tsx) e a exportação
// completa em PDF (M16) — nunca recalcula o estado, só formata o que a API
// de auditoria já consolidou.

export type Hospede = { nome: string };

export type Acomodacao = {
  ordem: number;
  localizador_externo: string | null;
  categoria: string | null;
  regime_alimentar: string | null;
  hospedes: Hospede[];
  /** null = quantidade de quartos desconhecida (reserva anterior ao M15). */
  quantidade_habitacoes: number | null;
  legado: boolean;
};

export type EstadoAcomodacao = {
  acomodacao: number;
  quantidade: number | null;
  quartos_confirmados: number;
  numeros_confirmacao: string[];
  situacao: "CONFIRMADA" | "PARCIAL" | "PENDENTE" | "RECUSADA";
};

export function formatarData(iso: string | null): string {
  if (!iso) return "—";
  const [ano, mes, dia] = iso.split("-");
  return ano && mes && dia ? `${dia}/${mes}/${ano}` : iso;
}

export function descreverEstado(estado: EstadoAcomodacao | undefined): string {
  if (!estado) return "Sem confirmação registrada";
  const numeros = estado.numeros_confirmacao.length > 0 ? ` · HCN ${estado.numeros_confirmacao.join(", ")}` : "";
  if (estado.situacao === "RECUSADA") return "Não confirmada pelo hotel";
  if (estado.situacao === "PENDENTE") return `Sem confirmação${numeros}`;
  if (estado.quantidade !== null && estado.quantidade > 1) {
    return `${estado.quartos_confirmados} de ${estado.quantidade} quartos confirmados${numeros}`;
  }
  return `Confirmada${numeros}`;
}
