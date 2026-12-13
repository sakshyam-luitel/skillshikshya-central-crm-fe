import type { ApiCallRecording } from "@/types/leads-api";

export type CallDirection = "inbound" | "outbound" | "whatsapp";

export interface ApiCall {
  id: number;
  lead: number;
  lead_name: string;
  lead_reference_number: string | null;
  call_timestamp: string;
  direction: CallDirection;
  caller: string;
  phone_number: string;
  duration_seconds: number;
  duration_formatted: string;
  outcome: string | null;
  notes: string | null;
  recording_url: string | null;
  recording: ApiCallRecording | null;
  next_followup_at: string | null;
  next_action: string | null;
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
}

export interface CallsFilters {
  search?: string;
  direction?: CallDirection;
  created_by?: number;
  branch_id?: number;
  call_timestamp__gte?: string;
  call_timestamp__lte?: string;
}

export interface CallsParams extends CallsFilters {
  page?: number;
  page_size?: number;
  ordering?: "-call_timestamp" | "call_timestamp" | "duration_seconds" | "-duration_seconds";
}

export interface CallsSummary {
  calls: number;
  leads: number;
  talk_seconds: number;
  average_seconds: number;
  connected: number;
  connect_rate: number;
  inbound: number;
  outbound: number;
  whatsapp: number;
  calls_per_day: { date: string; calls: number }[];
  top_callers: { caller_id: number | null; name: string; calls: number }[];
}

export interface ApiCallBranch {
  id: number;
  name: string;
  code: string;
}
