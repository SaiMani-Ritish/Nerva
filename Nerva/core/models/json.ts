/**
 * Read JSON from model output, which may be wrapped in prose or a code fence
 */
export function extractJson(text: string): unknown {
  const candidates = [text];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) candidates.push(fenced[1]);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) candidates.push(text.slice(start, end + 1));

  let failure: unknown;
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate.trim());
    } catch (error) {
      failure ??= error;
    }
  }
  throw failure;
}
