"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { GrupoImportacao } from "@/features/reservations/import-pipeline";

type ReservaPreview = GrupoImportacao;

const ROTULO_CLASSIFICACAO: Record<GrupoImportacao["classificacao"], string> = {
  nova: "Novo",
  duplicada: "Já processado",
  duplicada_legado: "Já processado (antes do M15)",
  invalida: "Inválida",
};

function hospedesDoGrupo(reserva: ReservaPreview): string {
  return reserva.acomodacoes.flatMap((a) => a.hospedes.map((h) => h.nome)).join(", ");
}

function detalheAcomodacoes(reserva: ReservaPreview): string {
  return reserva.acomodacoes
    .map(
      (a) =>
        `Acomodação ${a.ordem}: ${a.categoria ?? "—"} · ${a.regimeAlimentar ?? "—"} · loc. externo ${a.localizadorExterno ?? "—"} · ${a.quantidadeHabitacoes} quarto(s)`
    )
    .join("\n");
}

type EstadoPreview =
  | { status: "vazio" }
  | { status: "carregando" }
  | { status: "erro"; mensagem: string; colunasFaltantes?: string[]; colunasEncontradas?: string[] }
  | { status: "pronto"; arquivo: File; arquivoNome: string; reservas: ReservaPreview[]; avisosGerais: string[] };

type EstadoConfirmacao =
  | { status: "idle" }
  | { status: "enviando" }
  | { status: "sucesso"; importadas: number; puladas: number; comErroDeGravacao: number }
  | { status: "erro"; mensagem: string };

export function ImportForm() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [arrastando, setArrastando] = useState(false);
  const [preview, setPreview] = useState<EstadoPreview>({ status: "vazio" });
  const [confirmacao, setConfirmacao] = useState<EstadoConfirmacao>({ status: "idle" });

  async function processarArquivo(arquivo: File) {
    setConfirmacao({ status: "idle" });
    setPreview({ status: "carregando" });

    const formData = new FormData();
    formData.append("arquivo", arquivo);

    const resposta = await fetch("/api/reservations/import/preview", {
      method: "POST",
      body: formData,
    });
    const dados = await resposta.json();

    if (!dados.ok) {
      setPreview({
        status: "erro",
        mensagem: dados.erro ?? "Falha ao processar o arquivo.",
        colunasFaltantes: dados.colunasFaltantes,
        colunasEncontradas: dados.colunasEncontradas,
      });
      toast.error(dados.erro ?? "Falha ao processar o arquivo.");
      return;
    }

    const reservas = dados.reservas as ReservaPreview[];
    setPreview({ status: "pronto", arquivo, arquivoNome: dados.arquivoNome, reservas, avisosGerais: dados.avisosGerais ?? [] });
    const novos = reservas.filter((reserva) => reserva.classificacao === "nova").length;
    const invalidas = reservas.filter((reserva) => reserva.classificacao === "invalida").length;
    toast.success(`${reservas.length} reserva(s) consolidada(s) em ${dados.arquivoNome}`, {
      description: `${novos} nova(s), ${reservas.length - novos - invalidas} já processada(s)${invalidas > 0 ? `, ${invalidas} inválida(s)` : ""}.`,
    });
  }

  function onInputChange(event: React.ChangeEvent<HTMLInputElement>) {
    const arquivo = event.target.files?.[0];
    if (arquivo) processarArquivo(arquivo);
  }

  function onDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setArrastando(false);
    const arquivo = event.dataTransfer.files?.[0];
    if (arquivo) processarArquivo(arquivo);
  }

  async function confirmarImportacao() {
    if (preview.status !== "pronto") return;
    setConfirmacao({ status: "enviando" });

    // M15: o servidor reprocessa o próprio arquivo (nunca reservas em JSON).
    const formData = new FormData();
    formData.append("arquivo", preview.arquivo);

    const resposta = await fetch("/api/reservations/import/confirm", {
      method: "POST",
      body: formData,
    });
    const dados = await resposta.json();

    if (!dados.ok) {
      setConfirmacao({ status: "erro", mensagem: dados.erro ?? "Falha ao importar reservas." });
      toast.error(dados.erro ?? "Falha ao importar reservas.");
      return;
    }

    setConfirmacao({
      status: "sucesso",
      importadas: dados.importadas,
      puladas: dados.puladas,
      comErroDeGravacao: dados.comErroDeGravacao ?? 0,
    });
    toast.success(
      `${dados.importadas} reserva(s) importada(s)`,
      dados.puladas > 0 ? { description: `${dados.puladas} pulada(s) por já existir no banco.` } : undefined
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setArrastando(true);
        }}
        onDragLeave={() => setArrastando(false)}
        onDrop={onDrop}
        onClick={() => inputRef.current?.click()}
        className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[15px] border-2 border-dashed px-6 py-12 text-center transition ${
          arrastando ? "border-primary bg-primary/5" : "border-border bg-muted/30"
        }`}
      >
        <p className="font-medium">Arraste o arquivo .xlsx aqui ou clique para selecionar</p>
        <p className="text-sm text-muted-foreground">
          Cabeçalho do RoomingList deve estar na linha 5, formato padrão Snow Operadora.
        </p>
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx"
          className="hidden"
          onChange={onInputChange}
        />
      </div>

      {preview.status === "carregando" ? (
        <p className="text-sm text-muted-foreground">Processando arquivo...</p>
      ) : null}

      {preview.status === "erro" ? (
        <Alert variant="destructive">
          <AlertDescription>
            <p>{preview.mensagem}</p>
            {preview.colunasFaltantes ? (
              <p className="mt-1 text-sm">
                Colunas faltantes: {preview.colunasFaltantes.join(", ")}
              </p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {preview.status === "pronto" ? (
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              {preview.reservas.length} reserva(s) consolidada(s) por agência, hotel, localizador, datas e fornecedor em{" "}
              <strong>{preview.arquivoNome}</strong>
            </p>
            <Button
              onClick={confirmarImportacao}
              disabled={
                confirmacao.status === "enviando" ||
                preview.reservas.every((reserva) => reserva.classificacao !== "nova")
              }
            >
              {confirmacao.status === "enviando" ? "Importando e enviando..." : "Importar e enviar reconfirmações"}
            </Button>
          </div>

          {confirmacao.status === "sucesso" ? (
            <Alert>
              <AlertDescription>
                {confirmacao.importadas} reserva(s) importada(s) e reconfirmação enviada automaticamente
                para quem tem e-mail de hotel confirmado
                {confirmacao.puladas > 0
                  ? `; ${confirmacao.puladas} pulada(s) por já existir no banco.`
                  : "."}
                {confirmacao.comErroDeGravacao > 0
                  ? ` ${confirmacao.comErroDeGravacao} não puderam ser gravada(s) — nada foi enviado para elas.`
                  : ""}
                {" "}Reservas sem e-mail de contato ficam com status &quot;E-mail não encontrado&quot; no dashboard.
              </AlertDescription>
            </Alert>
          ) : null}

          {preview.avisosGerais.length > 0 ? (
            <Alert>
              <AlertDescription>{preview.avisosGerais.join(" ")}</AlertDescription>
            </Alert>
          ) : null}

          {confirmacao.status === "erro" ? (
            <Alert variant="destructive">
              <AlertDescription>{confirmacao.mensagem}</AlertDescription>
            </Alert>
          ) : null}

          <div className="overflow-x-auto rounded-[15px] border border-border">
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-40">Status</TableHead>
                  <TableHead className="w-28">Localizador</TableHead>
                  <TableHead className="w-40">Agência</TableHead>
                  <TableHead className="w-56">Hotel</TableHead>
                  <TableHead className="w-40">Fornecedor</TableHead>
                  <TableHead className="w-24">Check-in</TableHead>
                  <TableHead className="w-24">Check-out</TableHead>
                  <TableHead className="w-24">Acomodações</TableHead>
                  <TableHead className="w-20">Quartos</TableHead>
                  <TableHead>Hóspedes</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {preview.reservas.map((reserva) => (
                  <TableRow key={reserva.chave}>
                    <TableCell>
                      <Badge
                        variant={reserva.classificacao === "nova" ? "default" : reserva.classificacao === "invalida" ? "destructive" : "secondary"}
                        title={reserva.motivo ?? undefined}
                      >
                        {ROTULO_CLASSIFICACAO[reserva.classificacao]}
                      </Badge>
                      {reserva.classificacao === "nova" && reserva.mesmoLocalizadorOutrosDados ? (
                        <span className="mt-1 block text-xs text-muted-foreground">
                          Localizador já existe com outros dados
                        </span>
                      ) : null}
                      {reserva.avisos.length > 0 ? (
                        <span className="mt-1 block text-xs text-muted-foreground" title={reserva.avisos.join("\n")}>
                          {reserva.avisos.length} aviso(s)
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="font-medium">{reserva.localizador}</TableCell>
                    <TableCell className="truncate" title={reserva.agencia ?? ""}>
                      {reserva.agencia ?? "—"}
                    </TableCell>
                    <TableCell className="truncate" title={reserva.hotelNome}>
                      {reserva.hotelNome || "—"}
                      {reserva.classificacao === "nova" && !reserva.hotelId ? (
                        <span className="ml-1 text-xs text-muted-foreground">
                          (hotel novo — e-mail/país serão buscados automaticamente ao confirmar)
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="truncate" title={reserva.fornecedor ?? ""}>
                      {reserva.fornecedor ?? "—"}
                    </TableCell>
                    <TableCell>{reserva.dataCheckin ?? "—"}</TableCell>
                    <TableCell>{reserva.dataCheckout ?? "—"}</TableCell>
                    <TableCell title={detalheAcomodacoes(reserva)}>{reserva.acomodacoes.length || "—"}</TableCell>
                    <TableCell>{reserva.quantidadeQuartos || "—"}</TableCell>
                    <TableCell className="truncate" title={hospedesDoGrupo(reserva)}>
                      {hospedesDoGrupo(reserva) || "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
