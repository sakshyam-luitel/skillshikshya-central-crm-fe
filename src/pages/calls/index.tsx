import {
  ArrowDown,
  ArrowUp,
  Download,
  FilterX,
  MessageCircle,
  PhoneIncoming,
  PhoneOutgoing,
  Plus,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { DailyBarChart, type DailyDatum } from "@/components/charts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/context/auth";
import { useRole } from "@/context/role";
import { useCallBranches, useCalls, useCallsSummary, useExportCalls } from "@/hooks/use-calls";
import { useUsers } from "@/hooks/use-users";
import { apiErrorMessage } from "@/lib/api";
import { formatDateTime, formatDuration, formatPhone } from "@/lib/leads-format";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { cn } from "@/lib/utils";
import { CallDetailSheet } from "@/pages/calls/call-detail-sheet";
import { LogCallDialog } from "@/pages/leads/components/log-call-dialog";
import { OutcomeBadge } from "@/pages/leads/components/lead-badges";
import { CallRecordingPlayer } from "@/pages/leads/components/voice-notes";
import type { ApiCall, CallsFilters, CallsParams } from "@/types/calls";

const PAGE_SIZE = 20;
const DEFAULT_ORDERING: CallsParams["ordering"] = "-call_timestamp";

function localDay(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function shiftedDay(isoDay: string, delta: number) {
  const [year, month, day] = isoDay.split("-").map(Number);
  const date = new Date(year, month - 1, day + delta);
  return localDay(date);
}

/** Build a local wall-clock ISO string with the browser's explicit UTC offset. */
function localDateTime(isoDay: string, endOfDay = false) {
  const [year, month, day] = isoDay.split("-").map(Number);
  const date = new Date(
    year,
    month - 1,
    day,
    endOfDay ? 23 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 999 : 0,
  );
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0");
  const minutes = String(Math.abs(offset) % 60).padStart(2, "0");
  const time = endOfDay ? "23:59:59.999" : "00:00:00.000";
  return `${isoDay}T${time}${sign}${hours}:${minutes}`;
}

function Kpi({
  label,
  value,
  sub,
  loading,
}: {
  label: string;
  value: string | number;
  sub?: string;
  loading: boolean;
}) {
  return (
    <Card className="gap-2 py-5">
      <CardHeader>
        <CardDescription className="text-sm text-neutral-500">{label}</CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-8 w-24" />
        ) : (
          <>
            <p className="text-2xl font-semibold tabular-nums">{value}</p>
            {sub && <p className="text-muted-foreground mt-1 text-xs">{sub}</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function TopCallers({
  callers,
  loading,
}: {
  callers: { caller_id: number | null; name: string; calls: number }[];
  loading: boolean;
}) {
  const maxCalls = Math.max(1, ...callers.map((caller) => caller.calls));
  if (loading) return <Skeleton className="h-40 w-full" />;
  if (!callers.length) {
    return <p className="text-muted-foreground grid min-h-40 place-items-center text-sm">No calls match these filters.</p>;
  }
  return (
    <ol className="space-y-3">
      {callers.map((caller, index) => (
        <li key={caller.caller_id ?? "unknown"}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate">
              <span className="text-muted-foreground mr-2 tabular-nums">{index + 1}.</span>
              {caller.name}
            </span>
            <span className="shrink-0 font-semibold tabular-nums">
              {caller.calls} {caller.calls === 1 ? "call" : "calls"}
            </span>
          </div>
          <div className="bg-secondary h-2 overflow-hidden rounded-full">
            <div className="bg-brand h-full rounded-full" style={{ width: `${(caller.calls / maxCalls) * 100}%` }} />
          </div>
        </li>
      ))}
    </ol>
  );
}

function SortHeader({
  label,
  field,
  ordering,
  onSort,
}: {
  label: string;
  field: "call_timestamp" | "duration_seconds";
  ordering: CallsParams["ordering"];
  onSort: (field: "call_timestamp" | "duration_seconds") => void;
}) {
  const active = ordering?.replace("-", "") === field;
  const descending = ordering?.startsWith("-") ?? false;
  const Icon = active ? (descending ? ArrowDown : ArrowUp) : null;
  return (
    <TableHead>
      <Button
        variant="ghost"
        size="sm"
        className="-ml-2 h-8 px-2"
        aria-label={`Sort by ${label}${active ? (descending ? ", descending" : ", ascending") : ""}`}
        onClick={() => onSort(field)}
      >
        {label}
        {Icon && <Icon aria-hidden className="size-3.5" />}
      </Button>
    </TableHead>
  );
}

function CallRow({ call, onOpen }: { call: ApiCall; onOpen: (call: ApiCall) => void }) {
  const outbound = call.direction === "outbound";
  const whatsapp = call.direction === "whatsapp";
  const DirectionIcon = whatsapp ? MessageCircle : outbound ? PhoneOutgoing : PhoneIncoming;
  return (
    <TableRow
      tabIndex={0}
      className="cursor-pointer"
      onClick={() => onOpen(call)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(call);
        }
      }}
      aria-label={`Call with ${call.lead_name}, ${call.direction}, ${formatDateTime(call.call_timestamp)}`}
    >
      <TableCell className="whitespace-nowrap">{formatDateTime(call.call_timestamp)}</TableCell>
      <TableCell className="whitespace-nowrap">
        <span className="inline-flex items-center gap-1.5">
          <DirectionIcon className={cn("size-4", outbound ? "text-brand" : "text-emerald-600")} />
          {whatsapp ? "WhatsApp" : outbound ? "Outbound" : "Inbound"}
        </span>
      </TableCell>
      <TableCell>
        <Link
          to={`/leads/${call.lead}`}
          className="font-semibold hover:underline"
          onClick={(event) => event.stopPropagation()}
        >
          {call.lead_name}
        </Link>
        <p className="text-muted-foreground font-mono text-xs">{call.lead_reference_number || "—"}</p>
      </TableCell>
      <TableCell className="whitespace-nowrap">{call.phone_number ? formatPhone(call.phone_number) : "—"}</TableCell>
      <TableCell className="whitespace-nowrap">{call.created_by_name || "—"}</TableCell>
      <TableCell className="whitespace-nowrap font-mono tabular-nums">{call.duration_formatted}</TableCell>
      <TableCell>{call.outcome ? <OutcomeBadge outcome={call.outcome} /> : "—"}</TableCell>
      <TableCell>
        {call.recording ? (
          <span onClick={(event) => event.stopPropagation()}>
            <CallRecordingPlayer leadId={call.lead} callId={call.id} seconds={call.recording.duration_seconds} />
          </span>
        ) : call.recording_url ? (
          <a
            href={call.recording_url}
            target="_blank"
            rel="noreferrer"
            className="text-brand hover:underline"
            onClick={(event) => event.stopPropagation()}
          >
            Recording
          </a>
        ) : (
          "—"
        )}
      </TableCell>
    </TableRow>
  );
}

export default function CallsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const { can } = useRole();
  const isStaff = !!user?.is_staff;
  const searchParam = searchParams.get("search") ?? "";
  const [searchText, setSearchText] = useState(searchParam);
  const debouncedSearch = useDebouncedValue(searchText.trim(), 300);
  const lastSearchParam = useRef(searchParam);
  const [adding, setAdding] = useState(false);
  const [selectedCall, setSelectedCall] = useState<ApiCall | null>(null);

  useEffect(() => {
    if (lastSearchParam.current !== searchParam) {
      lastSearchParam.current = searchParam;
      setSearchText(searchParam);
    }
  }, [searchParam]);

  useEffect(() => {
    if (lastSearchParam.current !== searchParam || debouncedSearch !== searchText.trim()) return;
    if (debouncedSearch === searchParam) return;
    lastSearchParam.current = debouncedSearch;
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (debouncedSearch) next.set("search", debouncedSearch);
      else next.delete("search");
      next.delete("page");
      return next;
    }, { replace: true });
  }, [debouncedSearch, searchParam, searchText, setSearchParams]);

  const from = searchParams.get("date_from") ?? "";
  const to = searchParams.get("date_to") ?? "";
  const range = searchParams.get("range") ?? (from || to ? "custom" : "all");
  const direction = searchParams.get("direction") ?? "all";
  const createdBy = searchParams.get("created_by") ?? "all";
  const branchId = searchParams.get("branch_id") ?? "all";
  const ordering = (searchParams.get("ordering") as CallsParams["ordering"] | null) ?? DEFAULT_ORDERING;
  const page = Math.max(1, Number(searchParams.get("page") || "1") || 1);
  const users = useUsers(1, 100, "", true);
  const branches = useCallBranches(isStaff);
  const exportCalls = useExportCalls();

  function updateParams(
    updates: Record<string, string | null>,
    resetPage = true,
    replace = false,
  ) {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(updates)) {
        if (value == null || value === "") next.delete(key);
        else next.set(key, value);
      }
      if (resetPage) next.delete("page");
      return next;
    }, { replace });
  }

  const filters: CallsFilters = useMemo(() => {
    const result: CallsFilters = {};
    if (searchParam) result.search = searchParam;
    if (direction !== "all") result.direction = direction as CallsFilters["direction"];
    if (createdBy !== "all") result.created_by = Number(createdBy);
    if (isStaff && branchId !== "all") result.branch_id = Number(branchId);
    if (from) result.call_timestamp__gte = localDateTime(from);
    if (to) result.call_timestamp__lte = localDateTime(to, true);
    return result;
  }, [searchParam, direction, createdBy, isStaff, branchId, from, to]);

  const listParams: CallsParams = { ...filters, page, page_size: PAGE_SIZE, ordering };
  const list = useCalls(listParams);
  const summary = useCallsSummary(filters);
  const rows = list.data?.results ?? [];
  const count = list.data?.count ?? 0;
  const callsPerDay: DailyDatum[] = (summary.data?.calls_per_day ?? []).map(({ date, calls }) => ({
    date,
    value: calls,
  }));
  const hasFilters = !!(
    searchParam || direction !== "all" || createdBy !== "all" ||
    (isStaff && branchId !== "all") || from || to
  );

  function chooseRange(value: string) {
    if (value === "all") {
      updateParams({ range: null, date_from: null, date_to: null });
      return;
    }
    if (value === "custom") {
      updateParams({ range: "custom" });
      return;
    }
    const today = localDay(new Date());
    const firstOfMonth = `${today.slice(0, 7)}-01`;
    const start = value === "today"
      ? today
      : value === "last7"
        ? shiftedDay(today, -6)
        : firstOfMonth;
    updateParams({ range: value, date_from: start, date_to: today });
  }

  function changeCustomDate(key: "date_from" | "date_to", value: string) {
    updateParams({ range: "custom", [key]: value || null });
  }

  function changePage(nextPage: number) {
    updateParams({ page: nextPage === 1 ? null : String(nextPage) }, false);
  }

  function sortBy(field: "call_timestamp" | "duration_seconds") {
    const next = ordering === field ? `-${field}` : field;
    updateParams({ ordering: next }, false);
  }

  function clearFilters() {
    setSearchText("");
    lastSearchParam.current = "";
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const key of ["search", "direction", "created_by", "branch_id", "range", "date_from", "date_to", "ordering", "page"]) {
        next.delete(key);
      }
      return next;
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl leading-8 font-semibold tracking-[-0.48px]">Calls</h1>
          <p className="font-general-sans mt-1 leading-5 text-[#4a5565]">
            Call activity across your team.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => exportCalls.mutate(filters)} loading={exportCalls.isPending}>
            <Download /> Export CSV
          </Button>
          {can("leads.log_activity") && (
            <Button aria-keyshortcuts="N" variant="brand" onClick={() => setAdding(true)}>
              <Plus /> Add call
            </Button>
          )}
        </div>
      </div>

      <LogCallDialog open={adding} onClose={() => setAdding(false)} pickLead />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi
          label="Total calls"
          value={summary.data?.calls ?? 0}
          sub={`${summary.data?.outbound ?? 0} outbound · ${summary.data?.inbound ?? 0} inbound${summary.data?.whatsapp ? ` · ${summary.data.whatsapp} WhatsApp` : ""}`}
          loading={summary.isLoading}
        />
        <Kpi
          label="Talk time"
          value={summary.data?.talk_seconds ? formatDuration(summary.data.talk_seconds) : "0 min"}
          loading={summary.isLoading}
        />
        <Kpi
          label="Average duration"
          value={summary.data?.average_seconds ? formatDuration(summary.data.average_seconds) : "0 sec"}
          loading={summary.isLoading}
        />
        <Kpi
          label="Connect rate"
          value={`${summary.data?.connect_rate ?? 0}%`}
          sub={`${summary.data?.connected ?? 0} connected calls`}
          loading={summary.isLoading}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Calls per day</CardTitle>
            <CardDescription>Call dates use Nepal time</CardDescription>
          </CardHeader>
          <CardContent>
            {summary.isLoading ? (
              <Skeleton className="h-52 w-full" />
            ) : (
              <DailyBarChart data={callsPerDay} unit={["call", "calls"]} emptyText="No calls match these filters." />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Top callers</CardTitle>
            <CardDescription>Ranked by number of calls</CardDescription>
          </CardHeader>
          <CardContent>
            <TopCallers callers={summary.data?.top_callers ?? []} loading={summary.isLoading} />
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full min-w-0 flex-1 sm:min-w-[13rem]">
          <Search className="text-muted-foreground absolute top-2.5 left-3 size-4" />
          <Input
            aria-label="Search calls"
            placeholder="Search lead, phone, caller, or notes"
            className="pl-9"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
          />
        </div>
        <Select value={range} onValueChange={chooseRange}>
          <SelectTrigger aria-label="Date range" className="w-full sm:w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Any date</SelectItem>
            <SelectItem value="today">Today</SelectItem>
            <SelectItem value="last7">Last 7 days</SelectItem>
            <SelectItem value="month">This month</SelectItem>
            <SelectItem value="custom">Custom</SelectItem>
          </SelectContent>
        </Select>
        {range === "custom" && (
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <Input
              aria-label="Date from"
              type="date"
              className="min-w-0 flex-1 sm:w-36"
              value={from}
              max={to || undefined}
              onChange={(event) => changeCustomDate("date_from", event.target.value)}
            />
            <span className="text-muted-foreground text-sm">to</span>
            <Input
              aria-label="Date to"
              type="date"
              className="min-w-0 flex-1 sm:w-36"
              value={to}
              min={from || undefined}
              onChange={(event) => changeCustomDate("date_to", event.target.value)}
            />
          </div>
        )}
        <Select value={direction} onValueChange={(value) => updateParams({ direction: value === "all" ? null : value })}>
          <SelectTrigger aria-label="Direction" className="w-full sm:w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All directions</SelectItem>
            <SelectItem value="outbound">Outbound</SelectItem>
            <SelectItem value="inbound">Inbound</SelectItem>
            <SelectItem value="whatsapp">WhatsApp</SelectItem>
          </SelectContent>
        </Select>
        <Select value={createdBy} onValueChange={(value) => updateParams({ created_by: value === "all" ? null : value })}>
          <SelectTrigger aria-label="Logged by" className="w-full sm:w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Everyone</SelectItem>
            {(users.data?.results ?? []).map((person) => (
              <SelectItem key={person.id} value={String(person.id)}>{person.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isStaff && (
          <Select value={branchId} onValueChange={(value) => updateParams({ branch_id: value === "all" ? null : value })}>
            <SelectTrigger aria-label="Branch" className="w-full sm:w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All branches</SelectItem>
              {(branches.data?.results ?? []).map((branch) => (
                <SelectItem key={branch.id} value={String(branch.id)}>{branch.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Button variant="outline" disabled={!hasFilters} onClick={clearFilters}>
          <FilterX /> Clear filters
        </Button>
      </div>

      {list.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4">
          <p className="text-sm text-destructive">{apiErrorMessage(list.error, "Couldn't load calls")}</p>
          <Button variant="outline" size="sm" onClick={() => void list.refetch()}>Retry</Button>
        </div>
      )}

      <div className="bg-card overflow-hidden rounded-lg border">
        <div className="overflow-x-auto">
          <Table className="min-w-[900px]">
            <TableHeader>
              <TableRow>
                <SortHeader label="When" field="call_timestamp" ordering={ordering} onSort={sortBy} />
                <TableHead>Direction</TableHead>
                <TableHead>Lead</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>Logged by</TableHead>
                <SortHeader label="Duration" field="duration_seconds" ordering={ordering} onSort={sortBy} />
                <TableHead>Outcome</TableHead>
                <TableHead>Recording</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.isLoading && !list.data &&
                Array.from({ length: 5 }).map((_, index) => (
                  <TableRow key={index}>
                    <TableCell colSpan={8}><Skeleton className="h-6 w-full" /></TableCell>
                  </TableRow>
                ))}
              {!list.isLoading && !list.isError && rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} className="text-muted-foreground py-14 text-center">
                    {hasFilters ? "No calls match these filters." : "No calls yet."}
                  </TableCell>
                </TableRow>
              )}
              {rows.map((call) => (
                <CallRow key={call.id} call={call} onOpen={setSelectedCall} />
              ))}
            </TableBody>
          </Table>
        </div>
        {count > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
            <span className="text-muted-foreground text-sm">
              Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, count)} of {count}
            </span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1 || list.isFetching} onClick={() => changePage(page - 1)}>
                Previous
              </Button>
              <span className="text-muted-foreground text-sm">Page {page} of {Math.max(1, Math.ceil(count / PAGE_SIZE))}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= Math.ceil(count / PAGE_SIZE) || list.isFetching}
                onClick={() => changePage(page + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </div>

      <CallDetailSheet call={selectedCall} onClose={() => setSelectedCall(null)} />
    </div>
  );
}
