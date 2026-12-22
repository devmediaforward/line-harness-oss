/**
 * Worker の /t/:linkId が本人特定のために LIFF へ寄り道させたときの戻り先を扱う。
 *
 * 戻り先は `?redirect=`、または LINE が一次リダイレクトで付ける `liff.state` の中にある。
 * オープンリダイレクトにしないため、API と同じ origin の /t/ だけを許可する。
 */
export function getTrackedRedirect(search: string, apiBase: string): string | null {
  const params = new URLSearchParams(search);
  let redirect = params.get('redirect');
  if (!redirect) {
    const state = params.get('liff.state');
    if (state) redirect = new URLSearchParams(state.slice(state.indexOf('?') + 1)).get('redirect');
  }
  if (!redirect || !apiBase) return null;
  try {
    const url = new URL(redirect);
    if (url.origin !== new URL(apiBase).origin || !url.pathname.startsWith('/t/')) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** 戻り先に本人の印（lu）か、特定できなかった印（nl=1）を付ける。 */
export function withTrackingIdentity(redirect: string, lineUserId: string | null): string {
  const url = new URL(redirect);
  if (lineUserId) url.searchParams.set('lu', lineUserId);
  else url.searchParams.set('nl', '1');
  return url.toString();
}
