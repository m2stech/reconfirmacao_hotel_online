import { describe, expect, it } from "vitest";
import { ehMultiacomodacao, montarReservaCarregada, totalDeQuartos } from "./load";

// Dados sintéticos.
const reserva = {
  id: "res-1",
  localizador: "LOCT01",
  localizador_externo: "EXT-1 | EXT-2",
  agencia: "Agencia Teste",
  fornecedor: "Fornecedor Teste",
  data_checkin: "2027-01-10",
  data_checkout: "2027-01-12",
  tipo_habitacao: "Standard",
  regime_alimentar: "BB",
  hospedes: [{ nome: "Hospede Um", titular: true }],
  hotel_id: "hotel-1",
  hotels: { nome: "Hotel Ficticio", pais: "Brasil" },
};

const sala = (ordem: number, quantidade: number | null, legado = false) => ({
  reservation_id: "res-1",
  ordem,
  localizador_externo: `EXT-${ordem}`,
  categoria: "Standard",
  regime_alimentar: "BB",
  hospedes: [{ nome: `Hospede ${ordem}`, titular: ordem === 1 }],
  quantidade_habitacoes: quantidade,
  adultos: 1,
  criancas: 0,
  bebes: 0,
  legado,
});

describe("montarReservaCarregada", () => {
  it("usa as acomodações gravadas, ordenadas, ignorando as de outras reservas", () => {
    const carregada = montarReservaCarregada(reserva, [sala(2, 2), sala(1, 1), { ...sala(1, 1), reservation_id: "outra" }]);
    expect(carregada.acomodacoes.map((a) => [a.ordem, a.quantidadeHabitacoes])).toEqual([
      [1, 1],
      [2, 2],
    ]);
    expect(carregada).toMatchObject({ hotelNome: "Hotel Ficticio", agencia: "Agencia Teste" });
    expect(ehMultiacomodacao(carregada.acomodacoes)).toBe(true);
    expect(totalDeQuartos(carregada.acomodacoes)).toBe(3);
  });

  it("acomodação legada tem quantidade desconhecida; total de quartos não é inventado", () => {
    const carregada = montarReservaCarregada(reserva, [sala(1, null, true)]);
    expect(carregada.acomodacoes[0]).toMatchObject({ legado: true, quantidadeHabitacoes: null });
    expect(ehMultiacomodacao(carregada.acomodacoes)).toBe(false);
    expect(totalDeQuartos(carregada.acomodacoes)).toBeNull();
  });

  it("reserva sem acomodação gravada: acomodação legada montada em memória a partir do resumo", () => {
    const carregada = montarReservaCarregada(reserva, []);
    expect(carregada.acomodacoes).toEqual([
      expect.objectContaining({ ordem: 1, legado: true, quantidadeHabitacoes: null, categoria: "Standard", localizadorExterno: "EXT-1 | EXT-2" }),
    ]);
  });

  it("1 acomodação com 1 quarto não é multiacomodação", () => {
    expect(ehMultiacomodacao(montarReservaCarregada(reserva, [sala(1, 1)]).acomodacoes)).toBe(false);
  });
});
