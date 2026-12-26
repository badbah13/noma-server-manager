/**
 * Minimal Minecraft NBT reader/writer for Java Edition player files (gzipped binary NBT).
 * Keeps the full tag tree so unknown tags round-trip without loss.
 */

export type NbtTag =
  | { type: 1; value: number } // TAG_Byte
  | { type: 2; value: number } // TAG_Short
  | { type: 3; value: number } // TAG_Int
  | { type: 4; value: bigint } // TAG_Long
  | { type: 5; value: number } // TAG_Float
  | { type: 6; value: number } // TAG_Double
  | { type: 7; value: Buffer } // TAG_Byte_Array
  | { type: 8; value: string } // TAG_String
  | { type: 9; itemType: number; value: NbtTag[] } // TAG_List
  | { type: 10; value: NbtCompound } // TAG_Compound
  | { type: 11; value: Int32Array } // TAG_Int_Array
  | { type: 12; value: BigInt64Array }; // TAG_Long_Array

export type NbtCompound = Record<string, NbtTag>;

export interface NbtRoot {
  name: string;
  root: { type: 10; value: NbtCompound };
}

interface Cursor {
  buf: Buffer;
  pos: number;
}

function need(cur: Cursor, n: number): void {
  if (cur.pos + n > cur.buf.length) throw new Error('NBT data ended early.');
}

function readString(cur: Cursor): string {
  need(cur, 2);
  const len = cur.buf.readUInt16BE(cur.pos);
  cur.pos += 2;
  need(cur, len);
  const text = cur.buf.subarray(cur.pos, cur.pos + len).toString('utf8');
  cur.pos += len;
  return text;
}

function readPayload(cur: Cursor, type: number): NbtTag {
  switch (type) {
    case 1:
      need(cur, 1);
      return { type: 1, value: cur.buf.readInt8(cur.pos++) };
    case 2:
      need(cur, 2);
      return { type: 2, value: cur.buf.readInt16BE((cur.pos += 2) - 2) };
    case 3:
      need(cur, 4);
      return { type: 3, value: cur.buf.readInt32BE((cur.pos += 4) - 4) };
    case 4:
      need(cur, 8);
      return { type: 4, value: cur.buf.readBigInt64BE((cur.pos += 8) - 8) };
    case 5:
      need(cur, 4);
      return { type: 5, value: cur.buf.readFloatBE((cur.pos += 4) - 4) };
    case 6:
      need(cur, 8);
      return { type: 6, value: cur.buf.readDoubleBE((cur.pos += 8) - 8) };
    case 7: {
      need(cur, 4);
      const len = cur.buf.readInt32BE(cur.pos);
      cur.pos += 4;
      if (len < 0) throw new Error('NBT byte array length is not valid.');
      need(cur, len);
      const value = Buffer.from(cur.buf.subarray(cur.pos, cur.pos + len));
      cur.pos += len;
      return { type: 7, value };
    }
    case 8:
      return { type: 8, value: readString(cur) };
    case 9: {
      need(cur, 5);
      const itemType = cur.buf.readUInt8(cur.pos++);
      const len = cur.buf.readInt32BE(cur.pos);
      cur.pos += 4;
      if (len < 0) throw new Error('NBT list length is not valid.');
      const items: NbtTag[] = [];
      for (let i = 0; i < len; i++) items.push(readPayload(cur, itemType));
      return { type: 9, itemType, value: items };
    }
    case 10: {
      const value: NbtCompound = {};
      for (;;) {
        need(cur, 1);
        const childType = cur.buf.readUInt8(cur.pos++);
        if (childType === 0) break;
        const name = readString(cur);
        value[name] = readPayload(cur, childType);
      }
      return { type: 10, value };
    }
    case 11: {
      need(cur, 4);
      const len = cur.buf.readInt32BE(cur.pos);
      cur.pos += 4;
      if (len < 0) throw new Error('NBT int array length is not valid.');
      need(cur, len * 4);
      const value = new Int32Array(len);
      for (let i = 0; i < len; i++) {
        value[i] = cur.buf.readInt32BE(cur.pos);
        cur.pos += 4;
      }
      return { type: 11, value };
    }
    case 12: {
      need(cur, 4);
      const len = cur.buf.readInt32BE(cur.pos);
      cur.pos += 4;
      if (len < 0) throw new Error('NBT long array length is not valid.');
      need(cur, len * 8);
      const value = new BigInt64Array(len);
      for (let i = 0; i < len; i++) {
        value[i] = cur.buf.readBigInt64BE(cur.pos);
        cur.pos += 8;
      }
      return { type: 12, value };
    }
    default:
      throw new Error(`Unknown NBT tag type ${type}.`);
  }
}

export function parseNbt(buf: Buffer): NbtRoot {
  const cur: Cursor = { buf, pos: 0 };
  need(cur, 1);
  const type = buf.readUInt8(cur.pos++);
  if (type !== 10) throw new Error('The NBT root tag is not a compound.');
  const name = readString(cur);
  const root = readPayload(cur, 10) as { type: 10; value: NbtCompound };
  return { name, root };
}

function writeString(out: Buffer[], value: string): void {
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length > 0xffff) throw new Error('NBT string is too long.');
  const head = Buffer.alloc(2);
  head.writeUInt16BE(bytes.length, 0);
  out.push(head, bytes);
}

function writePayload(out: Buffer[], tag: NbtTag): void {
  switch (tag.type) {
    case 1: {
      const b = Buffer.alloc(1);
      b.writeInt8(tag.value, 0);
      out.push(b);
      break;
    }
    case 2: {
      const b = Buffer.alloc(2);
      b.writeInt16BE(tag.value, 0);
      out.push(b);
      break;
    }
    case 3: {
      const b = Buffer.alloc(4);
      b.writeInt32BE(tag.value, 0);
      out.push(b);
      break;
    }
    case 4: {
      const b = Buffer.alloc(8);
      b.writeBigInt64BE(tag.value, 0);
      out.push(b);
      break;
    }
    case 5: {
      const b = Buffer.alloc(4);
      b.writeFloatBE(tag.value, 0);
      out.push(b);
      break;
    }
    case 6: {
      const b = Buffer.alloc(8);
      b.writeDoubleBE(tag.value, 0);
      out.push(b);
      break;
    }
    case 7: {
      const head = Buffer.alloc(4);
      head.writeInt32BE(tag.value.length, 0);
      out.push(head, tag.value);
      break;
    }
    case 8:
      writeString(out, tag.value);
      break;
    case 9: {
      const head = Buffer.alloc(5);
      head.writeUInt8(tag.itemType, 0);
      head.writeInt32BE(tag.value.length, 1);
      out.push(head);
      for (const item of tag.value) writePayload(out, item);
      break;
    }
    case 10: {
      for (const [name, child] of Object.entries(tag.value)) {
        const t = Buffer.alloc(1);
        t.writeUInt8(child.type, 0);
        out.push(t);
        writeString(out, name);
        writePayload(out, child);
      }
      out.push(Buffer.from([0]));
      break;
    }
    case 11: {
      const head = Buffer.alloc(4);
      head.writeInt32BE(tag.value.length, 0);
      out.push(head);
      for (const n of tag.value) {
        const b = Buffer.alloc(4);
        b.writeInt32BE(n, 0);
        out.push(b);
      }
      break;
    }
    case 12: {
      const head = Buffer.alloc(4);
      head.writeInt32BE(tag.value.length, 0);
      out.push(head);
      for (const n of tag.value) {
        const b = Buffer.alloc(8);
        b.writeBigInt64BE(n, 0);
        out.push(b);
      }
      break;
    }
    default:
      throw new Error('Unsupported NBT tag.');
  }
}

export function writeNbt(root: NbtRoot): Buffer {
  const out: Buffer[] = [];
  out.push(Buffer.from([10]));
  writeString(out, root.name);
  writePayload(out, root.root);
  return Buffer.concat(out);
}
