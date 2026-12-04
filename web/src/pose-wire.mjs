const fields = 'id x y z yaw v foot bike bx bz byaw vk vp vl vo vid vh vs kd hb hx hz hyaw mv cr gr dn pn wl hp sc sb sp br ss sd sr bu em es'.split(' ')
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal:true})
export const FRAME_MAX = 8192, BYTE_MAX = 65536, COUNT_MAX = 128
export class FrameQueue {
  items = []; bytes = 0
  put(data, size) {
    if (!(size > 0 && size <= FRAME_MAX)) return false
    while (this.items.length >= COUNT_MAX || this.bytes + size > BYTE_MAX) this.shift()
    this.items.push({data,size}); this.bytes += size; return true
  }
  shift() { const item = this.items.shift(); if (item) this.bytes -= item.size; return item?.data }
}

export function encodeRow(pose) {
  const out = [], scratch = new DataView(new ArrayBuffer(8))
  for (const [field,value] of Object.entries(pose)) {
    if (field === 't' || field === 'k' || value === undefined) continue
    const index = fields.indexOf(field)
    if (index < 0) throw Error('unknown pose field')
    out.push(index)
    if (typeof value === 'boolean') out.push(value ? 1 : 0)
    else if (typeof value === 'number' && Number.isFinite(value)) {
      if (Number.isInteger(value) && value >= 0 && value < 251) out.push(5+value)
      else { out.push(2); scratch.setFloat64(0,value,true); out.push(...new Uint8Array(scratch.buffer)) }
    } else if (typeof value === 'string') {
      const text = encoder.encode(value)
      if (text.length > FRAME_MAX) throw RangeError('pose string')
      out.push(3,text.length & 255,text.length >>> 8,...text)
    } else if (value === null) out.push(4)
    else throw TypeError('pose value')
  }
  out.push(255); return Uint8Array.from(out)
}

export function packFrames(sampleTick, rows) {
  const frames = []; let parts = [], size = 9
  function flush() {
    if (!parts.length) return
    const frame = new Uint8Array(size); frame[0]=0x51
    new DataView(frame.buffer).setFloat64(1,sampleTick,true)
    let offset=9; for (const part of parts) {frame.set(part,offset);offset+=part.length}
    frames.push(frame); parts=[]; size=9
  }
  for (const row of rows) {
    if (row.byteLength+9>FRAME_MAX) throw RangeError('pose row')
    if (size+row.byteLength>FRAME_MAX) flush()
    parts.push(row); size+=row.byteLength
  }
  flush(); return frames
}

export function decodeFrame(buffer) {
  const bytes=new Uint8Array(buffer), view=new DataView(buffer)
  if (bytes.length<10 || bytes.length>FRAME_MAX || bytes[0]!==0x51) throw Error('pose header')
  const sampleTick=view.getFloat64(1,true), players=[]
  if (!(sampleTick>=0 && Number.isFinite(sampleTick))) throw Error('pose time')
  let offset=9
  while (offset<bytes.length) {
    const pose={t:'pos',k:sampleTick}
    while (bytes[offset]!==255) {
      const field=fields[view.getUint8(offset++)], type=view.getUint8(offset++)
      if (!field) throw Error('pose field')
      if (type<=1) pose[field]=Boolean(type)
      else if (type===2) {pose[field]=view.getFloat64(offset,true);offset+=8}
      else if (type===3) {const size=view.getUint16(offset,true);offset+=2;pose[field]=decoder.decode(bytes.subarray(offset,offset+size));offset+=size}
      else pose[field]=type===4 ? null : type-5
    }
    if (typeof pose.id!=='string') throw Error('pose id')
    offset++;players.push(pose)
  }
  return {sampleTick,players}
}
