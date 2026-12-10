import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getCurrentUserWithProfile } from "@/lib/supabase/profile";
import { LeituraPainel } from "./leitura-painel";

async function LeituraGuarded() {
  const { user, profile } = await getCurrentUserWithProfile();

  if (!user) {
    redirect("/login");
  }
  if (!profile || profile.role !== "admin" || !profile.active) {
    redirect("/dashboard");
  }

  return <LeituraPainel />;
}

export default function AdminLeituraPage() {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Carregando...</p>}>
        <LeituraGuarded />
      </Suspense>
    </main>
  );
}
