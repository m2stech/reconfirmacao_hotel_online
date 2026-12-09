// Lê todas as páginas de uma consulta PostgREST. O projeto tem
// `max_rows = 1000`: acima disso o PostgREST corta o resultado SEM erro, o
// que em listas "de tudo" (índice de envios, mensagens já registradas)
// faria registros sumirem em silêncio. A consulta deve ter ordenação total
// (ex. por `id`) para que as páginas não se sobreponham.
export const TAMANHO_PAGINA_PADRAO = 1000;

type Pagina<T> = PromiseLike<{ data: T[] | null; error: unknown }>;

export async function lerTodasAsPaginas<T>(
  consultar: (inicio: number, fim: number) => Pagina<T>,
  tamanhoPagina = TAMANHO_PAGINA_PADRAO
): Promise<T[]> {
  const resultado: T[] = [];
  for (let inicio = 0; ; inicio += tamanhoPagina) {
    const { data, error } = await consultar(inicio, inicio + tamanhoPagina - 1);
    if (error) throw error;
    resultado.push(...(data ?? []));
    if (!data || data.length < tamanhoPagina) return resultado;
  }
}
