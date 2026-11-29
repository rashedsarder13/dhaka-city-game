/**
 * Fetch a binary asset. Some hosts only serve text types, so the artifact
 * package stores binaries as base64 text with a `.b64.txt` name; decode those.
 */
export async function fetchBin(url: string): Promise<ArrayBuffer> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  if (!url.endsWith('.b64.txt')) return r.arrayBuffer();
  const bin = atob((await r.text()).trim());
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
}
