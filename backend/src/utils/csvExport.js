const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function escapeCsvCell(value) {
  let str = value === null || value === undefined ? "" : String(value);
  if (FORMULA_PREFIX.test(str)) {
    str = `'${str}`;
  }
  const escaped = str.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function buildTransactionsCsv(rows) {
  const headers = [
    "Event ID",
    "Type",
    "Amount (Minor)",
    "Currency",
    "Status",
    "Description",
    "Created At",
  ];
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.eventId,
        row.type,
        row.amountMinor,
        row.currency,
        row.status,
        row.description || "",
        row.createdAt ? new Date(row.createdAt).toISOString() : "",
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }
  return lines.join("\n");
}
