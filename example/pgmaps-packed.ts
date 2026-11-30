// A package's long numeric arrays as PGMaps may send them (its scenePosting.ts): `Float64Array`s, NaN for null (or, with
// `packed-arrays-v2`, narrowed to the smallest exact type: `{ $packed, data, nullValue, divisor? }`), their
// buffers handed over by the post and not copied number by number (about a second of the browser's unpacking for a
// capture's package). `unpackArrays` turns them back, in place, into the plain arrays a build reads: the same doubles
// and nulls, so the package is value for value the one PGMaps packed and nothing downstream changes. A page says it
// takes them in its hello (`ACCEPTS`); a plain package passes through untouched. No DOM, no GPU.

/** What this engine's hello tells PGMaps it takes beyond the plain protocol. */
export const ACCEPTS = [
  'packed-arrays',
  'packed-arrays-v2',
  'scene-keys',
  'stand-components-v1',
  'stand-fields-v1',
  'render-options-v1'
] as const

/**
 * A packed array narrowed by PGMaps where that reads back exactly (`packed-arrays-v2`, its `narrowNumbers`): integers
 * (`k`, or `k / divisor`) or float32s, `nullValue` (or NaN) for null.
 */
export interface NarrowArray {
  $packed: 'uint8' | 'int16' | 'int32' | 'float32'
  data: Uint8Array | Int16Array | Int32Array | Float32Array
  nullValue: number
  divisor?: number
}

const isNarrow = (value: unknown): value is NarrowArray =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { $packed?: unknown }).$packed === 'string' &&
  ArrayBuffer.isView((value as { data?: unknown }).data)

/** A narrowed array's values as the plain package holds them: division by the divisor gives the same double. */
export function readNarrow(array: NarrowArray): Array<number | null> {
  const { data, nullValue, divisor } = array
  const plain = new Array<number | null>(data.length)
  for (let i = 0; i < data.length; i++) {
    const v = data[i]
    plain[i] = v === nullValue || Number.isNaN(v) ? null : divisor ? v / divisor : v
  }
  return plain
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !ArrayBuffer.isView(value)

/** Every `Float64Array` in the package back to a plain array (NaN: null), in place. Returns how many it turned. */
export function unpackArrays(value: unknown): number {
  if (Array.isArray(value)) {
    let turned = 0
    if (value.length && isRecord(value[0])) for (const entry of value) turned += unpackArrays(entry)
    return turned
  }
  if (!isRecord(value)) return 0
  let turned = 0
  for (const name of Object.keys(value)) {
    const entry = value[name]
    if (entry instanceof Float64Array) {
      const plain = new Array<number | null>(entry.length)
      for (let i = 0; i < entry.length; i++) {
        const v = entry[i]
        plain[i] = Number.isNaN(v) ? null : v
      }
      value[name] = plain
      turned++
    } else if (isNarrow(entry)) {
      value[name] = readNarrow(entry)
      turned++
    } else turned += unpackArrays(entry)
  }
  return turned
}
