function parseIstDate(input) {
  if (!input) return null;
  if (input instanceof Date) return isNaN(input.getTime()) ? null : input;
  let s = String(input).trim();
  if (!s) return null;
  // MySQL datetime without timezone ("YYYY-MM-DD HH:mm:ss") represents IST
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) {
    s = s.replace(' ', 'T') + '+05:30';
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

export function formatIstTime(input) {
  const d = parseIstDate(input);
  if (!d) return input ? String(input) : '-';
  try {
    return d.toLocaleTimeString('en-US', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch (e) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
}

export function formatIstDateTime(input) {
  const d = parseIstDate(input);
  if (!d) return input ? String(input) : '-';
  try {
    return d.toLocaleString('en-US', {
      timeZone: 'Asia/Kolkata',
      month: 'short',
      day: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch (e) {
    return d.toLocaleString();
  }
}
