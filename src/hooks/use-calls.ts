import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiErrorMessage } from "@/lib/api";
import { callsService } from "@/services/calls.service";
import type { CallsFilters, CallsParams } from "@/types/calls";

export function useCalls(params: CallsParams, enabled = true) {
  return useQuery({
    queryKey: ["calls", "list", params],
    queryFn: () => callsService.list(params),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useCallsSummary(params: CallsFilters, enabled = true) {
  return useQuery({
    queryKey: ["calls", "summary", params],
    queryFn: () => callsService.summary(params),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useCallBranches(enabled = true) {
  return useQuery({
    queryKey: ["calls", "branches"],
    queryFn: () => callsService.branches(),
    enabled,
    staleTime: 5 * 60 * 1000,
  });
}

export function useExportCalls() {
  return useMutation({
    mutationFn: (filters: CallsFilters) => callsService.exportCsv(filters),
    onError: (error) => toast.error(apiErrorMessage(error, "Couldn't export calls")),
  });
}
