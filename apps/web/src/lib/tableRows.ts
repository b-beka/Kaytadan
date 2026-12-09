import { parseLines } from "@kaytadan/core";

/** Rows of a word table: Excel through the xlsx reader, everything else as text. */
export async function readRows(f: File): Promise<string[][]> {
  if (/\.(xlsx|xls|ods)$/i.test(f.name)) {
    const XLSX = await import("xlsx");
    const wb = XLSX.read(await f.arrayBuffer());
    const ws = wb.Sheets[wb.SheetNames[0]];
    const data = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, blankrows: false });
    return data.map((r) => r.map((v) => String(v ?? "").trim())).filter((r) => r[0]);
  }
  return parseLines(await f.text());
}
