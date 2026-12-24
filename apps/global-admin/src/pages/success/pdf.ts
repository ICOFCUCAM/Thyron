/** Save a PDF the API returned (a Blob) under a file name, without leaving the page. */
export function savePdf(data: unknown, name: string): void {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The languages the documents are written in: the standard PDF fonts cover Latin scripts only. */
export const DOC_LANGUAGES = ['en', 'fr'] as const;

/** The day `n` days before today, as `YYYY-MM-DD` (UTC calendar). */
export function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}
