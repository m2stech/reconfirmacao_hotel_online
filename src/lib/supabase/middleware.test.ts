import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Codex (achado médio): o middleware tratava "status não confirmado" (profile
// ausente ou consulta com erro, profile = null/undefined) como ativo — só
// bloqueava quando `active` era EXPLICITAMENTE `false`. O fix troca
// `profile?.active === false` por `profile?.active !== true` (fail-closed).
type PerfilMock = { active: boolean; role: string } | null;

function montarSupabaseMock(perfil: PerfilMock, usuario: { id: string } | null) {
  return {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: usuario } }) },
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({ data: perfil }),
        }),
      }),
    }),
  };
}

describe("updateSession — fallback de perfil inativo (Codex, achado médio)", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fake.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fake-anon-key";
  });

  async function rodar(perfil: PerfilMock, pathname = "/dashboard") {
    const supabaseMock = montarSupabaseMock(perfil, { id: "u1" });
    vi.doMock("@supabase/ssr", () => ({ createServerClient: () => supabaseMock }));
    const { updateSession } = await import("./middleware");
    const request = new NextRequest(new URL(pathname, "https://app.exemplo.test"));
    return updateSession(request);
  }

  it("profile com active=false: redireciona para /inativo (comportamento preexistente)", async () => {
    const resposta = await rodar({ active: false, role: "consultant" });
    expect(resposta.status).toBe(307);
    expect(resposta.headers.get("location")).toContain("/inativo");
  });

  it("profile ausente (consulta falhou/sem linha, data=null): NÃO deixa passar — redireciona para /inativo", async () => {
    const resposta = await rodar(null);
    expect(resposta.status).toBe(307);
    expect(resposta.headers.get("location")).toContain("/inativo");
  });

  it("profile com active=true: deixa passar normalmente", async () => {
    const resposta = await rodar({ active: true, role: "consultant" });
    expect(resposta.status).not.toBe(307);
  });
});
