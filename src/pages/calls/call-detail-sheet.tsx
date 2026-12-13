import { Link } from "react-router-dom";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { CallRecordingPlayer } from "@/pages/leads/components/voice-notes";
import { formatDateTime, formatDue, formatPhone } from "@/lib/leads-format";
import type { ApiCall } from "@/types/calls";

function DetailField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="break-words text-sm">{children || "—"}</dd>
    </div>
  );
}

export function CallDetailSheet({
  call,
  onClose,
}: {
  call: ApiCall | null;
  onClose: () => void;
}) {
  return (
    <Sheet open={call !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="sm:max-w-lg">
        {call && (
          <>
            <SheetHeader>
              <SheetTitle>Call details</SheetTitle>
              <SheetDescription>{call.lead_name}</SheetDescription>
            </SheetHeader>
            <SheetBody>
              <dl className="grid gap-5">
                <DetailField label="Date & time">{formatDateTime(call.call_timestamp)}</DetailField>
                <DetailField label="Direction">{call.direction}</DetailField>
                <DetailField label="Lead">
                  <Link to={`/leads/${call.lead}`} className="font-medium text-brand hover:underline">
                    {call.lead_name}
                  </Link>
                  {call.lead_reference_number && (
                    <span className="text-muted-foreground ml-2 font-mono text-xs">
                      {call.lead_reference_number}
                    </span>
                  )}
                </DetailField>
                <DetailField label="Phone">{call.phone_number ? formatPhone(call.phone_number) : null}</DetailField>
                <DetailField label="Caller">{call.caller}</DetailField>
                <DetailField label="Logged by">{call.created_by_name}</DetailField>
                <DetailField label="Duration">{call.duration_formatted}</DetailField>
                <DetailField label="Outcome">{call.outcome}</DetailField>
                <DetailField label="Notes">
                  {call.notes?.trim() ? <span className="whitespace-pre-wrap">{call.notes}</span> : null}
                </DetailField>
                <DetailField label="Next action">
                  {call.next_action?.trim() ? <span className="whitespace-pre-wrap">{call.next_action}</span> : null}
                </DetailField>
                <DetailField label="Next follow-up">
                  {call.next_followup_at ? formatDue(call.next_followup_at) : null}
                </DetailField>
                <DetailField label="Recording">
                  {call.recording ? (
                    <CallRecordingPlayer
                      leadId={call.lead}
                      callId={call.id}
                      seconds={call.recording.duration_seconds}
                    />
                  ) : call.recording_url ? (
                    <a href={call.recording_url} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                      Open recording
                    </a>
                  ) : null}
                </DetailField>
              </dl>
            </SheetBody>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
