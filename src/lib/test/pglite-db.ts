// Banco de teste local (PGlite, Postgres em WASM) — reproduz o schema
// `reconfirmacao` aplicando o bootstrap mínimo do Supabase
// (`supabase/test/bootstrap.sql`) e TODAS as migrations do repositório, em
// ordem. Uso exclusivo de testes: nunca conecta a nenhum banco real.

import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const RAIZ = path.resolve(__dirname, "../../..");
const PASTA_MIGRATIONS = path.join(RAIZ, "supabase/migrations");
const BOOTSTRAP = path.join(RAIZ, "supabase/test/bootstrap.sql");

export type BancoDeTeste = PGlite;

export function listarMigrations(): string[] {
  return fs
    .readdirSync(PASTA_MIGRATIONS)
    .filter((nome) => nome.endsWith(".sql"))
    .sort();
}

/**
 * Cria um banco novo em memória com o bootstrap e as migrations aplicadas.
 * `ate` (nome de arquivo, exclusivo) permite montar o estado ANTES de uma
 * migration — base dos testes de antes/depois.
 */
export async function criarBancoDeTeste(opcoes: { ate?: string; extras?: string[] } = {}): Promise<BancoDeTeste> {
  const db = new PGlite();
  await db.exec(fs.readFileSync(BOOTSTRAP, "utf8"));
  for (const nome of listarMigrations()) {
    if (opcoes.ate && nome >= opcoes.ate) break;
    const sql = fs.readFileSync(path.join(PASTA_MIGRATIONS, nome), "utf8");
    try {
      await db.exec(sql);
    } catch (erro) {
      throw new Error(`Falha ao aplicar ${nome}: ${(erro as Error).message}`);
    }
  }
  for (const sql of opcoes.extras ?? []) await db.exec(sql);
  return db;
}

export async function aplicarMigration(db: BancoDeTeste, nome: string): Promise<void> {
  await db.exec(fs.readFileSync(path.join(PASTA_MIGRATIONS, nome), "utf8"));
}

export type Papel = "anon" | "authenticated" | "service_role";

/**
 * Executa `fn` numa transação com o papel e as claims do JWT simulados, como
 * o PostgREST faz (`set local role` + `request.jwt.claims`). A transação é
 * sempre desfeita quando `desfazer` é verdadeiro (padrão para testes de
 * contorno, que não devem deixar resíduo).
 */
export async function comoPapel<T>(
  db: BancoDeTeste,
  papel: Papel,
  fn: (tx: Pick<PGlite, "query" | "exec">) => Promise<T>,
  opcoes: { sub?: string; desfazer?: boolean } = {}
): Promise<T> {
  const claims = JSON.stringify({ role: papel, ...(opcoes.sub ? { sub: opcoes.sub } : {}) });
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    await tx.exec(`set local role ${papel}`);
    const resultado = await fn(tx);
    if (opcoes.desfazer ?? false) await tx.rollback();
    return resultado;
  }) as Promise<T>;
}

/** Cria usuário em auth.users + public.profiles (sintético). */
export async function criarUsuario(
  db: BancoDeTeste,
  dados: { id: string; role?: "consultant" | "admin"; active?: boolean }
): Promise<void> {
  await db.query("insert into auth.users (id, email) values ($1, $2)", [dados.id, `${dados.id}@teste.invalid`]);
  await db.query("insert into public.profiles (id, email, role, active) values ($1, $2, $3, $4)", [
    dados.id,
    `${dados.id}@teste.invalid`,
    dados.role ?? "consultant",
    dados.active ?? true,
  ]);
}
