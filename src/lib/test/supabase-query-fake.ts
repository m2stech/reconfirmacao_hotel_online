// Fake mínimo do query builder do supabase-js para testes de unidade:
// grava filtros/ordem/range e, ao ser aguardado, devolve as linhas da
// "tabela" em memória com os filtros aplicados. Sem rede, sem banco real
// (PRD §7). Suporta só o subconjunto de operadores usado no projeto.
export type Linha = Record<string, unknown>;
export type Tabelas = Record<string, Linha[]>;

export function montarSupabaseQueryFake(tabelas: Tabelas) {
  const chamadasRange: { tabela: string; inicio: number; fim: number }[] = [];
  const consultas: { tabela: string }[] = [];

  function builder(tabela: string) {
    consultas.push({ tabela });
    const filtros: ((l: Linha) => boolean)[] = [];
    let range: [number, number] | null = null;
    let head = false;
    const ordens: { coluna: string; asc: boolean }[] = [];

    const b = {
      select(_cols?: string, opcoes?: { count?: string; head?: boolean }) {
        head = Boolean(opcoes?.head);
        return b;
      },
      eq(coluna: string, valor: unknown) {
        filtros.push((l) => l[coluna] === valor);
        return b;
      },
      neq(coluna: string, valor: unknown) {
        filtros.push((l) => l[coluna] !== valor);
        return b;
      },
      lte(coluna: string, valor: number) {
        filtros.push((l) => (l[coluna] as number) <= valor);
        return b;
      },
      in(coluna: string, valores: unknown[]) {
        filtros.push((l) => valores.includes(l[coluna]));
        return b;
      },
      not(coluna: string, operador: string, valor: unknown) {
        if (operador === "is") filtros.push((l) => l[coluna] !== null && l[coluna] !== undefined);
        if (operador === "in") {
          const ids = String(valor).replace(/^\(|\)$/g, "").split(",");
          filtros.push((l) => !ids.includes(String(l[coluna])));
        }
        return b;
      },
      order(coluna: string, opcoes?: { ascending?: boolean }) {
        ordens.push({ coluna, asc: opcoes?.ascending !== false });
        return b;
      },
      limit(n: number) {
        range = [0, n - 1];
        return b;
      },
      range(inicio: number, fim: number) {
        range = [inicio, fim];
        chamadasRange.push({ tabela, inicio, fim });
        return b;
      },
      then(resolve: (r: { data: Linha[] | null; count?: number; error: null }) => unknown) {
        let linhas = (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
        for (const { coluna, asc } of [...ordens].reverse()) {
          linhas = [...linhas].sort((a, c) => String(a[coluna]).localeCompare(String(c[coluna])) * (asc ? 1 : -1));
        }
        const total = linhas.length;
        if (range) linhas = linhas.slice(range[0], range[1] + 1);
        return Promise.resolve(head ? { data: null, count: total, error: null } : { data: linhas, error: null }).then(resolve);
      },
    };
    return b;
  }

  return {
    fake: { schema: () => ({ from: (t: string) => builder(t) }) } as never,
    chamadasRange,
    consultas,
  };
}
