export function resolveCommercePort(envText = '', environmentOverride) {
  const override = parsePort(environmentOverride);
  if (override) return override;
  const portLine = envText.split(/\r?\n/).find((line) => /^\s*PORT\s*=/.test(line));
  if (!portLine) return 5000;
  const rawValue = portLine.slice(portLine.indexOf('=') + 1).trim();
  const match = /^['"]?(\d+)['"]?(?:\s*#.*)?$/.exec(rawValue);
  return parsePort(match?.[1]) || 5000;
}

function parsePort(value) {
  if (!/^\d{1,5}$/.test(String(value ?? '').trim())) return null;
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}
