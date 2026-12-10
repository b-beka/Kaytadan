/** Text from a study document, read in the browser: PDF, Word (.docx) or plain text. The readers load only when needed. */

export const DOC_ACCEPT = ".pdf,.docx,.txt,.md,application/pdf,text/plain";

/** `lines`: keep line breaks (a ready-made test needs them to tell questions from options). */
export async function readDocText(file: File, opts: { lines?: boolean } = {}): Promise<string> {
  const name = file.name.toLowerCase();
  let text: string;
  if (name.endsWith(".pdf")) {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const content = await (await pdf.getPage(i)).getTextContent();
      pages.push(content.items.map((it) => ("str" in it ? it.str + (opts.lines && it.hasEOL ? "\n" : "") : "")).join(opts.lines ? "" : " "));
    }
    text = pages.join("\n");
  } else if (name.endsWith(".docx")) {
    const mammoth = await import("mammoth");
    text = (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value;
  } else if (/\.(txt|md)$/.test(name) || file.type.startsWith("text/")) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder("windows-1251").decode(bytes); // old Windows files
    }
  } else {
    throw new Error("Нужен файл PDF, DOCX или TXT");
  }
  text = opts.lines
    ? text.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n")
    : text.replace(/\s+/g, " ").trim();
  if (text.length < (opts.lines && !name.endsWith(".pdf") ? 1 : 50)) throw new Error("В файле почти нет текста. Если это скан, текст из картинок не читается");
  return text;
}
