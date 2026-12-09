// Espelho em TypeScript de `reconfirmacao.normalizar_texto` (migration
// 20261209130000). A fonte de verdade da assinatura, da deduplicação e da
// regra de legado é SEMPRE o SQL; esta função só existe para AGRUPAR as
// linhas da RoomingList em reservas antes de consultar o banco — e precisa
// agrupar exatamente como o SQL compara. Os vetores em
// `normalize-vectors.json` são verificados aqui (Vitest) e no Postgres
// (homologação), garantindo a equivalência.
//
// Passos (iguais ao SQL): NFKC → NFD → remove marcas U+0300–U+036F →
// maiúsculas só ASCII (o SQL usa collate "C") → colapsa espaços (mesma
// classe de caracteres do SQL) → trim. Vazio vira null.

const MARCAS_COMBINANTES = /[\u0300-\u036f]/g;
const ESPACOS = /[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+/g;

export function normalizarTexto(valor: string | null | undefined): string | null {
  if (valor === null || valor === undefined) return null;
  const semMarcas = valor.normalize("NFKC").normalize("NFD").replace(MARCAS_COMBINANTES, "");
  const maiusculasAscii = semMarcas.replace(/[a-z]+/g, (trecho) => trecho.toUpperCase());
  const resultado = maiusculasAscii.replace(ESPACOS, " ").replace(/^ +| +$/g, "");
  return resultado === "" ? null : resultado;
}
