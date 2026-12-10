"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type Broker = { id: string; nome: string; email: string | null; dominios_resposta: string[] };
type Sugestao = {
  id: string;
  broker_id: string;
  dominio: string;
  criterio: string;
  ocorrencias: number;
  created_at: string;
  brokers: { nome: string } | null;
};
type Falha = {
  id: string;
  recebido_em: string | null;
  tentativas: number;
  ultimo_erro: string | null;
  etapa: string | null;
  situacao: "pendente" | "esgotada";
  ultima_tentativa_em: string | null;
  reprocessar_solicitado_em: string | null;
  reprocessavel: boolean;
  reservations: { localizador: string } | null;
};
type Execucao = {
  id: string;
  modo: string;
  origem: string | null;
  iniciada_em: string;
  cursor_final: string | null;
  metricas: Record<string, unknown> | null;
};

function dataHora(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString("pt-BR") : "—";
}

function numero(metricas: Record<string, unknown> | null, chave: string): number {
  const v = metricas?.[chave];
  return typeof v === "number" ? v : 0;
}

async function enviar(url: string, method: "POST" | "PATCH", corpo: unknown): Promise<boolean> {
  const resposta = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
  const dados = await resposta.json().catch(() => ({ ok: false }));
  if (!dados.ok) {
    toast.error(dados.erro ?? "Falha ao registrar.");
    return false;
  }
  return true;
}

export function LeituraPainel() {
  const [carregando, setCarregando] = useState(true);
  const [brokers, setBrokers] = useState<Broker[]>([]);
  const [sugestoes, setSugestoes] = useState<Sugestao[]>([]);
  const [falhas, setFalhas] = useState<Falha[]>([]);
  const [execucoes, setExecucoes] = useState<Execucao[]>([]);
  const [editando, setEditando] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    const resposta = await fetch("/api/admin/leitura");
    const dados = await resposta.json().catch(() => ({ ok: false }));
    setCarregando(false);
    if (!dados.ok) {
      toast.error(dados.erro ?? "Falha ao carregar.");
      return;
    }
    setBrokers(dados.brokers);
    setSugestoes(dados.sugestoes);
    setFalhas(dados.falhas);
    setExecucoes(dados.execucoes);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- busca assíncrona ao montar; setState ocorre após o fetch.
    carregar();
  }, [carregar]);

  async function acao(chave: string, fn: () => Promise<boolean>, sucesso: string) {
    setOcupado(chave);
    const ok = await fn();
    setOcupado(null);
    if (ok) {
      toast.success(sucesso);
      await carregar();
    }
  }

  async function salvarDominios(broker: Broker) {
    const texto = editando[broker.id] ?? broker.dominios_resposta.join(", ");
    const dominios = texto
      .split(/[\s,;]+/)
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);
    await acao(`broker:${broker.id}`, () => enviar(`/api/admin/leitura/brokers/${broker.id}`, "PATCH", { dominios }), "Domínios atualizados.");
    setEditando((atual) => {
      const resto = { ...atual };
      delete resto[broker.id];
      return resto;
    });
  }

  if (carregando) return <p className="text-sm text-muted-foreground">Carregando...</p>;

  return (
    <div className="flex flex-col gap-6">
      <Card className="snow-card">
        <CardHeader>
          <CardTitle>Domínios de resposta dos brokers</CardTitle>
          <p className="text-sm text-muted-foreground">
            Respostas de broker em conversa nova só são associadas pelo localizador externo quando o remetente é de um
            destes domínios (ou subdomínio). Separe vários domínios por vírgula.
          </p>
        </CardHeader>
        <CardContent>
          {brokers.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum broker cadastrado.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Broker</TableHead>
                  <TableHead>Domínios autorizados</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {brokers.map((broker) => (
                  <TableRow key={broker.id}>
                    <TableCell className="align-top">
                      <p className="font-medium">{broker.nome}</p>
                      {broker.email ? <p className="text-xs text-muted-foreground">{broker.email}</p> : null}
                    </TableCell>
                    <TableCell>
                      <Input
                        aria-label={`Domínios de resposta de ${broker.nome}`}
                        placeholder="ex.: exemplo.com"
                        value={editando[broker.id] ?? broker.dominios_resposta.join(", ")}
                        onChange={(event) => setEditando((atual) => ({ ...atual, [broker.id]: event.target.value }))}
                      />
                    </TableCell>
                    <TableCell className="align-top">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={editando[broker.id] === undefined || ocupado === `broker:${broker.id}`}
                        onClick={() => salvarDominios(broker)}
                      >
                        Salvar
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card className="snow-card">
        <CardHeader>
          <CardTitle>Sugestões de domínio</CardTitle>
          <p className="text-sm text-muted-foreground">
            Domínios vistos em respostas ligadas a um envio ao broker pela própria conversa, mas ainda não autorizados.
            Nada muda no cadastro sem aprovação.
          </p>
        </CardHeader>
        <CardContent>
          {sugestoes.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma sugestão pendente.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Broker</TableHead>
                  <TableHead>Domínio</TableHead>
                  <TableHead>Ocorrências</TableHead>
                  <TableHead>Desde</TableHead>
                  <TableHead className="w-48" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {sugestoes.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>{s.brokers?.nome ?? "—"}</TableCell>
                    <TableCell className="font-medium">{s.dominio}</TableCell>
                    <TableCell>{s.ocorrencias}</TableCell>
                    <TableCell>{dataHora(s.created_at)}</TableCell>
                    <TableCell className="flex gap-2">
                      <Button
                        size="sm"
                        disabled={ocupado === `sug:${s.id}`}
                        onClick={() => acao(`sug:${s.id}`, () => enviar(`/api/admin/leitura/sugestoes/${s.id}`, "POST", { decisao: "aprovado" }), "Domínio aprovado.")}
                      >
                        Aprovar
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={ocupado === `sug:${s.id}`}
                        onClick={() => acao(`sug:${s.id}`, () => enviar(`/api/admin/leitura/sugestoes/${s.id}`, "POST", { decisao: "descartado" }), "Sugestão descartada.")}
                      >
                        Descartar
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card className="snow-card">
        <CardHeader>
          <CardTitle>Falhas de leitura</CardTitle>
          <p className="text-sm text-muted-foreground">
            Mensagens que não puderam ser processadas. &quot;Reprocessar&quot; agenda a mensagem para a próxima leitura
            automática; mensagens sem id do Graph são tratadas pelo script de recuperação.
          </p>
        </CardHeader>
        <CardContent>
          {falhas.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma falha aberta.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Recebida em</TableHead>
                  <TableHead>Reserva</TableHead>
                  <TableHead>Situação</TableHead>
                  <TableHead>Erro</TableHead>
                  <TableHead className="w-52" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {falhas.map((f) => (
                  <TableRow key={f.id}>
                    <TableCell>{dataHora(f.recebido_em)}</TableCell>
                    <TableCell>{f.reservations?.localizador ?? "—"}</TableCell>
                    <TableCell>
                      <Badge variant={f.situacao === "esgotada" ? "destructive" : "secondary"}>
                        {f.reprocessar_solicitado_em ? "reprocessamento agendado" : f.situacao}
                      </Badge>
                      <p className="mt-1 text-xs text-muted-foreground">{f.tentativas} tentativa(s)</p>
                    </TableCell>
                    <TableCell className="max-w-64 truncate text-xs" title={f.ultimo_erro ?? undefined}>
                      {f.etapa ? `${f.etapa}: ` : ""}
                      {f.ultimo_erro ?? "—"}
                    </TableCell>
                    <TableCell className="flex gap-2">
                      <Button
                        size="sm"
                        disabled={!f.reprocessavel || f.reprocessar_solicitado_em !== null || ocupado === `falha:${f.id}`}
                        onClick={() => acao(`falha:${f.id}`, () => enviar(`/api/admin/leitura/falhas/${f.id}`, "POST", { decisao: "reprocessar" }), "Reprocessamento agendado.")}
                      >
                        Reprocessar
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={ocupado === `falha:${f.id}`}
                        onClick={() => acao(`falha:${f.id}`, () => enviar(`/api/admin/leitura/falhas/${f.id}`, "POST", { decisao: "descartar" }), "Falha descartada.")}
                      >
                        Descartar
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card className="snow-card">
        <CardHeader>
          <CardTitle>Últimas execuções</CardTitle>
        </CardHeader>
        <CardContent>
          {execucoes.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma execução registrada.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Início</TableHead>
                  <TableHead>Modo</TableHead>
                  <TableHead>Encontradas</TableHead>
                  <TableHead>Registradas</TableHead>
                  <TableHead>Adiadas</TableHead>
                  <TableHead>Falhas</TableHead>
                  <TableHead>Cursor</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {execucoes.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>{dataHora(e.iniciada_em)}</TableCell>
                    <TableCell>
                      {e.modo}
                      {e.origem ? ` · ${e.origem}` : ""}
                    </TableCell>
                    <TableCell>{numero(e.metricas, "encontradas")}</TableCell>
                    <TableCell>{numero(e.metricas, "registradas")}</TableCell>
                    <TableCell>{numero(e.metricas, "adiadas")}</TableCell>
                    <TableCell>{numero(e.metricas, "falhas")}</TableCell>
                    <TableCell>{dataHora(e.cursor_final)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
