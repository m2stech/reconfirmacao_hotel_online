export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      audit_log: {
        Row: {
          action: string
          actor_id: string
          created_at: string
          entity_id: string | null
          entity_type: string
          id: string
          metadata: Json
        }
        Insert: {
          action: string
          actor_id: string
          created_at?: string
          entity_id?: string | null
          entity_type: string
          id?: string
          metadata?: Json
        }
        Update: {
          action?: string
          actor_id?: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          id?: string
          metadata?: Json
        }
        Relationships: [
          {
            foreignKeyName: "audit_log_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      branding_settings: {
        Row: {
          company_name: string
          created_at: string
          id: string
          institutional_footer: string
          institutional_logo_storage_path: string | null
          updated_at: string
          updated_by: string
        }
        Insert: {
          company_name?: string
          created_at?: string
          id?: string
          institutional_footer?: string
          institutional_logo_storage_path?: string | null
          updated_at?: string
          updated_by: string
        }
        Update: {
          company_name?: string
          created_at?: string
          id?: string
          institutional_footer?: string
          institutional_logo_storage_path?: string | null
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "branding_settings_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      generations: {
        Row: {
          completion_tokens: number
          created_at: string
          error_message: string | null
          estimated_cost_usd: number
          id: string
          model: string
          prompt_tokens: number
          prompt_version_id: string
          quote_id: string
          requested_by: string
          status: Database["public"]["Enums"]["quote_status"]
        }
        Insert: {
          completion_tokens?: number
          created_at?: string
          error_message?: string | null
          estimated_cost_usd?: number
          id?: string
          model: string
          prompt_tokens?: number
          prompt_version_id: string
          quote_id: string
          requested_by: string
          status?: Database["public"]["Enums"]["quote_status"]
        }
        Update: {
          completion_tokens?: number
          created_at?: string
          error_message?: string | null
          estimated_cost_usd?: number
          id?: string
          model?: string
          prompt_tokens?: number
          prompt_version_id?: string
          quote_id?: string
          requested_by?: string
          status?: Database["public"]["Enums"]["quote_status"]
        }
        Relationships: [
          {
            foreignKeyName: "generations_prompt_version_id_fkey"
            columns: ["prompt_version_id"]
            isOneToOne: false
            referencedRelation: "prompt_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "generations_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "generations_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      model_pricing: {
        Row: {
          input_per_million_usd: number
          model: string
          output_per_million_usd: number
          updated_at: string
          updated_by: string
        }
        Insert: {
          input_per_million_usd: number
          model: string
          output_per_million_usd: number
          updated_at?: string
          updated_by: string
        }
        Update: {
          input_per_million_usd?: number
          model?: string
          output_per_million_usd?: number
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "model_pricing_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          active: boolean
          created_at: string
          email: string
          full_name: string | null
          id: string
          role: Database["public"]["Enums"]["user_role"]
          updated_at: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          email: string
          full_name?: string | null
          id: string
          role?: Database["public"]["Enums"]["user_role"]
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          email?: string
          full_name?: string | null
          id?: string
          role?: Database["public"]["Enums"]["user_role"]
          updated_at?: string
        }
        Relationships: []
      }
      prompt_versions: {
        Row: {
          content: string
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          product_type: Database["public"]["Enums"]["product_type"]
          version: number
        }
        Insert: {
          content: string
          created_at?: string
          created_by: string
          id?: string
          is_active?: boolean
          product_type?: Database["public"]["Enums"]["product_type"]
          version: number
        }
        Update: {
          content?: string
          created_at?: string
          created_by?: string
          id?: string
          is_active?: boolean
          product_type?: Database["public"]["Enums"]["product_type"]
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "prompt_versions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      quote_attachments: {
        Row: {
          created_at: string
          file_name: string
          id: string
          kind: Database["public"]["Enums"]["attachment_kind"]
          mime_type: string
          quote_id: string
          size_bytes: number
          storage_path: string
        }
        Insert: {
          created_at?: string
          file_name: string
          id?: string
          kind: Database["public"]["Enums"]["attachment_kind"]
          mime_type: string
          quote_id: string
          size_bytes: number
          storage_path: string
        }
        Update: {
          created_at?: string
          file_name?: string
          id?: string
          kind?: Database["public"]["Enums"]["attachment_kind"]
          mime_type?: string
          quote_id?: string
          size_bytes?: number
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "quote_attachments_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      quote_commercial_status_history: {
        Row: {
          changed_by: string
          created_at: string
          id: string
          new_status: Database["public"]["Enums"]["commercial_status"]
          previous_status:
            | Database["public"]["Enums"]["commercial_status"]
            | null
          quote_id: string
          reason: string | null
          reference: string | null
        }
        Insert: {
          changed_by: string
          created_at?: string
          id?: string
          new_status: Database["public"]["Enums"]["commercial_status"]
          previous_status?:
            | Database["public"]["Enums"]["commercial_status"]
            | null
          quote_id: string
          reason?: string | null
          reference?: string | null
        }
        Update: {
          changed_by?: string
          created_at?: string
          id?: string
          new_status?: Database["public"]["Enums"]["commercial_status"]
          previous_status?:
            | Database["public"]["Enums"]["commercial_status"]
            | null
          quote_id?: string
          reason?: string | null
          reference?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quote_commercial_status_history_changed_by_fkey"
            columns: ["changed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quote_commercial_status_history_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      quotes: {
        Row: {
          agency: string
          ai_output: Json | null
          commercial_reason: string | null
          commercial_reference: string | null
          commercial_status: Database["public"]["Enums"]["commercial_status"]
          commercial_status_updated_at: string | null
          commercial_status_updated_by: string | null
          consultant: string
          created_at: string
          created_by: string
          destination: string
          end_date: string | null
          error_message: string | null
          form: Json
          id: string
          pptx_storage_path: string | null
          product_type: Database["public"]["Enums"]["product_type"]
          start_date: string | null
          status: Database["public"]["Enums"]["quote_status"]
          updated_at: string
        }
        Insert: {
          agency: string
          ai_output?: Json | null
          commercial_reason?: string | null
          commercial_reference?: string | null
          commercial_status?: Database["public"]["Enums"]["commercial_status"]
          commercial_status_updated_at?: string | null
          commercial_status_updated_by?: string | null
          consultant?: string
          created_at?: string
          created_by: string
          destination: string
          end_date?: string | null
          error_message?: string | null
          form: Json
          id?: string
          pptx_storage_path?: string | null
          product_type?: Database["public"]["Enums"]["product_type"]
          start_date?: string | null
          status?: Database["public"]["Enums"]["quote_status"]
          updated_at?: string
        }
        Update: {
          agency?: string
          ai_output?: Json | null
          commercial_reason?: string | null
          commercial_reference?: string | null
          commercial_status?: Database["public"]["Enums"]["commercial_status"]
          commercial_status_updated_at?: string | null
          commercial_status_updated_by?: string | null
          consultant?: string
          created_at?: string
          created_by?: string
          destination?: string
          end_date?: string | null
          error_message?: string | null
          form?: Json
          id?: string
          pptx_storage_path?: string | null
          product_type?: Database["public"]["Enums"]["product_type"]
          start_date?: string | null
          status?: Database["public"]["Enums"]["quote_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "quotes_commercial_status_updated_by_fkey"
            columns: ["commercial_status_updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotes_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      current_user_is_active: { Args: never; Returns: boolean }
      current_user_role: {
        Args: never
        Returns: Database["public"]["Enums"]["user_role"]
      }
      owns_quote_storage_object: {
        Args: { object_name: string }
        Returns: boolean
      }
    }
    Enums: {
      attachment_kind:
        | "agency_logo"
        | "flight_image"
        | "institutional_logo"
        | "cruise_itinerary_image"
        | "cruise_photo"
      commercial_status: "pending" | "won" | "lost"
      product_type: "terrestre" | "cruzeiro"
      quote_status: "draft" | "processing" | "done" | "error"
      user_role: "consultant" | "admin"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  reconfirmacao: {
    Tables: {
      audit_log: {
        Row: {
          action: string
          actor_id: string
          created_at: string
          entity_id: string | null
          entity_type: string
          id: string
          metadata: Json
        }
        Insert: {
          action: string
          actor_id: string
          created_at?: string
          entity_id?: string | null
          entity_type: string
          id?: string
          metadata?: Json
        }
        Update: {
          action?: string
          actor_id?: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          id?: string
          metadata?: Json
        }
        Relationships: []
      }
      broker_dominios_sugeridos: {
        Row: {
          broker_id: string
          created_at: string
          criterio: Database["reconfirmacao"]["Enums"]["criterio_correspondencia"]
          decidido_em: string | null
          decidido_por: string | null
          dominio: string
          id: string
          internet_message_id: string
          ocorrencias: number
          reservation_id: string | null
          situacao: string
          updated_at: string
        }
        Insert: {
          broker_id: string
          created_at?: string
          criterio: Database["reconfirmacao"]["Enums"]["criterio_correspondencia"]
          decidido_em?: string | null
          decidido_por?: string | null
          dominio: string
          id?: string
          internet_message_id: string
          ocorrencias?: number
          reservation_id?: string | null
          situacao?: string
          updated_at?: string
        }
        Update: {
          broker_id?: string
          created_at?: string
          criterio?: Database["reconfirmacao"]["Enums"]["criterio_correspondencia"]
          decidido_em?: string | null
          decidido_por?: string | null
          dominio?: string
          id?: string
          internet_message_id?: string
          ocorrencias?: number
          reservation_id?: string | null
          situacao?: string
          updated_at?: string
        }
        Relationships: []
      }
      broker_sends: {
        Row: {
          assunto: string
          broker_id: string
          corpo_html: string
          created_at: string
          created_by: string | null
          destinatario: string
          erro_detalhe: string | null
          graph_conversation_id: string | null
          graph_message_id: string | null
          id: string
          internet_message_id: string | null
          reservation_id: string
          sent_at_graph: string | null
          status: Database["reconfirmacao"]["Enums"]["email_send_status"]
        }
        Insert: {
          assunto: string
          broker_id: string
          corpo_html: string
          created_at?: string
          created_by?: string | null
          destinatario: string
          erro_detalhe?: string | null
          graph_conversation_id?: string | null
          graph_message_id?: string | null
          id?: string
          internet_message_id?: string | null
          reservation_id: string
          sent_at_graph?: string | null
          status: Database["reconfirmacao"]["Enums"]["email_send_status"]
        }
        Update: {
          assunto?: string
          broker_id?: string
          corpo_html?: string
          created_at?: string
          created_by?: string | null
          destinatario?: string
          erro_detalhe?: string | null
          graph_conversation_id?: string | null
          graph_message_id?: string | null
          id?: string
          internet_message_id?: string | null
          reservation_id?: string
          sent_at_graph?: string | null
          status?: Database["reconfirmacao"]["Enums"]["email_send_status"]
        }
        Relationships: [
          {
            foreignKeyName: "broker_sends_broker_id_fkey"
            columns: ["broker_id"]
            isOneToOne: false
            referencedRelation: "brokers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "broker_sends_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "audit_status"
            referencedColumns: ["reservation_id"]
          },
          {
            foreignKeyName: "broker_sends_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "reservations"
            referencedColumns: ["id"]
          },
        ]
      }
      brokers: {
        Row: {
          created_at: string
          dominios_resposta: string[]
          email: string | null
          id: string
          nome: string
          pais: string | null
          ultima_confirmacao_em: string | null
          ultima_confirmacao_por: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          dominios_resposta?: string[]
          email?: string | null
          id?: string
          nome: string
          pais?: string | null
          ultima_confirmacao_em?: string | null
          ultima_confirmacao_por?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          dominios_resposta?: string[]
          email?: string | null
          id?: string
          nome?: string
          pais?: string | null
          ultima_confirmacao_em?: string | null
          ultima_confirmacao_por?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      email_sends: {
        Row: {
          assunto: string
          corpo_html: string
          created_at: string
          created_by: string | null
          destinatario: string
          erro_detalhe: string | null
          graph_conversation_id: string | null
          graph_message_id: string | null
          id: string
          idioma: string | null
          internet_message_id: string | null
          reservation_id: string
          sent_at_graph: string | null
          solicita_resposta: boolean | null
          status: Database["reconfirmacao"]["Enums"]["email_send_status"]
          tipo: Database["reconfirmacao"]["Enums"]["email_send_kind"]
        }
        Insert: {
          assunto: string
          corpo_html: string
          created_at?: string
          created_by?: string | null
          destinatario: string
          erro_detalhe?: string | null
          graph_conversation_id?: string | null
          graph_message_id?: string | null
          id?: string
          idioma?: string | null
          internet_message_id?: string | null
          reservation_id: string
          sent_at_graph?: string | null
          solicita_resposta?: boolean | null
          status: Database["reconfirmacao"]["Enums"]["email_send_status"]
          tipo: Database["reconfirmacao"]["Enums"]["email_send_kind"]
        }
        Update: {
          assunto?: string
          corpo_html?: string
          created_at?: string
          created_by?: string | null
          destinatario?: string
          erro_detalhe?: string | null
          graph_conversation_id?: string | null
          graph_message_id?: string | null
          id?: string
          idioma?: string | null
          internet_message_id?: string | null
          reservation_id?: string
          sent_at_graph?: string | null
          solicita_resposta?: boolean | null
          status?: Database["reconfirmacao"]["Enums"]["email_send_status"]
          tipo?: Database["reconfirmacao"]["Enums"]["email_send_kind"]
        }
        Relationships: [
          {
            foreignKeyName: "email_sends_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "audit_status"
            referencedColumns: ["reservation_id"]
          },
          {
            foreignKeyName: "email_sends_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "reservations"
            referencedColumns: ["id"]
          },
        ]
      }
      hotel_emails: {
        Row: {
          bounced_em: string | null
          confiabilidade: Database["reconfirmacao"]["Enums"]["contact_reliability"]
          created_at: string
          email: string
          fonte: Database["reconfirmacao"]["Enums"]["contact_source"]
          hotel_id: string
          id: string
        }
        Insert: {
          bounced_em?: string | null
          confiabilidade?: Database["reconfirmacao"]["Enums"]["contact_reliability"]
          created_at?: string
          email: string
          fonte?: Database["reconfirmacao"]["Enums"]["contact_source"]
          hotel_id: string
          id?: string
        }
        Update: {
          bounced_em?: string | null
          confiabilidade?: Database["reconfirmacao"]["Enums"]["contact_reliability"]
          created_at?: string
          email?: string
          fonte?: Database["reconfirmacao"]["Enums"]["contact_source"]
          hotel_id?: string
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "hotel_emails_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotels"
            referencedColumns: ["id"]
          },
        ]
      }
      hotel_replies: {
        Row: {
          acomodacoes_da_mensagem: Json | null
          assunto: string | null
          broker_send_id: string | null
          confianca: number | null
          confirmacoes_acomodacoes: Json | null
          corpo_texto: string
          created_at: string
          criterio_correspondencia: Database["reconfirmacao"]["Enums"]["criterio_correspondencia"] | null
          divergencias: string | null
          email_send_correlacionado_id: string | null
          email_send_id: string
          gerada_automaticamente: boolean
          id: string
          internet_message_id: string
          metodo_interpretacao: Database["reconfirmacao"]["Enums"]["hotel_reply_interpretation_method"]
          numeros_confirmacao: Json
          openai_custo_usd: number | null
          openai_tokens_input: number | null
          openai_tokens_output: number | null
          origem: Database["reconfirmacao"]["Enums"]["reply_origin"] | null
          pendencias: string | null
          processado_em: string | null
          recebido_em: string
          regime_alimentar_confirmado: boolean | null
          remetente_email: string | null
          remetente_nome: string | null
          reserva_confirmada: boolean | null
          resumo: string | null
          status_pagamento: string | null
        }
        Insert: {
          acomodacoes_da_mensagem?: Json | null
          assunto?: string | null
          broker_send_id?: string | null
          confianca?: number | null
          confirmacoes_acomodacoes?: Json | null
          corpo_texto: string
          created_at?: string
          criterio_correspondencia?: Database["reconfirmacao"]["Enums"]["criterio_correspondencia"] | null
          divergencias?: string | null
          email_send_correlacionado_id?: string | null
          email_send_id: string
          gerada_automaticamente?: boolean
          id?: string
          internet_message_id: string
          metodo_interpretacao: Database["reconfirmacao"]["Enums"]["hotel_reply_interpretation_method"]
          numeros_confirmacao?: Json
          openai_custo_usd?: number | null
          openai_tokens_input?: number | null
          openai_tokens_output?: number | null
          origem?: Database["reconfirmacao"]["Enums"]["reply_origin"] | null
          pendencias?: string | null
          processado_em?: string | null
          recebido_em: string
          regime_alimentar_confirmado?: boolean | null
          remetente_email?: string | null
          remetente_nome?: string | null
          reserva_confirmada?: boolean | null
          resumo?: string | null
          status_pagamento?: string | null
        }
        Update: {
          acomodacoes_da_mensagem?: Json | null
          assunto?: string | null
          broker_send_id?: string | null
          confianca?: number | null
          confirmacoes_acomodacoes?: Json | null
          corpo_texto?: string
          created_at?: string
          criterio_correspondencia?: Database["reconfirmacao"]["Enums"]["criterio_correspondencia"] | null
          divergencias?: string | null
          email_send_correlacionado_id?: string | null
          email_send_id?: string
          gerada_automaticamente?: boolean
          id?: string
          internet_message_id?: string
          metodo_interpretacao?: Database["reconfirmacao"]["Enums"]["hotel_reply_interpretation_method"]
          numeros_confirmacao?: Json
          openai_custo_usd?: number | null
          openai_tokens_input?: number | null
          openai_tokens_output?: number | null
          origem?: Database["reconfirmacao"]["Enums"]["reply_origin"] | null
          pendencias?: string | null
          processado_em?: string | null
          recebido_em?: string
          regime_alimentar_confirmado?: boolean | null
          remetente_email?: string | null
          remetente_nome?: string | null
          reserva_confirmada?: boolean | null
          resumo?: string | null
          status_pagamento?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "hotel_replies_broker_send_id_fkey"
            columns: ["broker_send_id"]
            isOneToOne: false
            referencedRelation: "broker_sends"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hotel_replies_email_send_id_fkey"
            columns: ["email_send_id"]
            isOneToOne: false
            referencedRelation: "audit_status"
            referencedColumns: ["last_email_send_id"]
          },
          {
            foreignKeyName: "hotel_replies_email_send_id_fkey"
            columns: ["email_send_id"]
            isOneToOne: false
            referencedRelation: "email_sends"
            referencedColumns: ["id"]
          },
        ]
      }
      hotels: {
        Row: {
          confiabilidade_contato: Database["reconfirmacao"]["Enums"]["contact_reliability"]
          created_at: string
          id: string
          idioma: string | null
          nome: string
          nomes_alternativos: string[]
          pais: string | null
          pais_a_confirmar: boolean
          pais_fonte:
            | Database["reconfirmacao"]["Enums"]["contact_source"]
            | null
          ultima_confirmacao_em: string | null
          ultima_confirmacao_por: string | null
          updated_at: string
        }
        Insert: {
          confiabilidade_contato?: Database["reconfirmacao"]["Enums"]["contact_reliability"]
          created_at?: string
          id?: string
          idioma?: string | null
          nome: string
          nomes_alternativos?: string[]
          pais?: string | null
          pais_a_confirmar?: boolean
          pais_fonte?:
            | Database["reconfirmacao"]["Enums"]["contact_source"]
            | null
          ultima_confirmacao_em?: string | null
          ultima_confirmacao_por?: string | null
          updated_at?: string
        }
        Update: {
          confiabilidade_contato?: Database["reconfirmacao"]["Enums"]["contact_reliability"]
          created_at?: string
          id?: string
          idioma?: string | null
          nome?: string
          nomes_alternativos?: string[]
          pais?: string | null
          pais_a_confirmar?: boolean
          pais_fonte?:
            | Database["reconfirmacao"]["Enums"]["contact_source"]
            | null
          ultima_confirmacao_em?: string | null
          ultima_confirmacao_por?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      leitura_caixa: {
        Row: {
          atualizado_em: string
          contexto: string
          cursor_chave: string
          cursor_recebido_em: string
          inicio_processamento_automatico: string
          lease_ate: string | null
          lease_origem: string | null
          lease_token: string | null
          ultima_reconciliacao_curta_em: string | null
          ultima_reconciliacao_longa_em: string | null
          reconciliacao_curta_pendente_desde: string | null
          reconciliacao_longa_pendente_desde: string | null
        }
        Insert: {
          atualizado_em?: string
          contexto: string
          cursor_chave?: string
          cursor_recebido_em: string
          inicio_processamento_automatico: string
          lease_ate?: string | null
          lease_origem?: string | null
          lease_token?: string | null
          ultima_reconciliacao_curta_em?: string | null
          ultima_reconciliacao_longa_em?: string | null
          reconciliacao_curta_pendente_desde?: string | null
          reconciliacao_longa_pendente_desde?: string | null
        }
        Update: {
          atualizado_em?: string
          contexto?: string
          cursor_chave?: string
          cursor_recebido_em?: string
          inicio_processamento_automatico?: string
          lease_ate?: string | null
          lease_origem?: string | null
          lease_token?: string | null
          ultima_reconciliacao_curta_em?: string | null
          ultima_reconciliacao_longa_em?: string | null
          reconciliacao_curta_pendente_desde?: string | null
          reconciliacao_longa_pendente_desde?: string | null
        }
        Relationships: []
      }
      leitura_execucoes: {
        Row: {
          concluida_em: string | null
          created_at: string
          cursor_final: string | null
          cursor_inicial: string | null
          id: string
          iniciada_em: string
          metricas: Json
          modo: string
          origem: string | null
        }
        Insert: {
          concluida_em?: string | null
          created_at?: string
          cursor_final?: string | null
          cursor_inicial?: string | null
          id?: string
          iniciada_em: string
          metricas?: Json
          modo: string
          origem?: string | null
        }
        Update: {
          concluida_em?: string | null
          created_at?: string
          cursor_final?: string | null
          cursor_inicial?: string | null
          id?: string
          iniciada_em?: string
          metricas?: Json
          modo?: string
          origem?: string | null
        }
        Relationships: []
      }
      leitura_falhas: {
        Row: {
          created_at: string
          etapa: string | null
          graph_message_id: string | null
          id: string
          internet_message_id: string
          recebido_em: string | null
          reprocessar_solicitado_em: string | null
          reprocessar_solicitado_por: string | null
          reservation_id_candidata: string | null
          situacao: Database["reconfirmacao"]["Enums"]["leitura_falha_situacao"]
          tentativas: number
          ultima_tentativa_em: string | null
          ultimo_erro: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          etapa?: string | null
          graph_message_id?: string | null
          id?: string
          internet_message_id: string
          recebido_em?: string | null
          reprocessar_solicitado_em?: string | null
          reprocessar_solicitado_por?: string | null
          reservation_id_candidata?: string | null
          situacao?: Database["reconfirmacao"]["Enums"]["leitura_falha_situacao"]
          tentativas?: number
          ultima_tentativa_em?: string | null
          ultimo_erro?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          etapa?: string | null
          graph_message_id?: string | null
          id?: string
          internet_message_id?: string
          recebido_em?: string | null
          reprocessar_solicitado_em?: string | null
          reprocessar_solicitado_por?: string | null
          reservation_id_candidata?: string | null
          situacao?: Database["reconfirmacao"]["Enums"]["leitura_falha_situacao"]
          tentativas?: number
          ultima_tentativa_em?: string | null
          ultimo_erro?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      notificacoes: {
        Row: {
          assunto_email: string | null
          chave_idempotencia: string | null
          corpo_email: string | null
          created_at: string
          destinatarios: string[]
          email_atualizado_em: string | null
          email_rascunho_id: string | null
          email_status: Database["reconfirmacao"]["Enums"]["notificacao_email_status"]
          email_tentativas: number
          email_ultimo_erro: string | null
          hotel_reply_id: string | null
          id: string
          lida_em: string | null
          mensagem: string
          reservation_id?: string | null
          tipo: Database["reconfirmacao"]["Enums"]["notificacao_tipo"]
        }
        Insert: {
          assunto_email?: string | null
          chave_idempotencia?: string | null
          corpo_email?: string | null
          created_at?: string
          destinatarios?: string[]
          email_atualizado_em?: string | null
          email_rascunho_id?: string | null
          email_status?: Database["reconfirmacao"]["Enums"]["notificacao_email_status"]
          email_tentativas?: number
          email_ultimo_erro?: string | null
          hotel_reply_id?: string | null
          id?: string
          lida_em?: string | null
          mensagem: string
          reservation_id: string
          tipo: Database["reconfirmacao"]["Enums"]["notificacao_tipo"]
        }
        Update: {
          assunto_email?: string | null
          chave_idempotencia?: string | null
          corpo_email?: string | null
          created_at?: string
          destinatarios?: string[]
          email_atualizado_em?: string | null
          email_rascunho_id?: string | null
          email_status?: Database["reconfirmacao"]["Enums"]["notificacao_email_status"]
          email_tentativas?: number
          email_ultimo_erro?: string | null
          hotel_reply_id?: string | null
          id?: string
          lida_em?: string | null
          mensagem?: string
          reservation_id?: string | null
          tipo?: Database["reconfirmacao"]["Enums"]["notificacao_tipo"]
        }
        Relationships: [
          {
            foreignKeyName: "notificacoes_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "audit_status"
            referencedColumns: ["reservation_id"]
          },
          {
            foreignKeyName: "notificacoes_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "reservations"
            referencedColumns: ["id"]
          },
        ]
      }
      reservation_rooms: {
        Row: {
          adultos: number | null
          bebes: number | null
          categoria: string | null
          created_at: string
          criancas: number | null
          hospedes: Json
          id: string
          legado: boolean
          localizador_externo: string | null
          ordem: number
          quantidade_habitacoes: number | null
          regime_alimentar: string | null
          reservation_id: string
        }
        Insert: {
          adultos?: number | null
          bebes?: number | null
          categoria?: string | null
          created_at?: string
          criancas?: number | null
          hospedes?: Json
          id?: string
          legado?: boolean
          localizador_externo?: string | null
          ordem: number
          quantidade_habitacoes?: number | null
          regime_alimentar?: string | null
          reservation_id: string
        }
        Update: {
          adultos?: number | null
          bebes?: number | null
          categoria?: string | null
          created_at?: string
          criancas?: number | null
          hospedes?: Json
          id?: string
          legado?: boolean
          localizador_externo?: string | null
          ordem?: number
          quantidade_habitacoes?: number | null
          regime_alimentar?: string | null
          reservation_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reservation_rooms_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "audit_status"
            referencedColumns: ["reservation_id"]
          },
          {
            foreignKeyName: "reservation_rooms_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "reservations"
            referencedColumns: ["id"]
          },
        ]
      }
      reservations: {
        Row: {
          agencia: string | null
          assinatura_identidade: string | null
          auditoria_atualizada_em: string | null
          auditoria_atualizada_por: string | null
          cobranca_tentativas: number
          cobranca_ultima_em: string | null
          created_at: string
          created_by: string | null
          identidade_versao: number | null
          data_checkin: string | null
          data_checkout: string | null
          fornecedor: string | null
          hospedes: Json
          hotel_id: string | null
          id: string
          localizador: string
          localizador_externo: string | null
          pagamento_manual: string | null
          regime_alimentar: string | null
          regime_alimentar_confirmado_manual: boolean | null
          roomlist_arquivo: string | null
          status_manual:
            | Database["reconfirmacao"]["Enums"]["audit_status_manual"]
            | null
          tipo_habitacao: string | null
          tipo_pendencia_manual: string | null
          updated_at: string
        }
        Insert: {
          agencia?: string | null
          assinatura_identidade?: string | null
          auditoria_atualizada_em?: string | null
          auditoria_atualizada_por?: string | null
          cobranca_tentativas?: number
          cobranca_ultima_em?: string | null
          created_at?: string
          created_by?: string | null
          identidade_versao?: number | null
          data_checkin?: string | null
          data_checkout?: string | null
          fornecedor?: string | null
          hospedes?: Json
          hotel_id?: string | null
          id?: string
          localizador: string
          localizador_externo?: string | null
          pagamento_manual?: string | null
          regime_alimentar?: string | null
          regime_alimentar_confirmado_manual?: boolean | null
          roomlist_arquivo?: string | null
          status_manual?:
            | Database["reconfirmacao"]["Enums"]["audit_status_manual"]
            | null
          tipo_habitacao?: string | null
          tipo_pendencia_manual?: string | null
          updated_at?: string
        }
        Update: {
          agencia?: string | null
          assinatura_identidade?: string | null
          auditoria_atualizada_em?: string | null
          auditoria_atualizada_por?: string | null
          cobranca_tentativas?: number
          cobranca_ultima_em?: string | null
          created_at?: string
          created_by?: string | null
          identidade_versao?: number | null
          data_checkin?: string | null
          data_checkout?: string | null
          fornecedor?: string | null
          hospedes?: Json
          hotel_id?: string | null
          id?: string
          localizador?: string
          localizador_externo?: string | null
          pagamento_manual?: string | null
          regime_alimentar?: string | null
          regime_alimentar_confirmado_manual?: boolean | null
          roomlist_arquivo?: string | null
          status_manual?:
            | Database["reconfirmacao"]["Enums"]["audit_status_manual"]
            | null
          tipo_habitacao?: string | null
          tipo_pendencia_manual?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "reservations_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotels"
            referencedColumns: ["id"]
          },
        ]
      }
      respostas_ambiguas: {
        Row: {
          assunto: string | null
          candidatas: Json
          created_at: string
          graph_conversation_id: string | null
          graph_message_id: string | null
          id: string
          internet_message_id: string
          motivo: string
          recebido_em: string | null
          remetente_email: string | null
          situacao: string
          updated_at: string
        }
        Insert: {
          assunto?: string | null
          candidatas: Json
          created_at?: string
          graph_conversation_id?: string | null
          graph_message_id?: string | null
          id?: string
          internet_message_id: string
          motivo?: string
          recebido_em?: string | null
          remetente_email?: string | null
          situacao?: string
          updated_at?: string
        }
        Update: {
          assunto?: string | null
          candidatas?: Json
          created_at?: string
          graph_conversation_id?: string | null
          graph_message_id?: string | null
          id?: string
          internet_message_id?: string
          motivo?: string
          recebido_em?: string | null
          remetente_email?: string | null
          situacao?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      audit_log_detalhado: {
        Row: {
          action: string | null
          actor_email: string | null
          actor_id: string | null
          actor_nome: string | null
          created_at: string | null
          entity_id: string | null
          entity_type: string | null
          id: string | null
          metadata: Json | null
        }
        Relationships: []
      }
      audit_status: {
        Row: {
          agencia: string | null
          ancora_envio_id: string | null
          auditoria_atualizada_em: string | null
          auditoria_atualizada_por: string | null
          cobranca_tentativas: number | null
          cobranca_ultima_em: string | null
          confirmacao_parcial: boolean | null
          data_checkin: string | null
          data_checkout: string | null
          first_email_send_at: string | null
          fornecedor: string | null
          hotel_id: string | null
          hotel_nome: string | null
          last_email_send_at: string | null
          last_email_send_id: string | null
          last_email_send_status:
            | Database["reconfirmacao"]["Enums"]["email_send_status"]
            | null
          last_hotel_reply_at: string | null
          last_hotel_reply_id: string | null
          localizador: string | null
          nova_comunicacao_apos_status_manual: boolean | null
          pagamento_manual: string | null
          qtd_acomodacoes: number | null
          qtd_quartos: number | null
          regime_alimentar_confirmado: boolean | null
          reserva_confirmada: boolean | null
          reservation_id: string | null
          resposta_status_id: string | null
          status: string | null
          tipo_pendencia_manual: string | null
        }
        Relationships: [
          {
            foreignKeyName: "reservations_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotels"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      atualizar_dominios_broker: {
        Args: { p_ator: string; p_broker_id: string; p_dominios: string[] }
        Returns: string[]
      }
      decidir_dominio_sugerido: {
        Args: { p_ator: string; p_decisao: string; p_sugestao_id: string }
        Returns: undefined
      }
      decidir_falha_leitura: {
        Args: { p_ator: string; p_decisao: string; p_falha_id: string }
        Returns: undefined
      }
      exigir_admin_ativo: { Args: { p_ator: string }; Returns: undefined }
      assinatura_reserva: {
        Args: { p_acomodacoes: Json; p_reserva: Json }
        Returns: string
      }
      canonico_reserva: {
        Args: { p_acomodacoes: Json; p_reserva: Json }
        Returns: Json
      }
      classificar_reservas: { Args: { p_grupos: Json }; Returns: Json }
      importar_reserva: {
        Args: { p_acomodacoes: Json; p_reserva: Json }
        Returns: Json
      }
      is_active_admin: { Args: never; Returns: boolean }
      is_active_authenticated_user: { Args: never; Returns: boolean }
      normalizar_texto: { Args: { p_valor: string }; Returns: string }
      validar_reserva_importacao: {
        Args: { p_acomodacoes: Json; p_reserva: Json }
        Returns: string
      }
      atualizar_notificacao_email: {
        Args: { p_token: string; p_id: string; p_situacao: string; p_rascunho_id?: string | null; p_erro?: string | null; p_maximo_tentativas?: number }
        Returns: undefined
      }
      avancar_cursor_leitura: {
        Args: { p_token: string; p_recebido_em: string; p_chave: string }
        Returns: boolean
      }
      inicializar_leitura_caixa: {
        Args: { p_cursor: string; p_inicio_processamento: string }
        Returns: boolean
      }
      inserir_notificacao_idempotente: {
        Args: { p_notificacao: Json; p_hotel_reply_id: string | null }
        Returns: string | null
      }
      liberar_lease_leitura: {
        Args: { p_token: string }
        Returns: boolean
      }
      registrar_falha_leitura: {
        Args: { p_token: string; p_falha: Json; p_maximo_tentativas?: number; p_notificacao?: Json | null }
        Returns: Json
      }
      registrar_reconciliacao_leitura: {
        Args: { p_token: string; p_tipo: string }
        Returns: undefined
      }
      marcar_reconciliacao_pendente: {
        Args: { p_token: string; p_tipo: string; p_desde: string }
        Returns: undefined
      }
      registrar_resposta: {
        Args: { p_token: string; p_ator: string; p_resposta: Json; p_reencadeamento?: Json; p_notificacao?: Json | null; p_auditoria?: Json | null }
        Returns: Json
      }
      registrar_resposta_ambigua: {
        Args: { p_token: string; p_ambigua: Json; p_notificacao?: Json | null }
        Returns: Json
      }
      reivindicar_notificacoes_email: {
        Args: { p_token: string; p_limite?: number; p_prazo_segundos?: number; p_maximo_tentativas?: number }
        Returns: Database["reconfirmacao"]["Tables"]["notificacoes"]["Row"][]
      }
      renovar_lease_leitura: {
        Args: { p_token: string; p_duracao_segundos?: number }
        Returns: boolean
      }
      resolver_falha_leitura: {
        Args: { p_token: string; p_internet_message_id: string }
        Returns: undefined
      }
      sugerir_dominio_broker: {
        Args: { p_token: string; p_broker_id: string; p_dominio: string; p_internet_message_id: string; p_reservation_id: string | null; p_criterio: Database["reconfirmacao"]["Enums"]["criterio_correspondencia"] }
        Returns: undefined
      }
      tomar_lease_leitura: {
        Args: { p_origem: string; p_duracao_segundos?: number }
        Returns: Json
      }
    }
    Enums: {
      audit_status_manual:
        | "CONFIRMADA"
        | "AGUARDANDO_RESPOSTA"
        | "REVISAR"
        | "REVISAR_DIVERGENCIA"
        | "RESPONDIDO_AO_HOTEL"
        | "ERRO_NO_ENVIO"
        | "NAO_CONFIRMADA"
        | "EMAIL_NAO_ENCONTRADO"
        | "RESERVA_CANCELADA"
      contact_reliability: "confirmado" | "sugerido" | "obsoleto"
      contact_source: "manual" | "tavily"
      criterio_correspondencia: "conversa" | "cabecalho" | "assunto" | "localizador_externo"
      email_send_kind: "reconfirmacao_inicial" | "reenvio" | "resposta_manual" | "cobranca"
      email_send_status: "enviado" | "erro" | "bounce"
      hotel_reply_interpretation_method: "regex" | "ia" | "manual" | "aviso_automatico" | "falha_entrega"
      leitura_falha_situacao: "pendente" | "esgotada" | "reprocessada" | "descartada"
      notificacao_email_status: "nao_aplicavel" | "pendente" | "enviando" | "enviado" | "falhou"
      notificacao_tipo: "revisao_humana" | "erro_envio" | "sla_esgotado" | "nova_comunicacao" | "falha_leitura"
      reply_origin: "hotel" | "broker" | "indeterminada"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      attachment_kind: [
        "agency_logo",
        "flight_image",
        "institutional_logo",
        "cruise_itinerary_image",
        "cruise_photo",
      ],
      commercial_status: ["pending", "won", "lost"],
      product_type: ["terrestre", "cruzeiro"],
      quote_status: ["draft", "processing", "done", "error"],
      user_role: ["consultant", "admin"],
    },
  },
  reconfirmacao: {
    Enums: {
      audit_status_manual: [
        "CONFIRMADA",
        "AGUARDANDO_RESPOSTA",
        "REVISAR",
        "REVISAR_DIVERGENCIA",
        "RESPONDIDO_AO_HOTEL",
        "ERRO_NO_ENVIO",
        "NAO_CONFIRMADA",
        "EMAIL_NAO_ENCONTRADO",
        "RESERVA_CANCELADA",
      ],
      contact_reliability: ["confirmado", "sugerido", "obsoleto"],
      contact_source: ["manual", "tavily"],
      criterio_correspondencia: ["conversa", "cabecalho", "assunto", "localizador_externo"],
      email_send_kind: ["reconfirmacao_inicial", "reenvio", "resposta_manual", "cobranca"],
      email_send_status: ["enviado", "erro", "bounce"],
      hotel_reply_interpretation_method: ["regex", "ia", "manual", "aviso_automatico", "falha_entrega"],
      leitura_falha_situacao: ["pendente", "esgotada", "reprocessada", "descartada"],
      notificacao_email_status: ["nao_aplicavel", "pendente", "enviando", "enviado", "falhou"],
      notificacao_tipo: ["revisao_humana", "erro_envio", "sla_esgotado", "nova_comunicacao", "falha_leitura"],
      reply_origin: ["hotel", "broker", "indeterminada"],
    },
  },
} as const
