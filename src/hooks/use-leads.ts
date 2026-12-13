import {
  keepPreviousData,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/context/auth";
import { apiErrorMessage } from "@/lib/api";
import { celebrate } from "@/lib/celebrate";
import { isOrigin } from "@/lib/lead-origin";
import { phoneMatchOf } from "@/lib/phone-match";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import {
  adaptApiCall,
  adaptApiActivity,
  adaptApiCourseInterest,
  adaptApiEnrollment,
  adaptApiFollowup,
  adaptApiLead,
  adaptApiLeadToListItem,
  adaptApiPayment,
  leadDisplayName,
} from "@/data/lead-adapters";
import { globalListsService } from "@/services/global-lists.service";
import { leadsService, type LeadListParams } from "@/services/leads.service";
import { studentsService } from "@/services/students.service";
import type {
  ApiAdjustmentKind,
  ApiEnrollment,
  ApiEnrollmentHistory,
  ApiEnrollmentPayload,
  ApiEnrollmentStatus,
  ApiFollowup,
  ApiLeadActivity,
  ApiLeadCall,
  ApiLeadDocument,
  ApiLeadPayload,
  ApiPayment,
  ApiPaymentPayload,
  ApiSeatAction,
  ApiSeatActionBody,
  ApiDuePart,
  ApiFirstPayment,
  ApiLeadImportOptions,
  EnrollmentListParams,
  PaymentListParams,
  ApiTransferPreview,
  ApiTransferResult,
} from "@/types/leads-api";
import type { ApiInvoice } from "@/types/invoices";
import { type Lead, type LeadListItem, type LeadTab, tabAction } from "@/types/leads";
import type { LeadFilterState } from "@/pages/leads/components/lead-filters";

const EMPTY_PAGE = { count: 0, next: null, previous: null, results: [] };

/* ------------------------------------------------- filter translation */

export function buildApiParams(
  f: LeadFilterState,
  page: number,
  pageSize: number,
  ordering: string,
): LeadListParams {
  const p: LeadListParams = { page, page_size: pageSize, ordering };
  if (f.search.trim()) p.search = f.search.trim();
  if (f.status !== "all") p.status = Number(f.status);
  if (f.source !== "all") p.source = Number(f.source);
  if (f.priority !== "all") p.priority = Number(f.priority);
  if (f.course !== "all") p.primary_course = Number(f.course);
  if (f.assignedTo !== "all") {
    p.assigned_counselor = Number(f.assignedTo);
  }
  if (f.overdueOnly) p.next_followup_at__lte = new Date().toISOString();
  // Date-only created filters — the backend's `from_date`/`to_date` and
  // `created_date` are inclusive whole days, so no timezone juggling is needed.
  if (f.createdDate) p.created_date = f.createdDate;
  if (f.dateFrom) p.from_date = f.dateFrom;
  if (f.dateTo) p.to_date = f.dateTo;
  if (f.enrollment !== "all") p.enrollment_status = f.enrollment;
  if (isOrigin(f.origin)) p.origin = f.origin;
  return p;
}

/* ------------------------------------------------------------- list hook */

export interface LeadsListResult {
  items: LeadListItem[];
  count: number;
  isLoading: boolean;
  isFetching: boolean;
}

/** Counts for the lead list cards, over every lead the user can see. */
export function useLeadSummary(enabled = true) {
  return useQuery({
    queryKey: ["leads", "summary"],
    queryFn: () => leadsService.summary(),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** The list filter for a lead tab (students are in none of them); no tab: every lead. */
export function tabParams(tab?: LeadTab): Pick<LeadListParams, "responded" | "dead" | "action"> {
  if (tab === "dead") return { dead: true };
  const action = tabAction(tab);
  if (action != null) return { action };
  if (tab === "responded") return { responded: true };
  if (tab === "new") return { responded: false };
  return {};
}

export function useLeadsList(
  filters: LeadFilterState,
  page: number,
  pageSize: number,
  ordering = "-created_at",
  tab?: LeadTab,
): LeadsListResult {
  const apiParams = { ...buildApiParams(filters, page, pageSize, ordering), ...tabParams(tab) };

  const query = useQuery({
    queryKey: ["leads", "list", apiParams],
    queryFn: () => leadsService.list(apiParams),
    placeholderData: keepSameTab(tab),
  });

  return {
    items: (query.data?.results ?? []).map(adaptApiLeadToListItem),
    count: query.data?.count ?? 0,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
  };
}

/**
 * Keep showing the last page while the next one loads, but only within one
 * tab: another tab's rows or count never stand in for this tab's.
 */
function keepSameTab<T>(tab?: LeadTab) {
  const wanted = tabSignature(tabParams(tab));
  return (previous: T | undefined, previousQuery?: { queryKey: readonly unknown[] }) => {
    const params = previousQuery?.queryKey[2] as LeadListParams | undefined;
    return params && tabSignature(params) === wanted ? previous : undefined;
  };
}

function tabSignature({ responded, dead, action }: Pick<LeadListParams, "responded" | "dead" | "action">) {
  return `${responded ?? ""}|${dead ?? ""}|${action ?? ""}`;
}

/** How many leads each tab holds with these filters, for the tab labels. */
export function useLeadCounts(filters: LeadFilterState, tabs: LeadTab[]) {
  const results = useQueries({
    queries: tabs.map((tab) => {
      const apiParams = { ...buildApiParams(filters, 1, 1, "-created_at"), ...tabParams(tab) };
      return {
        queryKey: ["leads", "list", apiParams],
        queryFn: () => leadsService.list(apiParams),
        placeholderData: keepSameTab<Awaited<ReturnType<typeof leadsService.list>>>(tab),
      };
    }),
  });
  return Object.fromEntries(tabs.map((tab, i) => [tab, results[i]?.data?.count])) as Partial<Record<LeadTab, number>>;
}

/* ----------------------------------------------------------- detail hook */

export interface LeadDetailResult {
  lead: Lead | undefined;
  documents: ApiLeadDocument[];
  isLoading: boolean;
  notFound: boolean;
}

export function useLead(routeId?: string): LeadDetailResult {
  const numId = routeId && /^\d+$/.test(routeId) ? Number(routeId) : NaN;
  const { hasPerm } = useAuth();

  const query = useQuery({
    queryKey: ["lead", "detail", routeId],
    enabled: !Number.isNaN(numId),
    queryFn: async () => {
      // Each part loads only with its view right; without it the part is empty.
      const part = <T,>(right: string, load: () => Promise<T>) =>
        hasPerm(right) ? load().catch(() => EMPTY_PAGE) : Promise.resolve(EMPTY_PAGE);
      const [lead, calls, acts, fus, docs, interests, enrolls] = await Promise.all([
        leadsService.get(numId),
        part("lead.view_leadcall", () => leadsService.calls(numId)),
        part("lead.view_leadactivity", () => leadsService.activities(numId)),
        part("lead.view_followup", () => leadsService.followups(numId)),
        part("lead.view_leaddocument", () => leadsService.documents(numId)),
        part("lead.view_leadcourseinterest", () => leadsService.courseInterests(numId)),
        part("lead.view_enrollment", () => leadsService.enrollments(numId, { ordering: "-id" })),
      ]);
      const ui = adaptApiLead(lead);
      ui.activities = [
        ...calls.results.map(adaptApiCall),
        ...acts.results.map(adaptApiActivity),
      ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
      ui.followUps = fus.results.map(adaptApiFollowup);
      // Enquiries without a course are not course interests.
      const withCourse = interests.results.filter((ci) => ci.course != null);
      if (withCourse.length) ui.courseInterests = withCourse.map(adaptApiCourseInterest);

      // `enrollments` is ordered newest-first, so results[0] is the latest one;
      // it feeds the hero/summary. The Enrollment tab lists them all via
      // `useLeadEnrollments`.
      const latestEnr = enrolls.results[0];
      if (latestEnr) {
        ui.enrollment = adaptApiEnrollment(latestEnr);
        const pays = await part("lead.view_payment", () =>
          leadsService.payments(numId, latestEnr.id, { ordering: "-payment_date", page_size: 100 }),
        );
        ui.payments = pays.results.map(adaptApiPayment);
      }
      return { lead: ui, documents: docs.results as ApiLeadDocument[] };
    },
  });

  return {
    lead: query.data?.lead,
    documents: query.data?.documents ?? [],
    isLoading: query.isLoading,
    notFound: !query.isLoading && !query.data,
  };
}

/* ------------------------------------------------------------ mutations */

export function useCreateLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: ApiLeadPayload) => leadsService.create(payload),
    onSuccess: (lead) => {
      toast.success(`Lead "${leadDisplayName(lead)}" created`);
      void qc.invalidateQueries({ queryKey: ["leads"] });
    },
    onError: (e) => {
      // A phone match is shown on the form itself.
      if (phoneMatchOf(e)) return;
      toast.error(apiErrorMessage(e, "Could not create lead"));
    },
  });
}

/** Leads with the typed phone number (7 digits or more). */
export function usePhoneMatch(phone: string, exclude?: number) {
  const debounced = useDebouncedValue(phone.trim(), 400);
  const digits = debounced.replace(/\D/g, "");
  return useQuery({
    queryKey: ["leads", "phone-match", debounced, exclude],
    queryFn: () => leadsService.phoneMatch(debounced, exclude),
    enabled: digits.length >= 7,
    staleTime: 30_000,
  });
}

export function useUpdateLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: ApiLeadPayload }) => leadsService.update(id, payload),
    onSuccess: () => {
      toast.success("Lead updated");
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["lead"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not update lead")),
  });
}

/* --------------------------------------------------------- recycle bin */

/** A soft-deleted lead row, with the delete metadata the bin needs to show. */
export type RecycleItem = LeadListItem & { deletedAt?: string | null };

export function useRecycleBin(page: number, pageSize: number) {
  const query = useQuery({
    queryKey: ["leads", "recycle-bin", page, pageSize],
    queryFn: () => leadsService.recycleBin({ page, page_size: pageSize }),
    placeholderData: keepPreviousData,
  });
  const items: RecycleItem[] = (query.data?.results ?? []).map((l) => ({
    ...adaptApiLeadToListItem(l),
    deletedAt: l.deleted_at ?? null,
  }));
  return {
    items,
    count: query.data?.count ?? 0,
    isLoading: query.isLoading,
  };
}

/** Undelete a soft-deleted lead (out of the recycle bin). */
export function useRestoreLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => leadsService.restore(id),
    onSuccess: () => {
      toast.success("Lead restored");
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["students"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not restore lead")),
  });
}

/** Permanently delete a lead (staff only). Irreversible. */
export function usePurgeLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => leadsService.purge(id),
    onSuccess: () => {
      toast.success("Lead permanently deleted");
      for (const key of ["leads", "students", "enrollments", "payments", "invoices"]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not permanently delete lead")),
  });
}

export function useDeleteLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      await leadsService.remove(id);
    },
    onSuccess: () => {
      toast.success("Lead moved to recycle bin");
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["students"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not delete lead")),
  });
}

/**
 * Bulk soft-delete. The backend has no bulk endpoint (see lead-additional.md),
 * so we fan out the per-lead DELETE and report partial failures. Recoverable
 * from the recycle bin.
 */
export function useBulkDeleteLeads() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (ids: number[]) => {
      const results = await Promise.allSettled(ids.map((id) => leadsService.remove(id)));
      const failed = results.filter((r) => r.status === "rejected").length;
      return { ok: ids.length - failed, failed };
    },
    onSuccess: ({ ok, failed }) => {
      if (failed) {
        toast.warning(`Moved ${ok} to recycle bin — ${failed} could not be deleted`);
      } else {
        toast.success(`${ok} lead${ok === 1 ? "" : "s"} moved to recycle bin`);
      }
      void qc.invalidateQueries({ queryKey: ["leads"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not delete leads")),
  });
}

/**
 * Bulk assign. No bulk endpoint exists, so fan out per-lead PATCH of
 * `assigned_counselor` (same field the edit form writes) and report failures.
 */
export function useBulkAssignLeads() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ ids, counselorId }: { ids: number[]; counselorId: number }) => {
      const results = await Promise.allSettled(
        ids.map((id) => leadsService.update(id, { assigned_counselor: counselorId })),
      );
      const failed = results.filter((r) => r.status === "rejected").length;
      return { ok: ids.length - failed, failed };
    },
    onSuccess: ({ ok, failed }) => {
      if (failed) {
        toast.warning(`Assigned ${ok} — ${failed} could not be updated`);
      } else {
        toast.success(`${ok} lead${ok === 1 ? "" : "s"} assigned`);
      }
      void qc.invalidateQueries({ queryKey: ["leads"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not assign leads")),
  });
}

/** Assign (or unassign) a lead's counselor — PATCH assigned_counselor. */
export function useAssignLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, counselorId }: { id: number; counselorId: number | null }) =>
      leadsService.update(id, { assigned_counselor: counselorId }),
    onSuccess: (_data, { counselorId }) => {
      toast.success(counselorId == null ? "Lead unassigned" : "Lead assigned");
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["leads"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not assign lead")),
  });
}

export function useAddCall(
  leadId?: number,
  done: string | ((payload: Partial<ApiLeadCall>, result: ApiLeadCall) => string) = "Call logged",
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: Partial<ApiLeadCall>) => leadsService.addCall(leadId as number, payload),
    onSuccess: (data, payload) => {
      toast.success(typeof done === "function" ? done(payload, data) : done);
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["calls"] });
      void qc.invalidateQueries({ queryKey: ["call-minutes"] });
      // A next follow-up on the call becomes a follow-up.
      void qc.invalidateQueries({ queryKey: ["followups"] });
    },
    onError: (e) => {
      toast.error(apiErrorMessage(e, "Could not log call"));
      // Someone else may have become the counselor: the next try asks again.
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["leads"] });
    },
  });
}

/** Make the signed-in user the lead's counselor, before logging a call. */
export function useAssignMe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => leadsService.assignMe(id),
    onSuccess: () => {
      toast.success("You're the counselor now");
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["followups"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not assign you")),
  });
}

/** Save (or replace) a call's recording. Quiet on success: the caller says what was saved. */
export function useUploadCallRecording(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ callId, file, durationSeconds }: { callId: number; file: File; durationSeconds?: number }) =>
      leadsService.uploadCallRecording(leadId as number, callId, file, durationSeconds),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["calls"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not save the recording")),
  });
}

export function useRemoveCallRecording(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (callId: number) => leadsService.removeCallRecording(leadId as number, callId),
    onSuccess: () => {
      toast.success("Recording removed");
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["calls"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not remove the recording")),
  });
}

/** A note, WhatsApp chat or meeting on the lead's activity. */
export function useAddActivity(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: Partial<ApiLeadActivity>) => leadsService.addActivity(leadId as number, payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["leads"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not add the activity")),
  });
}

/** PATCH an existing lead call (outcome/notes/next steps). */
export function useUpdateCall(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ callId, payload }: { callId: number; payload: Partial<ApiLeadCall> }) =>
      leadsService.updateCall(leadId as number, callId, payload),
    onSuccess: () => {
      toast.success("Call updated");
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["followups"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not update call")),
  });
}

export function useAddFollowup(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: Partial<ApiFollowup>) => leadsService.addFollowup(leadId as number, payload),
    onSuccess: () => {
      toast.success("Follow-up scheduled");
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["followups"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not schedule follow-up")),
  });
}

/* ------------------------------------------- enrollments & payments (live) */
// Nested under a lead: /api/leads/{lead}/enrollments/[{id}/payments/].
// See be-mds/lead_app_enrollments_payments_api_guide.md.

/** All enrollments of one lead (newest first by default). */
export function useLeadEnrollments(leadId?: number, params: EnrollmentListParams = {}) {
  const enabled = leadId != null;
  const query = useQuery({
    queryKey: ["lead", "enrollments", leadId, params],
    enabled,
    queryFn: () => leadsService.enrollments(leadId as number, { ordering: "-id", ...params }),
    placeholderData: keepPreviousData,
  });
  return {
    enrollments: (query.data?.results ?? []) as ApiEnrollment[],
    count: query.data?.count ?? 0,
    isLoading: enabled && query.isLoading,
    isFetching: enabled && query.isFetching,
  };
}

/** Payments of one enrollment (newest first by default). */
export function useEnrollmentPayments(
  leadId?: number,
  enrollmentId?: number,
  params: PaymentListParams = {},
) {
  const enabled = leadId != null && enrollmentId != null;
  const query = useQuery({
    queryKey: ["lead", "payments", leadId, enrollmentId, params],
    enabled,
    queryFn: () =>
      leadsService.payments(leadId as number, enrollmentId as number, {
        ordering: "-payment_date",
        page_size: 100,
        ...params,
      }),
    placeholderData: keepPreviousData,
  });
  return {
    payments: (query.data?.results ?? []) as ApiPayment[],
    isLoading: enabled && query.isLoading,
  };
}

/**
 * Every payment of a lead, across all of its enrollments (newest first).
 * Shares the cache with `useEnrollmentPayments` (same query keys).
 */
export function useLeadPayments(leadId?: number) {
  const { enrollments, isLoading: enrLoading } = useLeadEnrollments(leadId);

  const queries = useQueries({
    queries: enrollments.map((e) => ({
      queryKey: ["lead", "payments", leadId, e.id, {}],
      enabled: leadId != null,
      queryFn: () =>
        leadsService.payments(leadId as number, e.id, {
          ordering: "-payment_date",
          page_size: 100,
        }),
    })),
  });

  const rows = queries
    .flatMap((q, i) =>
      (q.data?.results ?? []).map((p) => ({ payment: p as ApiPayment, enrollment: enrollments[i] })),
    )
    .sort((a, b) => +new Date(b.payment.payment_date) - +new Date(a.payment.payment_date));

  return {
    rows,
    isLoading: enrLoading || queries.some((q) => q.isLoading && q.fetchStatus !== "idle"),
  };
}

export function useAddEnrollment(leadId?: number, studentId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: ApiEnrollmentPayload) =>
      leadId == null && studentId != null
        ? studentsService.enroll(studentId, payload, { pending: true })
        : leadsService.addEnrollment(leadId as number, payload),
    onSuccess: () => {
      toast.success("Enrollment created");
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["student"] });
      void qc.invalidateQueries({ queryKey: ["students"] });
      void qc.invalidateQueries({ queryKey: ["enrollments"] });
      void qc.invalidateQueries({ queryKey: ["course-batches"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not create enrollment")),
  });
}

export function useUpdateEnrollment(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: ApiEnrollmentPayload }) =>
      leadsService.updateEnrollment(leadId as number, id, payload),
    onSuccess: () => {
      toast.success("Enrollment updated");
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["enrollments"] });
      void qc.invalidateQueries({ queryKey: ["course-batches"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not update enrollment")),
  });
}

/** Reason trail of one enrollment (who, when, what, from → to, why). */
export function useEnrollmentReminders(leadId?: number, enrollmentId?: number, load = true) {
  const enabled = leadId != null && enrollmentId != null && load;
  const query = useQuery({
    queryKey: ["lead", "reminders", leadId, enrollmentId],
    enabled,
    queryFn: () => leadsService.enrollmentReminders(leadId as number, enrollmentId as number),
  });
  return { reminders: query.data?.results ?? [], isLoading: enabled && query.isLoading };
}

export function useEnrollmentHistory(leadId?: number, enrollmentId?: number, load = true) {
  const enabled = leadId != null && enrollmentId != null && load;
  const query = useQuery({
    queryKey: ["lead", "history", leadId, enrollmentId],
    enabled,
    queryFn: () => leadsService.enrollmentHistory(leadId as number, enrollmentId as number),
  });
  return {
    history: (query.data?.results ?? []) as ApiEnrollmentHistory[],
    isLoading: enabled && query.isLoading,
  };
}

/** Add a money entry (extra charge, discount, write-off, refund) with a reason. */
export function useAddAdjustment(leadId?: number, enrollmentId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { kind: ApiAdjustmentKind; amount: string; reason: string }) =>
      leadsService.addAdjustment(leadId as number, enrollmentId as number, payload),
    onSuccess: (data) => {
      toast.success(`${data.kind_display} added`);
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["enrollments"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not add the money entry")),
  });
}

/** Confirm a pending enrollment: the lead becomes a student and gets the fee invoice. */
/** Keys an enrollment's confirm touches: it takes a seat and may record a payment. */
const CONFIRM_KEYS = ["lead", "leads", "enrollments", "invoices", "students", "student", "course-batches", "payments"];

/**
 * Add an enrollment and confirm it with the first payment, in one step.
 * With no lead, the student's (a student added by hand gets one made).
 */
export function useEnroll(leadId?: number, studentId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      payload,
      firstPayment,
      dueDates,
    }: {
      payload: ApiEnrollmentPayload;
      firstPayment?: ApiFirstPayment;
      dueDates?: ApiDuePart[];
    }) =>
      leadId == null && studentId != null
        ? studentsService.enroll(studentId, payload, { firstPayment, dueDates })
        : leadsService.enroll(leadId as number, payload, firstPayment, dueDates),
    onSuccess: () => {
      toast.success("Enrollment confirmed");
      celebrate("big");
      for (const key of CONFIRM_KEYS) void qc.invalidateQueries({ queryKey: [key] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not confirm the enrollment")),
  });
}

export function useConfirmEnrollment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      leadId,
      id,
      dueDates,
      firstPayment,
      soldBy,
    }: {
      leadId: number;
      id: number;
      dueDates?: ApiDuePart[];
      firstPayment?: ApiFirstPayment;
      soldBy?: number;
    }) => leadsService.confirmEnrollment(leadId, id, dueDates, firstPayment, soldBy),
    onSuccess: () => {
      toast.success("Enrollment confirmed");
      celebrate("big");
      // Confirm also takes a seat and may record the first payment.
      for (const key of [
        "lead",
        "leads",
        "enrollments",
        "invoices",
        "students",
        "course-batches",
        "payments",
      ]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not confirm the enrollment")),
  });
}

/** Credit a confirmed sale to another agent, with a reason. */
export function useChangeAgent(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, soldBy, reason }: { id: number; soldBy: number; reason: string }) =>
      leadsService.changeAgent(leadId as number, id, soldBy, reason),
    onSuccess: (data) => {
      toast.success(`Counselor changed to ${data.sold_by_name ?? "—"}`);
      for (const key of ["lead", "enrollments", "reports"]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not change the counselor")),
  });
}

/** Change the due dates of an enrollment, with a reason. */
export function useSetDueDates(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, dueDates, reason }: { id: number; dueDates: ApiDuePart[]; reason: string }) =>
      leadsService.setDueDates(leadId as number, id, dueDates, reason),
    onSuccess: () => {
      toast.success("Due dates changed");
      for (const key of ["lead", "enrollments", "reports"]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not change the due dates")),
  });
}

/** Make a new fee invoice after the old one was cancelled. */
export function useMakeFeeInvoice(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => leadsService.makeFeeInvoice(leadId as number, id),
    onSuccess: (invoice) => {
      toast.success("Fee invoice created", { description: invoice.invoice_number });
      for (const key of ["lead", "enrollments", "invoices"]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not create the fee invoice")),
  });
}

/** Email the student a payment reminder now. */
export function useSendReminder(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => leadsService.sendReminder(leadId as number, id),
    onSuccess: (res) => {
      toast.success("Reminder sent", { description: res.to });
      void qc.invalidateQueries({ queryKey: ["lead"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not send the reminder")),
  });
}

const SEAT_DONE: Record<ApiSeatAction, string> = {
  join: "Added to batch",
  move: "Batch changed",
  pause: "Enrollment paused",
  resume: "Enrollment resumed",
  "change-shift": "Shift changed",
};

/** Join batch, Move, Pause or Resume. Each needs a reason and adds a seat history row. */
export function useSeatAction(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, body }: { id: number; action: ApiSeatAction; body: ApiSeatActionBody }) =>
      leadsService.seatAction(leadId as number, id, action, body),
    onSuccess: (data, vars) => {
      toast.success(SEAT_DONE[vars.action], {
        description: data.current_batch_name ?? undefined,
      });
      for (const key of ["lead", "enrollments", "course-batches", "teams"]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not change the seat")),
  });
}

/** Cancel or reinstate an enrollment. Both need a reason and add a history row. */
export function useEnrollmentStatusAction(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      action,
      reason,
      voidPayments = false,
    }: {
      id: number;
      action: "cancel" | "reinstate";
      reason: string;
      voidPayments?: boolean;
    }) =>
      action === "cancel"
        ? leadsService.cancelEnrollment(leadId as number, id, reason, voidPayments)
        : leadsService.reinstateEnrollment(leadId as number, id, reason),
    onSuccess: (_data, vars) => {
      toast.success(vars.action === "cancel" ? "Enrollment cancelled" : "Enrollment reinstated");
      // Cancel frees the seat (the Teams licence then shows "Action required"),
      // may void the money, and takes the student off the Students list.
      for (const key of [
        "lead", "leads", "enrollments", "course-batches", "teams", "students", "payments", "invoices",
      ]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not update the enrollment")),
  });
}

/** Change status: active, completed, dropped out… Dropping out or transferring frees the seat. */
export function useChangeEnrollmentStatus(leadId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status, reason }: { id: number; status: ApiEnrollmentStatus; reason: string }) =>
      leadsService.changeEnrollmentStatus(leadId as number, id, status, reason),
    onSuccess: () => {
      toast.success("Status changed");
      for (const key of ["lead", "leads", "enrollments", "course-batches", "teams", "students"]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not change the status")),
  });
}

export function useAddPayment(leadId?: number, enrollmentId?: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: ApiPaymentPayload) =>
      leadsService.addPayment(leadId as number, enrollmentId as number, payload),
    onSuccess: () => {
      toast.success("Payment recorded");
      celebrate("small");
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["enrollments"] });
      void qc.invalidateQueries({ queryKey: ["payments"] });
      // A successful payment generates a receipt invoice server-side.
      void qc.invalidateQueries({ queryKey: ["invoices"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not record payment")),
  });
}

/**
 * Confirm a pending payment (issues its receipt), void one with a reason, or
 * make a new receipt after the old one was cancelled.
 * Payments are never edited — a wrong one is voided and a new one recorded.
 */
/** Move a payment to another account, with a reason (kept in the enrollment's history). */
export function useChangePaymentAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { leadId: number; enrollmentId: number; id: number; account: number; reason: string }) =>
      leadsService.changePaymentAccount(v.leadId, v.enrollmentId, v.id, v.account, v.reason),
    onSuccess: () => {
      toast.success("Account changed");
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["enrollments"] });
      void qc.invalidateQueries({ queryKey: ["payments"] });
      void qc.invalidateQueries({ queryKey: ["invoices"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not change the account")),
  });
}

export function usePaymentAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      leadId,
      enrollmentId,
      id,
      action,
      reason,
    }: {
      leadId: number;
      enrollmentId: number;
      id: number;
      action: "confirm" | "void" | "receipt";
      reason?: string;
    }): Promise<ApiPayment | ApiInvoice> =>
      action === "confirm"
        ? leadsService.confirmPayment(leadId, enrollmentId, id)
        : action === "receipt"
          ? leadsService.makeReceipt(leadId, enrollmentId, id)
          : leadsService.voidPayment(leadId, enrollmentId, id, reason ?? ""),
    onSuccess: (data, vars) => {
      if (vars.action === "receipt") {
        toast.success("Receipt created", {
          description: "invoice_number" in data ? data.invoice_number : undefined,
        });
      } else {
        toast.success(vars.action === "confirm" ? "Payment confirmed" : "Payment voided");
      }
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["enrollments"] });
      void qc.invalidateQueries({ queryKey: ["payments"] });
      void qc.invalidateQueries({ queryKey: ["invoices"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not update the payment")),
  });
}

/** Move a lead to Dead leads with a reason, or bring it back to Responded. */
export function useMarkDead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) => leadsService.markDead(id, reason),
    onSuccess: () => {
      toast.success("Moved to Dead leads");
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["lead"] });
      void qc.invalidateQueries({ queryKey: ["followups"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not move the lead to Dead leads")),
  });
}

export function useBringBack() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => leadsService.bringBack(id),
    onSuccess: () => {
      toast.success("Back in Responded");
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["lead"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not bring the lead back")),
  });
}

export function useArchiveLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, restore }: { id: number; restore?: boolean }) => {
      await (restore ? leadsService.restore(id) : leadsService.archive(id));
      return { restore };
    },
    onSuccess: (r) => {
      toast.success(r?.restore ? "Lead restored" : "Lead archived");
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["lead"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not update lead")),
  });
}

/** The lead an enrollment belongs to, for links that name only the enrollment. */
export function useEnrollmentLead(id?: number) {
  return useQuery({
    queryKey: ["enrollment-lead", id],
    enabled: id != null && Number.isFinite(id),
    queryFn: async () => (await globalListsService.enrollment(id!)).lead,
    staleTime: Infinity,
    retry: false,
  });
}


/** Checks an import file and says what would happen. Saves nothing. */
export function useLeadImportPreview() {
  return useMutation({
    mutationFn: (options: ApiLeadImportOptions) => leadsService.importPreview(options),
  });
}

/** Imports the rows that pass; the lead list and notifications refresh after. */
export function useImportLeads() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (options: ApiLeadImportOptions) => leadsService.importLeads(options),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
}

/* ------------------------------------------------- moving to a workspace */

/** What moving these leads to the workspace would do (a dry run). */
export function useTransferPreview(ids: number[], workspace: string | null, enabled = true) {
  return useQuery({
    queryKey: ["lead-transfer", workspace, ids],
    enabled: enabled && workspace != null && ids.length > 0,
    queryFn: () =>
      leadsService.transfer({ leads: ids, workspace: workspace!, dry_run: true }) as Promise<ApiTransferPreview>,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** Moves the leads; they leave this workspace's lists. */
export function useTransferLeads() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { leads: number[]; workspace: string; counselor?: number | null; note: string }) =>
      leadsService.transfer(body) as Promise<ApiTransferResult>,
    onSuccess: () => {
      for (const key of ["leads", "lead", "my-new-leads", "followups", "enquiries", "reports", "calls"]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
  });
}
