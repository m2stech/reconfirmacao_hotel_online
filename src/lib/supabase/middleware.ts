import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// /api/jobs/* não usa sessão de usuário — é disparado pelo agendador externo
// (n8n) sem cookie algum, autenticado pelo próprio Route Handler via
// CRON_SECRET (src/lib/jobs/cron-auth.ts). Sem essa exceção, o middleware
// redirecionaria o disparo do job para /login antes de o Route Handler rodar.
const PUBLIC_PATHS = ["/login", "/esqueci-senha", "/redefinir-senha", "/auth/confirm", "/inativo", "/api/jobs"];

function isPublicPath(pathname: string) {
  return PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user && !isPublicPath(request.nextUrl.pathname)) {
    const redirectUrl = new URL("/login", request.url);
    redirectUrl.searchParams.set("redirectTo", request.nextUrl.pathname);
    return NextResponse.redirect(redirectUrl);
  }

  if (user) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("active, role")
      .eq("id", user.id)
      .single();

    // Codex (achado médio): fail-closed. `profile?.active === false` só
    // bloqueava quando a linha existia e active era explicitamente false —
    // se a consulta falhasse (erro de rede/RLS) ou o profile não existisse,
    // `profile` ficava `null`/`undefined`, `profile?.active` virava
    // `undefined`, e `undefined === false` é `false`: o middleware deixava
    // passar um usuário cujo status não pôde ser confirmado como ativo.
    // `!== true` trata qualquer caso que não seja explicitamente "ativo"
    // (inativo, profile ausente, consulta com erro) como não autorizado.
    if (profile?.active !== true && request.nextUrl.pathname !== "/inativo") {
      return NextResponse.redirect(new URL("/inativo", request.url));
    }

    if (request.nextUrl.pathname === "/login") {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }

    if (request.nextUrl.pathname.startsWith("/admin") && profile?.role !== "admin") {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
  }

  return response;
}
