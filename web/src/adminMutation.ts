/** Administrative mutations succeed only when both the HTTP and application results agree. */
export async function adminMutation(url: string, init: RequestInit, report: (message: string) => void) {
  try {
    const res = await fetch(url, init);
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok === true) return true;
    report(data?.error || data?.detail || `Change not confirmed (HTTP ${res.status}). Refresh and try again.`);
  } catch {
    report('Connection lost. Refresh to check whether the change was saved.');
  }
  return false;
}
