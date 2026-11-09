"use client";

import { useMemo } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { detectTimeZone, supportedTimeZones } from "@/lib/time";

export function TimeZoneSelect({
  id,
  value,
  onChange,
  invalid,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
}) {
  const all = useMemo(() => supportedTimeZones(), []);
  // Current value and the browser's zone first, so the common choices are at the top of the list.
  const zones = useMemo(() => {
    const first = [value, detectTimeZone()].filter((z, i, a) => z && a.indexOf(z) === i && all.includes(z));
    return [...first, ...all.filter((z) => !first.includes(z))];
  }, [all, value]);
  return (
    <Select value={value} onValueChange={(v) => v && onChange(v)}>
      <SelectTrigger id={id} className="w-full" aria-invalid={invalid}>
        <SelectValue placeholder="Choose a time zone" />
      </SelectTrigger>
      <SelectContent>
        {zones.map((zone) => (
          <SelectItem key={zone} value={zone}>
            {zone}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
