/** Each selection has its own signal, even when a user returns to the same server. */
export async function readPanel<T>(url: string, headers: Record<string,string>, signal: AbortSignal, show: (data: T | null) => void) {
  let data: T | null = null;
  try {
    const response = await fetch(url, { headers, signal });
    if (response.ok) data = await response.json();
  } catch { /* A failed request clears stale rows. */ }
  if (!signal.aborted) show(data);
}
