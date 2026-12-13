/** Mirrors apps.callminutes.utils.parse_duration_to_seconds for call entry. */
export function parseCallTime(text: string): number | null {
  const value = text.trim().toLowerCase();
  if (!value) return 0;

  if (/^\d+:\d+$/.test(value)) {
    const [minutes, seconds] = value.split(":").map(Number);
    return minutes * 60 + seconds;
  }
  if (/^\d+:\d+:\d+$/.test(value)) {
    const [hours, minutes, seconds] = value.split(":").map(Number);
    return hours * 3600 + minutes * 60 + seconds;
  }
  if (/^\d+\.\d+$/.test(value)) {
    const [minutes, seconds] = value.split(".");
    return Number(minutes) * 60 + Number(seconds.slice(0, 2).padStart(2, "0"));
  }
  const suffixed = /^(\d*)m(\d*)s$/.exec(value);
  if (suffixed) return Number(suffixed[1] || 0) * 60 + Number(suffixed[2] || 0);
  if (/^\d+$/.test(value)) return Number(value);
  return null;
}
