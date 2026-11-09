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
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      agent_request_stages: {
        Row: {
          config_hash: string | null
          request_id: string
          resume_count: number
          run_stages: Json
          stage_state: Json | null
          updated_at: string
          user_id: string
        }
        Insert: {
          config_hash?: string | null
          request_id: string
          resume_count?: number
          run_stages: Json
          stage_state?: Json | null
          updated_at?: string
          user_id: string
        }
        Update: {
          config_hash?: string | null
          request_id?: string
          resume_count?: number
          run_stages?: Json
          stage_state?: Json | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_request_stages_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: true
            referencedRelation: "agent_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_requests: {
        Row: {
          base_build_id: string
          base_snapshot_id: string
          clarify_requested: boolean
          created_at: string
          error_code: string | null
          expected_group_id: string
          id: string
          publish_requested: boolean
          request_text: string
          result_build_id: string | null
          result_snapshot_id: string | null
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          base_build_id: string
          base_snapshot_id: string
          clarify_requested?: boolean
          created_at?: string
          error_code?: string | null
          expected_group_id: string
          id?: string
          publish_requested?: boolean
          request_text: string
          result_build_id?: string | null
          result_snapshot_id?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          base_build_id?: string
          base_snapshot_id?: string
          clarify_requested?: boolean
          created_at?: string
          error_code?: string | null
          expected_group_id?: string
          id?: string
          publish_requested?: boolean
          request_text?: string
          result_build_id?: string | null
          result_snapshot_id?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_requests_base_build_id_fkey"
            columns: ["base_build_id"]
            isOneToOne: false
            referencedRelation: "builds"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_requests_base_snapshot_id_fkey"
            columns: ["base_snapshot_id"]
            isOneToOne: false
            referencedRelation: "app_snapshots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_requests_result_build_id_fkey"
            columns: ["result_build_id"]
            isOneToOne: false
            referencedRelation: "builds"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_requests_result_snapshot_id_fkey"
            columns: ["result_snapshot_id"]
            isOneToOne: false
            referencedRelation: "app_snapshots"
            referencedColumns: ["id"]
          },
        ]
      }
      app_snapshots: {
        Row: {
          base_shell_commit: string
          created_at: string
          dependency_lock_hash: string
          id: string
          parent_snapshot_id: string | null
          request_summary: string | null
          runtime_manifest_hash: string | null
          runtime_version: string
          snapshot_manifest_hash: string | null
          source_manifest_hash: string
          status: string
          user_id: string
        }
        Insert: {
          base_shell_commit: string
          created_at?: string
          dependency_lock_hash: string
          id?: string
          parent_snapshot_id?: string | null
          request_summary?: string | null
          runtime_manifest_hash?: string | null
          runtime_version: string
          snapshot_manifest_hash?: string | null
          source_manifest_hash: string
          status: string
          user_id: string
        }
        Update: {
          base_shell_commit?: string
          created_at?: string
          dependency_lock_hash?: string
          id?: string
          parent_snapshot_id?: string | null
          request_summary?: string | null
          runtime_manifest_hash?: string | null
          runtime_version?: string
          snapshot_manifest_hash?: string | null
          source_manifest_hash?: string
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "app_snapshots_parent_snapshot_id_fkey"
            columns: ["parent_snapshot_id"]
            isOneToOne: false
            referencedRelation: "app_snapshots"
            referencedColumns: ["id"]
          },
        ]
      }
      builds: {
        Row: {
          channel: string
          created_at: string
          dependency_lock_hash: string
          eas_update_group_id: string | null
          error_code: string | null
          expected_group_id: string | null
          id: string
          logs_url: string | null
          operation: string
          platform: string
          public_env: Json
          publication_plan: Json | null
          publication_result: Json | null
          publication_state: string
          runtime_version: string
          shell_commit: string
          snapshot_id: string
          source_build_id: string | null
          status: string
          test_render_failure: boolean
          updated_at: string
          user_id: string
        }
        Insert: {
          channel?: string
          created_at?: string
          dependency_lock_hash: string
          eas_update_group_id?: string | null
          error_code?: string | null
          expected_group_id?: string | null
          id?: string
          logs_url?: string | null
          operation?: string
          platform?: string
          public_env?: Json
          publication_plan?: Json | null
          publication_result?: Json | null
          publication_state?: string
          runtime_version: string
          shell_commit: string
          snapshot_id: string
          source_build_id?: string | null
          status: string
          test_render_failure?: boolean
          updated_at?: string
          user_id: string
        }
        Update: {
          channel?: string
          created_at?: string
          dependency_lock_hash?: string
          eas_update_group_id?: string | null
          error_code?: string | null
          expected_group_id?: string | null
          id?: string
          logs_url?: string | null
          operation?: string
          platform?: string
          public_env?: Json
          publication_plan?: Json | null
          publication_result?: Json | null
          publication_state?: string
          runtime_version?: string
          shell_commit?: string
          snapshot_id?: string
          source_build_id?: string | null
          status?: string
          test_render_failure?: boolean
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "builds_snapshot_id_fkey"
            columns: ["snapshot_id"]
            isOneToOne: false
            referencedRelation: "app_snapshots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "builds_source_build_id_fkey"
            columns: ["source_build_id"]
            isOneToOne: false
            referencedRelation: "builds"
            referencedColumns: ["id"]
          },
        ]
      }
      jobs: {
        Row: {
          attempt: number
          available_at: string
          created_at: string
          id: string
          locked_at: string | null
          locked_by: string | null
          payload: Json
          status: string
          type: string
          updated_at: string
          user_id: string
        }
        Insert: {
          attempt?: number
          available_at?: string
          created_at?: string
          id?: string
          locked_at?: string | null
          locked_by?: string | null
          payload?: Json
          status: string
          type: string
          updated_at?: string
          user_id: string
        }
        Update: {
          attempt?: number
          available_at?: string
          created_at?: string
          id?: string
          locked_at?: string | null
          locked_by?: string | null
          payload?: Json
          status?: string
          type?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      request_clarifications: {
        Row: {
          answer: string | null
          answered_at: string | null
          awaiting_until: string
          created_at: string
          reasons: string[]
          request_id: string
          user_id: string
        }
        Insert: {
          answer?: string | null
          answered_at?: string | null
          awaiting_until: string
          created_at?: string
          reasons: string[]
          request_id: string
          user_id: string
        }
        Update: {
          answer?: string | null
          answered_at?: string | null
          awaiting_until?: string
          created_at?: string
          reasons?: string[]
          request_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "request_clarifications_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: true
            referencedRelation: "agent_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      request_events: {
        Row: {
          code: string
          created_at: string
          id: number
          request_id: string
          user_id: string
        }
        Insert: {
          code: string
          created_at?: string
          id?: never
          request_id: string
          user_id: string
        }
        Update: {
          code?: string
          created_at?: string
          id?: never
          request_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "request_events_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "agent_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      user_apps: {
        Row: {
          active_runtime_version: string
          updated_at: string
          user_id: string
        }
        Insert: {
          active_runtime_version: string
          updated_at?: string
          user_id: string
        }
        Update: {
          active_runtime_version?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      answer_agent_request: {
        Args: { p_answer: string; p_request_id: string; p_user_id: string }
        Returns: undefined
      }
      cancel_agent_request: {
        Args: { p_request_id: string; p_user_id?: string }
        Returns: undefined
      }
      expire_clarifications: { Args: never; Returns: number }
      expire_clarifications_locked: { Args: never; Returns: number }
      park_agent_request: {
        Args: {
          p_job_id: string
          p_reasons: string[]
          p_ttl_seconds?: number
          p_worker_id: string
        }
        Returns: undefined
      }
      save_agent_stage: {
        Args: {
          p_config_hash: string
          p_job_id: string
          p_run_stages: Json
          p_state: Json
          p_worker_id: string
        }
        Returns: undefined
      }
      append_request_event: {
        Args: { p_code: string; p_job_id?: string; p_request_id: string; p_worker_id?: string }
        Returns: undefined
      }
      begin_build_publication: {
        Args: { p_job_id: string; p_plan: Json; p_worker_id: string }
        Returns: undefined
      }
      claim_agent_job: {
        Args: { p_worker_id: string }
        Returns: {
          attempt: number
          available_at: string
          created_at: string
          id: string
          locked_at: string | null
          locked_by: string | null
          payload: Json
          status: string
          type: string
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_build_job: {
        Args: { p_worker_id: string }
        Returns: {
          attempt: number
          available_at: string
          created_at: string
          id: string
          locked_at: string | null
          locked_by: string | null
          payload: Json
          status: string
          type: string
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      enqueue_agent_request: {
        Args: {
          p_clarify?: boolean
          p_group_id: string
          p_platform: string
          p_publish?: boolean
          p_request: string
          p_runtime: string
          p_user_id: string
        }
        Returns: string
      }
      enqueue_build: {
        Args: {
          p_expected_group_id: string
          p_platform?: string
          p_public_env?: Json
          p_snapshot_id: string
          p_source_build_id?: string
          p_test_render_failure?: boolean
        }
        Returns: string
      }
      finish_agent_job: {
        Args: {
          p_error_code?: string
          p_job_id: string
          p_snapshot_id?: string
          p_worker_id: string
        }
        Returns: undefined
      }
      finish_build_job: {
        Args: {
          p_error_code?: string
          p_job_id: string
          p_result?: Json
          p_worker_id: string
        }
        Returns: undefined
      }
      reconcile_build_publication: {
        Args: { p_build_id: string; p_result: Json }
        Returns: undefined
      }
      abandon_build_publication: {
        Args: { p_build_id: string }
        Returns: undefined
      }
      expire_stale_jobs: {
        Args: { p_lease_seconds?: number }
        Returns: number
      }
      heartbeat_job: {
        Args: { p_job_id: string; p_worker_id: string }
        Returns: undefined
      }
    }
    Enums: {
      [_ in never]: never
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
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {},
  },
} as const
