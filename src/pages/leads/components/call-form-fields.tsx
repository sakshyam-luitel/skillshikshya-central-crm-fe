import { FileAudio, MessageCircle, PhoneIncoming, PhoneOutgoing, Upload, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { Chip } from "@/components/chips";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { VoiceRecorder } from "@/components/voice-recorder";
import { useLeadStatuses } from "@/hooks/use-lead-config";
import { parseCallTime } from "@/lib/call-time";
import { formatDuration } from "@/lib/leads-format";
import { DAY_CHIPS, TIME_CHIPS, dayFromNow } from "@/lib/quick-times";
import { cn } from "@/lib/utils";
import type { ApiCallDirection } from "@/types/leads-api";
import type { CallRecording } from "./use-log-call";

/** Same limit as the server (apps/lead/voice_notes.py CALL_MAX_BYTES). */
const MAX_RECORDING_BYTES = 25 * 1024 * 1024;
const RECORDING_ACCEPT = "audio/*,.mp3,.m4a,.wav,.ogg,.oga,.opus,.aac,.webm";

const DURATION_CHIPS = [
  { label: "30s", minutes: "0:30" },
  { label: "1m", minutes: "1:00" },
  { label: "2m", minutes: "2:00" },
  { label: "5m", minutes: "5:00" },
  { label: "10m", minutes: "10:00" },
  { label: "15m", minutes: "15:00" },
];

function sizeText(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Call length as typed: minutes, or minutes and seconds (lib/call-time.ts), with one-tap lengths. */
export function DurationField({
  value,
  onChange,
  label = "Duration",
  id,
  error,
}: {
  value: string;
  onChange: (minutes: string) => void;
  label?: string;
  id?: string;
  error?: string;
}) {
  const seconds = parseCallTime(value);
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        placeholder="MM:SS, e.g. 4:19"
        value={value}
        aria-invalid={seconds == null || !!error}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className={cn("-mt-1 text-xs", seconds == null || error ? "text-destructive" : "text-muted-foreground")}>
        {error ?? (seconds == null
          ? "Enter MM:SS, MM.SS, XmYs, or seconds"
          : `= ${seconds === 0 ? "0 sec" : formatDuration(seconds)}`)}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {DURATION_CHIPS.map((c) => (
          <Chip key={c.label} active={value === c.minutes} onClick={() => onChange(value === c.minutes ? "" : c.minutes)}>
            {c.label}
          </Chip>
        ))}
      </div>
    </div>
  );
}

/** A call can be recorded for this long. */
const MAX_CALL_SECONDS = 30 * 60;

/**
 * Record the call with the microphone, or upload a recording from the phone.
 * `onBusyChange` is true while the microphone is on.
 */
export function RecordingField({
  value,
  onChange,
  onBusyChange,
  disabled,
  label = "Recording",
}: {
  value: CallRecording;
  onChange: (recording: CallRecording) => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [recording, setRecording] = useState(false);
  const busyChanged = useCallback(
    (busy: boolean) => {
      setRecording(busy);
      onBusyChange?.(busy);
    },
    [onBusyChange],
  );

  function pick(f: File | undefined) {
    if (!f) return;
    if (f.size > MAX_RECORDING_BYTES) {
      toast.error("The recording is too large (25 MB at most).");
      return;
    }
    onChange({ file: f });
  }

  const file = value && "file" in value ? value.file : null;

  return (
    <div className="grid gap-2">
      <div className="flex min-h-5 items-center justify-between gap-2">
        {label && <Label>{label}</Label>}
        {!value && !recording && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground ml-auto h-6 px-2 text-xs"
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            <Upload className="size-3.5" /> Upload file
          </Button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept={RECORDING_ACCEPT}
        className="hidden"
        onChange={(e) => {
          pick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {file ? (
        <div className="flex h-9 items-center gap-2 rounded-md border px-3 text-sm">
          <FileAudio className="text-muted-foreground size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={file.name}>
            {file.name}
          </span>
          <span className="text-muted-foreground shrink-0 text-xs">{sizeText(file.size)}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6"
            title="Remove"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ) : (
        <VoiceRecorder
          value={value && "voice" in value ? value.voice : null}
          onChange={(audio) => onChange(audio ? { voice: audio } : null)}
          onBusyChange={busyChanged}
          disabled={disabled}
          maxSeconds={MAX_CALL_SECONDS}
          bitsPerSecond={48_000}
        />
      )}
    </div>
  );
}

/** Follow-up day (required when `required`) and an optional time, each with one-tap chips; two grid cells. */
export function FollowUpWhenFields({
  date,
  time,
  onDate,
  onTime,
  dateLabel = "Date",
  required = false,
}: {
  date: string;
  time: string;
  onDate: (v: string) => void;
  onTime: (v: string) => void;
  dateLabel?: string;
  required?: boolean;
}) {
  return (
    <>
      <div className="grid content-start gap-2">
        <Label required={required}>{dateLabel}</Label>
        <Input
          type="date"
          value={date}
          onChange={(e) => {
            onDate(e.target.value);
            if (!e.target.value) onTime("");
          }}
        />
        <div className="flex flex-wrap gap-1.5">
          {DAY_CHIPS.map((c) => {
            const day = dayFromNow(c.days);
            return (
              <Chip
                key={c.days}
                active={date === day}
                onClick={() => {
                  onDate(date === day && !required ? "" : day);
                  if (date === day && !required) onTime("");
                }}
              >
                {c.label()}
              </Chip>
            );
          })}
        </div>
      </div>
      <div className="grid content-start gap-2">
        <Label>Time</Label>
        <Input type="time" value={time} disabled={!date} onChange={(e) => onTime(e.target.value)} />
        <div className="flex flex-wrap gap-1.5">
          {TIME_CHIPS.map((c) => (
            <Chip
              key={c.time}
              active={time === c.time}
              disabled={!date}
              onClick={() => onTime(time === c.time ? "" : c.time)}
            >
              {c.label}
            </Chip>
          ))}
        </div>
      </div>
    </>
  );
}

/** Outbound or inbound, as two chips. */
export function DirectionChips({
  value,
  onChange,
}: {
  value: ApiCallDirection;
  onChange: (v: ApiCallDirection) => void;
}) {
  return (
    <div role="group" aria-label="Direction" className="flex flex-wrap gap-1.5">
      <Chip active={value === "outbound"} onClick={() => onChange("outbound")}>
        <PhoneOutgoing /> Outbound
      </Chip>
      <Chip active={value === "inbound"} onClick={() => onChange("inbound")}>
        <PhoneIncoming /> Inbound
      </Chip>
      <Chip active={value === "whatsapp"} onClick={() => onChange("whatsapp")}>
        <MessageCircle /> WhatsApp call
      </Chip>
    </div>
  );
}

/** The call's outcome: one of the lead statuses (its id). Saving it sets the lead's status. */
export function OutcomeSelect({
  value,
  onChange,
  placeholder = "Pick an outcome",
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const statusesQ = useLeadStatuses();
  const statuses = (statusesQ.data?.results ?? []).filter((s) => s.is_active || String(s.id) === value);
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label="Outcome" className="w-full">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {statuses.map((s) => (
          <SelectItem key={s.id} value={String(s.id)}>
            <span className="size-2 rounded-full" style={{ backgroundColor: s.color || "#64748b" }} />
            {s.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Ready-made text for a field: a tap fills it, a second tap clears it. */
export function SuggestionChips({
  options,
  value,
  onChange,
}: {
  options: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <Chip key={o} active={value.trim() === o} onClick={() => onChange(value.trim() === o ? "" : o)}>
          {o}
        </Chip>
      ))}
    </div>
  );
}
