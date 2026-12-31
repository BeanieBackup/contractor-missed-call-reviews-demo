const formatters = new Map();

export function localParts(date, timezone) {
  if (!formatters.has(timezone)) {
    formatters.set(timezone, new Intl.DateTimeFormat("en-US", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short",
    }));
  }
  const p = Object.fromEntries(formatters.get(timezone).formatToParts(date).map((x) => [x.type, x.value]));
  return {
    day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday),
    time: p.hour + ":" + p.minute,
    date: p.year + "-" + p.month + "-" + p.day,
    month: p.year + "-" + p.month,
  };
}

export function isOpen(date, brand) {
  const p = localParts(date, brand.timezone);
  const h = brand.businessHours[p.day];
  return Boolean(h && p.time >= h[0] && p.time < h[1]);
}

export function inQuietHours(date, quiet) {
  return quietAt(date.time, quiet);
}

function quietAt(time, quiet) {
  if (!quiet.enabled || quiet.start === quiet.end) return false;
  if (quiet.start < quiet.end) return time >= quiet.start && time < quiet.end;
  return time >= quiet.start || time < quiet.end;
}

export function isQuiet(date, timezone, quiet) {
  return quietAt(localParts(date, timezone).time, quiet);
}

export function quietEndTime(date, timezone, quiet) {
  if (!isQuiet(date, timezone, quiet)) return new Date(date);
  // Minute steps handle daylight-saving transitions without assuming a fixed UTC offset.
  let t = Math.floor(date.getTime() / 60000) * 60000 + 60000;
  for (let i = 0; i < 72 * 60; i++, t += 60000) {
    if (!isQuiet(new Date(t), timezone, quiet)) return new Date(t);
  }
  throw new Error("Could not calculate the end of quiet hours.");
}
