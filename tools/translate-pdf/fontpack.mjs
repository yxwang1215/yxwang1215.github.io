/**
 * The Chinese fonts used for the translated text.
 *
 * Two faces ship with the tool, gzipped: Noto Serif SC for papers set in a
 * serif face (nearly all of them) and Noto Sans SC for the rest. A face is
 * fetched only when a document needs it, and harfbuzz cuts it down to the
 * characters actually used before it is embedded, so an output PDF grows by
 * tens of kilobytes rather than megabytes. pdf-lib's own subsetter is not
 * used: it drops most CJK glyphs from these fonts.
 */

async function gunzip(buffer) {
  if (typeof DecompressionStream === 'function') {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const { gunzipSync } = await import('node:zlib');
  return new Uint8Array(gunzipSync(buffer));
}

/**
 * The font ships gzipped, but a host (or a CDN) may already have decoded it
 * for us, so decide by magic number rather than by file name.
 */
async function maybeGunzip(bytes) {
  if (!(bytes[0] === 0x1f && bytes[1] === 0x8b)) return bytes;
  return gunzip(bytes);
}

export class FontPack {
  /** @param {{faces:Object<string,string>, wasmUrl:string, fetchBytes?:Function}} options */
  constructor({ faces, wasmUrl, fetchBytes }) {
    this.faces = faces;
    this.wasmUrl = wasmUrl;
    this.fetchBytes = fetchBytes || (async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer()));
    this.loaded = new Map();
    this.hb = null;
    this.hbTried = false;
  }

  /** Fetch one face (and, once, the subsetter). Safe to call repeatedly. */
  async ensure(face, onStatus) {
    const name = this.faces[face] ? face : Object.keys(this.faces)[0];
    if (!this.loaded.has(name)) {
      onStatus?.(`正在加载中文字体（${face === 'serif' ? '宋体' : '黑体'}，仅首次）…`);
      this.loaded.set(name, await maybeGunzip(await this.fetchBytes(this.faces[name])));
    }
    if (!this.hb && !this.hbTried) {
      this.hbTried = true;
      try {
        const wasm = await this.fetchBytes(this.wasmUrl);
        const source = wasm.buffer
          ? wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength)
          : wasm;
        const { instance } = await WebAssembly.instantiate(source, {});
        this.hb = instance.exports;
      } catch (err) {
        console.warn('harfbuzz 子集化不可用，将嵌入完整字体', err);
      }
    }
    return name;
  }

  /** Bytes to embed for `text`; falls back to the whole font if harfbuzz failed. */
  subsetFor(text, face = 'sans') {
    const name = this.loaded.has(face) ? face : [...this.loaded.keys()][0];
    const bytes = this.loaded.get(name);
    if (!bytes) throw new Error(`字体 ${face} 尚未加载`);
    if (!this.hb) return bytes;
    const hb = this.hb;
    let blobPtr = 0;
    let blob = 0;
    let fontFace = 0;
    let input = 0;
    let subset = 0;
    let result = 0;
    try {
      blobPtr = hb.malloc(bytes.byteLength);
      new Uint8Array(hb.memory.buffer).set(bytes, blobPtr);
      blob = hb.hb_blob_create(blobPtr, bytes.byteLength, 2 /* writable */, 0, 0);
      fontFace = hb.hb_face_create(blob, 0);
      input = hb.hb_subset_input_create_or_fail();
      if (!input) return bytes;
      const unicodes = hb.hb_subset_input_unicode_set(input);
      const chars = new Set([...text, ...'0123456789.,:;()[]%-—…·']);
      for (const ch of chars) hb.hb_set_add(unicodes, ch.codePointAt(0));
      hb.hb_subset_input_set_flags?.(input, 0);
      subset = hb.hb_subset_or_fail(fontFace, input);
      if (!subset) return bytes;
      result = hb.hb_face_reference_blob(subset);
      const offset = hb.hb_blob_get_data(result, 0);
      const length = hb.hb_blob_get_length(result);
      if (!length) return bytes;
      return new Uint8Array(hb.memory.buffer).slice(offset, offset + length);
    } catch (err) {
      console.warn('字体子集化失败，改为嵌入完整字体', err);
      return bytes;
    } finally {
      if (result) hb.hb_blob_destroy(result);
      if (subset) hb.hb_face_destroy(subset);
      if (input) hb.hb_subset_input_destroy(input);
      if (fontFace) hb.hb_face_destroy(fontFace);
      if (blob) hb.hb_blob_destroy(blob);
      if (blobPtr) hb.free(blobPtr);
    }
  }
}
