/**
 * The CJK font used for the translated text.
 *
 * Noto Sans SC is shipped gzipped (1.4 MB) and cut down to the characters the
 * page actually needs with harfbuzz before it is embedded, so an output PDF
 * grows by tens of kilobytes rather than megabytes. pdf-lib's own subsetter is
 * not used: it drops most CJK glyphs from this font.
 */

const HB_SUBSET_FLAGS_DEFAULT = 0;

/**
 * The font ships gzipped, but a host (or a CDN) may already have decoded it
 * for us, so decide by magic number rather than by file name.
 */
async function maybeGunzip(bytes) {
  if (!(bytes[0] === 0x1f && bytes[1] === 0x8b)) return bytes;
  return gunzip(bytes);
}

async function gunzip(buffer) {
  if (typeof DecompressionStream === 'function') {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const { gunzipSync } = await import('node:zlib');
  return new Uint8Array(gunzipSync(buffer));
}

export class FontPack {
  constructor({ fontUrl, wasmUrl, fetchBytes }) {
    this.fontUrl = fontUrl;
    this.wasmUrl = wasmUrl;
    this.fetchBytes = fetchBytes || (async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer()));
    this.full = null;
    this.hb = null;
  }

  async load(onStatus) {
    if (!this.full) {
      onStatus?.('正在加载中文字体（约 1.4 MB，仅首次）…');
      this.full = await maybeGunzip(await this.fetchBytes(this.fontUrl));
    }
    if (!this.hb) {
      try {
        const wasm = await this.fetchBytes(this.wasmUrl);
        const { instance } = await WebAssembly.instantiate(wasm.buffer ? wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) : wasm, {});
        this.hb = instance.exports;
      } catch (err) {
        console.warn('harfbuzz 子集化不可用，将嵌入完整字体', err);
        this.hb = null;
      }
    }
    return this;
  }

  /** Bytes to embed for `text`; falls back to the whole font if harfbuzz failed. */
  subsetFor(text) {
    if (!this.hb) return this.full;
    const hb = this.hb;
    const bytes = this.full;
    let blobPtr = 0;
    let blob = 0;
    let face = 0;
    let input = 0;
    let subset = 0;
    let result = 0;
    try {
      blobPtr = hb.malloc(bytes.byteLength);
      new Uint8Array(hb.memory.buffer).set(bytes, blobPtr);
      blob = hb.hb_blob_create(blobPtr, bytes.byteLength, 2 /* writable */, 0, 0);
      face = hb.hb_face_create(blob, 0);
      input = hb.hb_subset_input_create_or_fail();
      if (!input) return this.full;
      const unicodes = hb.hb_subset_input_unicode_set(input);
      const chars = new Set([...text, ...'0123456789.,:;()[]%-—…·']);
      for (const ch of chars) hb.hb_set_add(unicodes, ch.codePointAt(0));
      hb.hb_subset_input_set_flags?.(input, HB_SUBSET_FLAGS_DEFAULT);
      subset = hb.hb_subset_or_fail(face, input);
      if (!subset) return this.full;
      result = hb.hb_face_reference_blob(subset);
      const offset = hb.hb_blob_get_data(result, 0);
      const length = hb.hb_blob_get_length(result);
      if (!length) return this.full;
      return new Uint8Array(hb.memory.buffer).slice(offset, offset + length);
    } catch (err) {
      console.warn('字体子集化失败，改为嵌入完整字体', err);
      return this.full;
    } finally {
      if (result) hb.hb_blob_destroy(result);
      if (subset) hb.hb_face_destroy(subset);
      if (input) hb.hb_subset_input_destroy(input);
      if (face) hb.hb_face_destroy(face);
      if (blob) hb.hb_blob_destroy(blob);
      if (blobPtr) hb.free(blobPtr);
    }
  }
}
