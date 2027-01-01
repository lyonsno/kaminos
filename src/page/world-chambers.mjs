// The page's world chamber family: the helpers that read a chamber receipt or a Preview Bench payload route from
// the address bar and load it. Moved from index.html with the text unchanged; the page imports them back. The
// chamber registry, the panel and the route initialiser are still in the page.

export function worldChamberReceiptSourceLabel(receiptSource) {
  if (!receiptSource) return 'receipt unavailable';
  if (receiptSource.label) return receiptSource.label;
  if (receiptSource.requestedUrl) return receiptSource.requestedUrl;
  return receiptSource.mode || 'receipt source unknown';
}

export function previewBenchPayloadUrlFromRoute(params) {
  const directUrl = params.get('preview_bench_payload_url');
  if (directUrl) return { url: directUrl, mode: 'external_url' };
  const root = params.get('preview_bench_payload_root');
  const path = params.get('preview_bench_payload_path');
  if (root && path) {
    const query = new URLSearchParams({ root, path }).toString();
    return {
      url: `/api/read?${query}`,
      mode: 'server_file',
      root,
      path,
    };
  }
  return null;
}

export function sourceFromRoute(route) {
  return {
    mode: route.mode,
    label: route.mode === 'server_file' ? `${route.root}/${route.path}` : route.url,
    requestedUrl: route.url,
    effectiveUrl: new URL(route.url, window.location.href).href,
    root: route.root,
    path: route.path,
  };
}

export function worldChamberReceiptUrlFromRoute(params) {
  const directUrl = params.get('world_chamber_receipt_url');
  if (directUrl) return { url: directUrl, mode: 'external_url' };
  const root = params.get('world_chamber_receipt_root');
  const path = params.get('world_chamber_receipt_path');
  if (root && path) {
    const query = new URLSearchParams({ root, path }).toString();
    return {
      url: `/api/read?${query}`,
      mode: 'server_file',
      root,
      path,
    };
  }
  return null;
}

export async function loadWorldChamberReceiptFromUrl(url) {
  const resp = await fetch(url);
  let payload = null;
  try {
    payload = await resp.json();
  } catch (error) {
    throw new Error(`receipt response was not JSON: ${error.message || error}`);
  }
  if (!resp.ok || payload?.error) {
    throw new Error(payload?.error || `HTTP ${resp.status}`);
  }
  return payload;
}
