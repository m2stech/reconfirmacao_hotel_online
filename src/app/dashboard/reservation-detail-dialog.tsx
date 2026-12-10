"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { STATUS_LABEL, STATUS_MANUAL_OPCOES, validarStatusManual, type StatusAuditoria } from "@/features/audit/status";
import { baixarRespostaComoPdf } from "@/features/hotel-replies/export-pdf";

type Hospede = { nome: string };

type Acomodacao = {
  ordem: number;
  localizador_externo: string | null;
  categoria: string | null;
  regime_alimentar: string | null;
  hospedes: { nome: string; titular?: boolean }[];
  /** null = quantidade de quartos desconhecida (reserva anterior ao M15). */
  quantidade_habitacoes: number | null;
  legado: boolean;
};

type EstadoAcomodacao = {
  acomodacao: number;
  quantidade: number | null;
  quartos_confirmados: number;
  numeros_confirmacao: string[];
  situacao: "CONFIRMADA" | "PARCIAL" | "PENDENTE" | "RECUSADA";
};

function formatarData(iso: string | null): string {
  if (!iso) return "—";
  const [ano, mes, dia] = iso.split("-");
  return ano && mes && dia ? `${dia}/${mes}/${ano}` : iso;
}

function descreverEstado(estado: EstadoAcomodacao | undefined): string {
  if (!estado) return "Sem confirmação registrada";
  const numeros = estado.numeros_confirmacao.length > 0 ? ` · HCN ${estado.numeros_confirmacao.join(", ")}` : "";
  if (estado.situacao === "RECUSADA") return "Não confirmada pelo hotel";
  if (estado.situacao === "PENDENTE") return `Sem confirmação${numeros}`;
  if (estado.quantidade !== null && estado.quantidade > 1) {
    return `${estado.quartos_confirmados} de ${estado.quantidade} quartos confirmados${numeros}`;
  }
  return `Confirmada${numeros}`;
}

type Reserva = {
  id: string;
  localizador: string;
  agencia: string | null;
  reservation_rooms: Acomodacao[];
  localizador_externo: string | null;
  fornecedor: string | null;
  data_checkin: string | null;
  data_checkout: string | null;
  tipo_habitacao: string | null;
  regime_alimentar: string | null;
  hospedes: Hospede[];
  status_manual: StatusAuditoria | null;
  regime_alimentar_confirmado_manual: boolean | null;
  pagamento_manual: string | null;
  tipo_pendencia_manual: string | null;
  hotel_id: string | null;
  hotels: { nome: string; pais: string | null; idioma: string | null } | null;
};

type Envio = {
  id: string;
  tipo: string;
  status: string;
  destinatario: string;
  assunto: string;
  created_at: string;
  erro_detalhe?: string | null;
  hotel_replies: {
    id: string;
    recebido_em: string;
    resumo: string | null;
    corpo_texto: string;
    metodo_interpretacao?: string | null;
    gerada_automaticamente?: boolean | null;
  }[];
};

/**
 * Rótulo da natureza da mensagem (M15.1 RF02): aviso e devolução não são
 * respostas do hotel; confirmação gerada por sistema do fornecedor é sinalizada.
 */
function rotuloDaMensagem(resposta: Envio["hotel_replies"][number]): string | null {
  if (resposta.metodo_interpretacao === "aviso_automatico") return "Aviso automático";
  if (resposta.metodo_interpretacao === "falha_entrega") return "Falha de entrega";
  if (resposta.gerada_automaticamente) return "Confirmação automática do fornecedor";
  return null;
}

function rotuloDoEnvio(tipo: string): string | null {
  if (tipo === "cobranca") return "Cobrança automática";
  if (tipo === "reenvio") return "Reenvio";
  if (tipo === "resposta_manual") return "Resposta manual";
  return null;
}

type EnvioBroker = {
  id: string;
  status: string;
  destinatario: string;
  assunto: string;
  created_at: string;
  erro_detalhe?: string | null;
};

type Broker = { id: string; nome: string; email: string | null; pais: string | null };

export function ReservationDetailDialog({
  reservationId,
  onClose,
  onSaved,
}: {
  reservationId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [carregando, setCarregando] = useState(true);
  const [reserva, setReserva] = useState<Reserva | null>(null);
  const [envios, setEnvios] = useState<Envio[]>([]);
  const [enviosBroker, setEnviosBroker] = useState<EnvioBroker[]>([]);
  const [broker, setBroker] = useState<Broker | null>(null);
  const [temEmailDisponivel, setTemEmailDisponivel] = useState(true);
  const [estadoAcomodacoes, setEstadoAcomodacoes] = useState<EstadoAcomodacao[] | null>(null);
  const [salvando, setSalvando] = useState(false);

  const [enviandoParaBroker, setEnviandoParaBroker] = useState(false);
  const [emailBroker, setEmailBroker] = useState("");
  const [paisBroker, setPaisBroker] = useState("");
  const [enviandoCopiaBroker, setEnviandoCopiaBroker] = useState(false);

  const [emailManual, setEmailManual] = useState("");
  const [enviandoEmailManual, setEnviandoEmailManual] = useState(false);

  const [statusManual, setStatusManual] = useState<string>("nenhum");
  const [regimeConfirmado, setRegimeConfirmado] = useState(false);
  const [pagamentoManual, setPagamentoManual] = useState("");
  const [tipoPendenciaManual, setTipoPendenciaManual] = useState("");

  const [editandoReenvioId, setEditandoReenvioId] = useState<string | null>(null);
  const [destinatarioReenvio, setDestinatarioReenvio] = useState("");
  const [assuntoReenvio, setAssuntoReenvio] = useState("");
  const [reenviando, setReenviando] = useState(false);

  const [corrigindoEmail, setCorrigindoEmail] = useState(false);
  const [emailCorrigido, setEmailCorrigido] = useState("");
  const [paisCorrigido, setPaisCorrigido] = useState("");
  const [enviandoCorrecaoEmail, setEnviandoCorrecaoEmail] = useState(false);

  const [respondendoId, setRespondendoId] = useState<string | null>(null);
  const [textoResposta, setTextoResposta] = useState("");
  const [enviandoResposta, setEnviandoResposta] = useState(false);
  // M15.1 (D-a): marcada por padrão — preserva o comportamento anterior (toda
  // resposta manual pedia nova manifestação). Desmarcar em agradecimentos
  // evita que a mensagem vire âncora do status.
  const [aguardarNovaResposta, setAguardarNovaResposta] = useState(true);
  const [novaComunicacao, setNovaComunicacao] = useState(false);

  const [traducoes, setTraducoes] = useState<Record<string, string>>({});
  const [mostrandoTraducaoId, setMostrandoTraducaoId] = useState<Record<string, boolean>>({});
  const [traduzindoId, setTraduzindoId] = useState<string | null>(null);

  async function traduzirResposta(hotelReplyId: string) {
    if (traducoes[hotelReplyId]) {
      setMostrandoTraducaoId((atual) => ({ ...atual, [hotelReplyId]: !atual[hotelReplyId] }));
      return;
    }
    setTraduzindoId(hotelReplyId);
    try {
      const resposta = await fetch(`/api/hotel-replies/${hotelReplyId}/traduzir`, { method: "POST" });
      const dados = await resposta.json();
      if (!dados.ok) {
        toast.error(dados.erro ?? "Falha ao traduzir.");
        return;
      }
      setTraducoes((atual) => ({ ...atual, [hotelReplyId]: dados.textoTraduzido }));
      setMostrandoTraducaoId((atual) => ({ ...atual, [hotelReplyId]: true }));
    } catch {
      toast.error("Falha ao traduzir.");
    } finally {
      setTraduzindoId(null);
    }
  }

  async function carregarDetalhe() {
    const resposta = await fetch(`/api/audit/${reservationId}`);
    const dados = await resposta.json();
    if (!dados.ok) {
      toast.error(dados.erro ?? "Falha ao carregar reserva.");
      return;
    }
    setReserva(dados.reserva);
    setEnvios(dados.envios);
    setEnviosBroker(dados.enviosBroker ?? []);
    setBroker(dados.broker ?? null);
    setTemEmailDisponivel(Boolean(dados.temEmailDisponivel));
    setNovaComunicacao(dados.novaComunicacaoAposStatusManual === true);
    setEstadoAcomodacoes(Array.isArray(dados.estadoAcomodacoes) ? dados.estadoAcomodacoes : null);
    setStatusManual(dados.reserva.status_manual ?? "nenhum");
    setRegimeConfirmado(Boolean(dados.reserva.regime_alimentar_confirmado_manual));
    setPagamentoManual(dados.reserva.pagamento_manual ?? "");
    setTipoPendenciaManual(dados.reserva.tipo_pendencia_manual ?? "");
  }

  useEffect(() => {
    (async () => {
      setCarregando(true);
      await carregarDetalhe();
      setCarregando(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reservationId]);

  async function enviarComEmailManual() {
    if (!reserva) return;
    if (!emailManual.trim()) {
      toast.error("Digite o e-mail do hotel.");
      return;
    }
    setEnviandoEmailManual(true);
    const resposta = await fetch(`/api/reservations/${reserva.id}/enviar-com-email-manual`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: emailManual.trim() }),
    });
    const dados = await resposta.json();
    setEnviandoEmailManual(false);

    if (!dados.ok) {
      toast.error(dados.erro ?? "Falha ao enviar reconfirmação.");
      return;
    }
    toast.success("E-mail do hotel salvo e reconfirmação enviada.");
    setEmailManual("");
    await carregarDetalhe();
    onSaved();
  }

  async function corrigirEmailEReenviar() {
    if (!reserva) return;
    if (!emailCorrigido.trim() || !paisCorrigido.trim()) {
      toast.error("Digite o e-mail e o país corretos do hotel.");
      return;
    }
    setEnviandoCorrecaoEmail(true);
    const resposta = await fetch(`/api/reservations/${reserva.id}/corrigir-email-e-reenviar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: emailCorrigido.trim(), pais: paisCorrigido.trim() }),
    });
    const dados = await resposta.json();
    setEnviandoCorrecaoEmail(false);

    if (!dados.ok) {
      toast.error(dados.erro ?? "Falha ao corrigir e-mail/país e reenviar.");
      return;
    }
    toast.success("E-mail e país do hotel corrigidos e reconfirmação reenviada.");
    setCorrigindoEmail(false);
    setEmailCorrigido("");
    setPaisCorrigido("");
    await carregarDetalhe();
    onSaved();
  }

  async function enviarParaBroker() {
    if (!reserva) return;
    if (!emailBroker.trim() || !paisBroker.trim()) {
      toast.error("Digite o e-mail e o país do broker.");
      return;
    }
    setEnviandoCopiaBroker(true);
    const resposta = await fetch(`/api/reservations/${reserva.id}/enviar-para-broker`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: emailBroker.trim(), pais: paisBroker.trim() }),
    });
    const dados = await resposta.json();
    setEnviandoCopiaBroker(false);

    if (!dados.ok) {
      toast.error(dados.erro ?? "Falha ao enviar para o broker.");
      return;
    }
    toast.success("Cópia da reconfirmação enviada ao broker.");
    setEnviandoParaBroker(false);
    await carregarDetalhe();
  }

  async function reenviar(envioId: string) {
    setReenviando(true);
    const resposta = await fetch(`/api/email-sends/${envioId}/reenviar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ destinatario: destinatarioReenvio, assunto: assuntoReenvio }),
    });
    const dados = await resposta.json();
    setReenviando(false);

    if (!dados.ok) {
      toast.error(dados.erro ?? "Falha ao reenviar e-mail.");
      return;
    }
    toast.success("E-mail reenviado.");
    setEditandoReenvioId(null);
    await carregarDetalhe();
  }

  async function responder(envioId: string) {
    if (!textoResposta.trim()) {
      toast.error("Digite o texto da resposta.");
      return;
    }
    setEnviandoResposta(true);
    const resposta = await fetch(`/api/email-sends/${envioId}/responder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ textoUsuario: textoResposta, solicitaResposta: aguardarNovaResposta }),
    });
    const dados = await resposta.json();
    setEnviandoResposta(false);

    if (!dados.ok) {
      toast.error(dados.erro ?? "Falha ao enviar resposta.");
      return;
    }
    toast.success("Resposta enviada ao hotel.");
    setRespondendoId(null);
    setTextoResposta("");
    await carregarDetalhe();
  }

  async function salvar() {
    const statusParaValidar = statusManual === "nenhum" ? null : (statusManual as StatusAuditoria);
    const erro = validarStatusManual(statusParaValidar, regimeConfirmado);
    if (erro) {
      toast.error(erro);
      return;
    }

    setSalvando(true);
    const resposta = await fetch(`/api/audit/${reservationId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        statusManual: statusParaValidar,
        regimeAlimentarConfirmadoManual: regimeConfirmado,
        pagamentoManual: pagamentoManual || null,
        tipoPendenciaManual: tipoPendenciaManual || null,
      }),
    });
    const dados = await resposta.json();
    setSalvando(false);

    if (!dados.ok) {
      toast.error(dados.erro ?? "Falha ao salvar auditoria.");
      return;
    }

    toast.success("Auditoria atualizada.");
    onSaved();
    onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            Detalhe da reserva {reserva?.localizador ?? ""}
            {reserva ? ` · ${formatarData(reserva.data_checkin)} a ${formatarData(reserva.data_checkout)}` : ""}
          </DialogTitle>
        </DialogHeader>

        {carregando || !reserva ? (
          <p className="text-sm text-muted-foreground">Carregando...</p>
        ) : (
          <div className="flex flex-col gap-4">
            {novaComunicacao ? (
              <div role="status" className="rounded-lg border border-accent/50 bg-accent/10 p-3 text-sm">
                Chegou nova comunicação do hotel ou do fornecedor depois do status manual. Revise as
                respostas abaixo e atualize o status, se necessário.
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <span className="text-muted-foreground">Hotel</span>
                <p className="font-medium">{reserva.hotels?.nome ?? "—"}</p>
              </div>
              <div>
                <span className="text-muted-foreground">Fornecedor</span>
                <p className="font-medium">{reserva.fornecedor ?? "—"}</p>
              </div>
              <div>
                <span className="text-muted-foreground">Check-in / Check-out</span>
                <p className="font-medium">
                  {reserva.data_checkin ?? "—"} a {reserva.data_checkout ?? "—"}
                </p>
              </div>
              <div>
                <span className="text-muted-foreground">Agência</span>
                <p className="font-medium">{reserva.agencia ?? "—"}</p>
              </div>
            </div>

            <div className="flex flex-col gap-2 text-sm">
              <span className="text-muted-foreground">
                Acomodações ({reserva.reservation_rooms.length || 1})
                {reserva.reservation_rooms.length > 0 && reserva.reservation_rooms.every((a) => a.quantidade_habitacoes !== null)
                  ? ` · ${reserva.reservation_rooms.reduce((total, a) => total + (a.quantidade_habitacoes ?? 0), 0)} quarto(s)`
                  : " · quantidade de quartos não informada"}
              </span>
              {(reserva.reservation_rooms.length > 0
                ? reserva.reservation_rooms
                : [
                    {
                      ordem: 1,
                      localizador_externo: reserva.localizador_externo,
                      categoria: reserva.tipo_habitacao,
                      regime_alimentar: reserva.regime_alimentar,
                      hospedes: reserva.hospedes,
                      quantidade_habitacoes: null,
                      legado: true,
                    },
                  ]
              ).map((acomodacao) => (
                <div key={acomodacao.ordem} className="rounded-[9px] border border-border p-2">
                  <p className="font-medium">
                    Acomodação {acomodacao.ordem} · {acomodacao.categoria ?? "—"} · {acomodacao.regime_alimentar ?? "—"}
                  </p>
                  <p className="text-muted-foreground">
                    Loc. externo {acomodacao.localizador_externo ?? "—"} · Quartos:{" "}
                    {acomodacao.quantidade_habitacoes ?? "não informado"}
                  </p>
                  <p>
                    {acomodacao.hospedes.map((h) => h.nome).join(", ") || "—"}
                    {acomodacao.quantidade_habitacoes !== null && acomodacao.quantidade_habitacoes > 1 ? (
                      <span className="text-muted-foreground"> (distribuição entre os quartos não informada)</span>
                    ) : null}
                  </p>
                  {estadoAcomodacoes ? (
                    <p className="text-xs text-muted-foreground">
                      {descreverEstado(estadoAcomodacoes.find((e) => e.acomodacao === acomodacao.ordem))}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>

            <Separator />

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">Histórico com o hotel</h3>
                <div className="flex gap-2">
                  {reserva.fornecedor ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setEnviandoParaBroker((atual) => !atual);
                        setEmailBroker(broker?.email ?? "");
                        setPaisBroker(broker?.pais ?? "");
                      }}
                    >
                      {enviandoParaBroker ? "Cancelar" : "Enviar para Broker"}
                    </Button>
                  ) : null}
                  {envios.length > 0 ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setCorrigindoEmail((atual) => !atual);
                        setEmailCorrigido("");
                        setPaisCorrigido(reserva?.hotels?.pais ?? "");
                      }}
                    >
                      {corrigindoEmail ? "Cancelar" : "Corrigir e-mail e país do hotel"}
                    </Button>
                  ) : null}
                </div>
              </div>

              {enviandoParaBroker ? (
                <div className="mb-2 flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">
                    Envia uma cópia da reconfirmação (mesmo assunto/corpo já enviados ao hotel) para o
                    broker <strong>{reserva.fornecedor}</strong>. E-mail e país ficam salvos para os
                    próximos envios a este broker.
                  </p>
                  <div className="flex gap-2">
                    <Input
                      type="email"
                      placeholder="email-correto@broker.com"
                      value={emailBroker}
                      onChange={(event) => setEmailBroker(event.target.value)}
                    />
                    <Input
                      type="text"
                      placeholder="País do broker"
                      value={paisBroker}
                      onChange={(event) => setPaisBroker(event.target.value)}
                    />
                    <Button size="sm" disabled={enviandoCopiaBroker} onClick={enviarParaBroker}>
                      {enviandoCopiaBroker ? "Enviando..." : "Salvar e enviar"}
                    </Button>
                  </div>
                </div>
              ) : null}

              {enviosBroker.length > 0 ? (
                <div className="mb-2 flex flex-col gap-2">
                  <h4 className="text-xs font-medium text-muted-foreground">Envios ao Broker</h4>
                  {(() => {
                    // M14 RF01: envio bem-sucedido ao broker suspende as
                    // cobranças automáticas ao hotel (a leitura de respostas
                    // continua). Só informativo — a regra é aplicada no job.
                    const primeiroEnviado = [...enviosBroker]
                      .filter((e) => e.status === "enviado")
                      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())[0];
                    return primeiroEnviado ? (
                      <p className="text-xs text-muted-foreground">
                        Cobranças automáticas ao hotel suspensas — enviado ao broker em{" "}
                        {new Date(primeiroEnviado.created_at).toLocaleDateString("pt-BR")}.
                      </p>
                    ) : null;
                  })()}
                  {[...enviosBroker]
                    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
                    .map((envioBroker) => (
                    <div key={envioBroker.id} className="rounded-lg border border-border p-2 text-sm">
                      <div className="flex items-center justify-between">
                        <span className="font-medium">{envioBroker.assunto}</span>
                        <Badge variant={envioBroker.status === "erro" ? "destructive" : "secondary"}>
                          {envioBroker.status}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Enviado em {new Date(envioBroker.created_at).toLocaleString("pt-BR")} para{" "}
                        {envioBroker.destinatario}
                      </p>
                      {envioBroker.status === "erro" ? (
                        <p className="mt-1 text-xs text-destructive">{envioBroker.erro_detalhe}</p>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {corrigindoEmail ? (
                <div className="mb-2 flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">
                    Use quando o contato cadastrado do hotel está incorreto (ex. resposta de outro
                    fornecedor/domínio — sintoma de hotel errado, e-mail e país podem estar errados
                    juntos). E-mail e país atuais são substituídos e a reconfirmação original é
                    reenviada do zero para o e-mail corrigido, no idioma do país corrigido.
                  </p>
                  <div className="flex gap-2">
                    <Input
                      type="email"
                      placeholder="email-correto@hotel.com"
                      value={emailCorrigido}
                      onChange={(event) => setEmailCorrigido(event.target.value)}
                    />
                    <Input
                      type="text"
                      placeholder="País correto"
                      value={paisCorrigido}
                      onChange={(event) => setPaisCorrigido(event.target.value)}
                    />
                    <Button size="sm" disabled={enviandoCorrecaoEmail} onClick={corrigirEmailEReenviar}>
                      {enviandoCorrecaoEmail ? "Enviando..." : "Salvar e reenviar"}
                    </Button>
                  </div>
                </div>
              ) : null}

              {envios.length === 0 && !temEmailDisponivel ? (
                <div className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
                  <p className="text-sm text-destructive">
                    E-mail não encontrado para este hotel — a reconfirmação ainda não foi enviada.
                    Informe o e-mail de contato para enviar agora.
                  </p>
                  <div className="flex gap-2">
                    <Input
                      type="email"
                      placeholder="email@hotel.com"
                      value={emailManual}
                      onChange={(event) => setEmailManual(event.target.value)}
                    />
                    <Button size="sm" disabled={enviandoEmailManual} onClick={enviarComEmailManual}>
                      {enviandoEmailManual ? "Enviando..." : "Enviar reconfirmação"}
                    </Button>
                  </div>
                </div>
              ) : envios.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhum e-mail enviado ainda.</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {[...envios]
                    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
                    .map((envio) => (
                    <div key={envio.id} className="rounded-lg border border-border p-2 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">
                          {rotuloDoEnvio(envio.tipo) ? (
                            <Badge variant="outline" className="mr-1 align-middle">
                              {rotuloDoEnvio(envio.tipo)}
                            </Badge>
                          ) : null}
                          {envio.assunto}
                        </span>
                        <Badge variant={envio.status === "erro" ? "destructive" : "secondary"}>{envio.status}</Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Enviado em {new Date(envio.created_at).toLocaleString("pt-BR")} para {envio.destinatario}
                      </p>
                      {envio.status === "erro" ? (
                        <p className="mt-1 text-xs text-destructive">{envio.erro_detalhe}</p>
                      ) : null}
                      {envio.hotel_replies.map((resposta, indice) => {
                        const respostaMaisRecenteId = envio.hotel_replies.reduce((maisRecente, atual) =>
                          new Date(atual.recebido_em) > new Date(maisRecente.recebido_em) ? atual : maisRecente
                        ).id;
                        const ehMaisRecente = resposta.id === respostaMaisRecenteId;

                        return (
                        <div key={indice} className="mt-1 rounded bg-muted/50 p-2 text-xs">
                          <p className="font-medium">
                            {rotuloDaMensagem(resposta) ? (
                              <Badge variant="outline" className="mr-1 align-middle">
                                {rotuloDaMensagem(resposta)}
                              </Badge>
                            ) : null}
                            {resposta.metodo_interpretacao === "aviso_automatico" ||
                            resposta.metodo_interpretacao === "falha_entrega"
                              ? "Mensagem"
                              : "Resposta"}{" "}
                            em {new Date(resposta.recebido_em).toLocaleString("pt-BR")}
                          </p>
                          <p>{resposta.resumo ?? resposta.corpo_texto}</p>
                          {resposta.resumo ? (
                            <details className="mt-1">
                              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                                Ver e-mail completo do hotel
                              </summary>
                              <div className="mt-1 rounded border border-border bg-background p-2">
                                <p className="whitespace-pre-wrap leading-relaxed">
                                  {mostrandoTraducaoId[resposta.id] && traducoes[resposta.id]
                                    ? traducoes[resposta.id]
                                    : resposta.corpo_texto}
                                </p>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="mt-2"
                                  disabled={traduzindoId === resposta.id}
                                  onClick={() => traduzirResposta(resposta.id)}
                                >
                                  {traduzindoId === resposta.id
                                    ? "Traduzindo..."
                                    : mostrandoTraducaoId[resposta.id] && traducoes[resposta.id]
                                      ? "Ver original"
                                      : "Traduzir para português"}
                                </Button>
                              </div>
                            </details>
                          ) : null}
                          {ehMaisRecente ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="mt-2"
                              onClick={() =>
                                reserva &&
                                baixarRespostaComoPdf({
                                  reserva,
                                  resposta,
                                  textoExibido:
                                    mostrandoTraducaoId[resposta.id] && traducoes[resposta.id]
                                      ? traducoes[resposta.id]
                                      : resposta.corpo_texto,
                                })
                              }
                            >
                              Baixar PDF
                            </Button>
                          ) : null}
                        </div>
                        );
                      })}

                      <div className="mt-2 flex gap-2">
                        {envio.status === "erro" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setEditandoReenvioId(editandoReenvioId === envio.id ? null : envio.id);
                              setDestinatarioReenvio(envio.destinatario);
                              setAssuntoReenvio(envio.assunto);
                            }}
                          >
                            {editandoReenvioId === envio.id ? "Cancelar" : "Reenviar"}
                          </Button>
                        ) : null}
                        {envio.status === "enviado" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setRespondendoId(respondendoId === envio.id ? null : envio.id);
                              setTextoResposta("");
                              setAguardarNovaResposta(true);
                            }}
                          >
                            {respondendoId === envio.id ? "Cancelar" : "Responder"}
                          </Button>
                        ) : null}
                      </div>

                      {editandoReenvioId === envio.id ? (
                        <div className="mt-2 flex flex-col gap-2">
                          <div className="flex flex-col gap-1">
                            <Label>Destinatário</Label>
                            <Input
                              value={destinatarioReenvio}
                              onChange={(event) => setDestinatarioReenvio(event.target.value)}
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <Label>Assunto</Label>
                            <Input
                              value={assuntoReenvio}
                              onChange={(event) => setAssuntoReenvio(event.target.value)}
                            />
                          </div>
                          <Button size="sm" disabled={reenviando} onClick={() => reenviar(envio.id)}>
                            {reenviando ? "Reenviando..." : "Confirmar reenvio"}
                          </Button>
                        </div>
                      ) : null}

                      {respondendoId === envio.id ? (
                        <div className="mt-2 flex flex-col gap-2">
                          <textarea
                            className="min-h-20 rounded-md border border-border bg-background p-2 text-sm"
                            placeholder="Escreva a resposta ao hotel..."
                            value={textoResposta}
                            onChange={(event) => setTextoResposta(event.target.value)}
                          />
                          <label className="flex items-center gap-2 text-sm select-none">
                            <Checkbox
                              checked={aguardarNovaResposta}
                              onCheckedChange={(checked) => setAguardarNovaResposta(Boolean(checked))}
                            />
                            Aguardar nova resposta do hotel
                          </label>
                          <Button
                            size="sm"
                            disabled={enviandoResposta}
                            onClick={() => responder(envio.id)}
                          >
                            {enviandoResposta ? "Enviando..." : "Enviar resposta"}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <Separator />

            <div>
              <h3 className="mb-2 text-sm font-medium">Edição manual de auditoria</h3>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <Label>Status</Label>
                  <Select value={statusManual} onValueChange={(valor) => setStatusManual(valor ?? "nenhum")}>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="nenhum">Automático</SelectItem>
                      {STATUS_MANUAL_OPCOES.map((status) => (
                        <SelectItem key={status} value={status}>
                          {STATUS_LABEL[status]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <label className="flex items-center gap-2 self-end pb-1 text-sm leading-none font-medium select-none">
                  <Checkbox
                    checked={regimeConfirmado}
                    onCheckedChange={(checked) => setRegimeConfirmado(Boolean(checked))}
                  />
                  Regime alimentar confirmado
                </label>
                <div className="flex flex-col gap-1">
                  <Label>Pagamento</Label>
                  <Input value={pagamentoManual} onChange={(event) => setPagamentoManual(event.target.value)} />
                </div>
                <div className="flex flex-col gap-1">
                  <Label>Tipo de pendência</Label>
                  <Input value={tipoPendenciaManual} onChange={(event) => setTipoPendenciaManual(event.target.value)} />
                </div>
              </div>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={salvar} disabled={salvando || carregando}>
            {salvando ? "Salvando..." : "Salvar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
