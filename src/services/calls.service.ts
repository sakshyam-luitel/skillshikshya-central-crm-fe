import { api } from "@/lib/api";
import type { Paginated } from "@/types";
import type { ApiCall, ApiCallBranch, CallsFilters, CallsParams, CallsSummary } from "@/types/calls";

/** Drops empty values so they don't reach the query string. */
function clean(params: object) {
  return Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ""),
  );
}

/** Calls across every lead, newest first. */
export const callsService = {
  async list(params: CallsParams) {
    const { data } = await api.get<Paginated<ApiCall>>("/calls/", { params: clean(params) });
    return data;
  },
  async branches() {
    const { data } = await api.get<Paginated<ApiCallBranch>>("/branches/", {
      params: { page: 1, page_size: 100, is_active: true, ordering: "name" },
    });
    return data;
  },
  async summary(params: CallsFilters) {
    const { data } = await api.get<CallsSummary>("/calls/summary/", { params: clean(params) });
    return data;
  },
  async exportCsv(params: CallsFilters) {
    const { data } = await api.get<Blob>("/calls/export/", {
      params: clean(params),
      responseType: "blob",
    });
    const url = URL.createObjectURL(data);
    const link = document.createElement("a");
    const date = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kathmandu",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    link.href = url;
    link.download = `calls-${date}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  },
};
