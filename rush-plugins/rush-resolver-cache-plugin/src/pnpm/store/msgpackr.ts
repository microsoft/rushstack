// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

// A decoder for the subset of the msgpackr (https://github.com/kriszyp/msgpackr) wire format that pnpm 11
// and newer use for the values in the store index: standard MessagePack, plus msgpackr's "records"
// extension, which pnpm enables with `useRecords: true`.
//
// A record definition is `d4 72 <slot>` (fixext 1, extension type 0x72), followed by an array of field
// names and then the field values of the first instance. Later instances are the slot byte (0x40-0x7f)
// followed by the field values. msgpackr encodes the integers 64-127 as `uint 8` when records are in use,
// so those bytes are unambiguous once a record has been defined.
//
// MessagePack maps decode to `Map` objects, records decode to plain objects, and extension types other than
// records decode to `undefined`.

const RECORD_DEFINITION_EXTENSION_TYPE: 0x72 = 0x72;
const FIRST_RECORD_SLOT: 0x40 = 0x40;
const LAST_RECORD_SLOT: 0x7f = 0x7f;
const MAX_DEPTH: 1024 = 1024;

class MsgpackrDecoder {
  readonly #bytes: Buffer;
  readonly #view: DataView;
  readonly #records: Map<number, string[]> = new Map();
  #recordsMode: boolean = false;
  #position: number = 0;
  #depth: number = 0;

  public constructor(bytes: Uint8Array) {
    this.#bytes = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  public decode(): unknown {
    const value: unknown = this.#readValue();
    if (this.#position !== this.#bytes.length) {
      throw new Error(`Unexpected data after the end of the MessagePack value at offset ${this.#position}`);
    }
    return value;
  }

  #readValue(): unknown {
    const start: number = this.#position;
    const token: number = this.#readUInt8();

    if (token < 0x80) {
      if (this.#recordsMode && token >= FIRST_RECORD_SLOT && token <= LAST_RECORD_SLOT) {
        const fields: string[] | undefined = this.#records.get(token);
        if (!fields) {
          throw new Error(`Reference to an unknown record at offset ${start}`);
        }
        return this.#readRecord(fields);
      }
      // positive fixint
      return token;
    }
    if (token < 0x90) {
      return this.#readMap(token & 0x0f); // eslint-disable-line no-bitwise
    }
    if (token < 0xa0) {
      return this.#readArray(token & 0x0f); // eslint-disable-line no-bitwise
    }
    if (token < 0xc0) {
      return this.#readString(token & 0x1f); // eslint-disable-line no-bitwise
    }
    if (token >= 0xe0) {
      // negative fixint
      return token - 0x100;
    }

    switch (token) {
      case 0xc0:
        return null;
      case 0xc2:
        return false;
      case 0xc3:
        return true;
      case 0xc4:
        return this.#readBytes(this.#readUInt8());
      case 0xc5:
        return this.#readBytes(this.#readUInt16());
      case 0xc6:
        return this.#readBytes(this.#readUInt32());
      case 0xc7:
        return this.#skipExtension(this.#readUInt8());
      case 0xc8:
        return this.#skipExtension(this.#readUInt16());
      case 0xc9:
        return this.#skipExtension(this.#readUInt32());
      case 0xca:
        return this.#read(4, (offset: number) => this.#view.getFloat32(offset));
      case 0xcb:
        return this.#read(8, (offset: number) => this.#view.getFloat64(offset));
      case 0xcc:
        return this.#readUInt8();
      case 0xcd:
        return this.#readUInt16();
      case 0xce:
        return this.#readUInt32();
      case 0xcf:
        return this.#read(8, (offset: number) => Number(this.#view.getBigUint64(offset)));
      case 0xd0:
        return this.#read(1, (offset: number) => this.#view.getInt8(offset));
      case 0xd1:
        return this.#read(2, (offset: number) => this.#view.getInt16(offset));
      case 0xd2:
        return this.#read(4, (offset: number) => this.#view.getInt32(offset));
      case 0xd3:
        return this.#read(8, (offset: number) => Number(this.#view.getBigInt64(offset)));
      case 0xd4: {
        const extensionType: number = this.#readUInt8();
        if (extensionType === RECORD_DEFINITION_EXTENSION_TYPE) {
          return this.#readRecordDefinition();
        }
        // msgpackr encodes `undefined` as `d4 00 00`.
        return this.#skipBytes(1);
      }
      case 0xd5: {
        if (this.#bytes[this.#position] === RECORD_DEFINITION_EXTENSION_TYPE) {
          throw new Error(`Unsupported two-byte record definition at offset ${start}`);
        }
        return this.#skipExtension(2);
      }
      case 0xd6:
        return this.#skipExtension(4);
      case 0xd7:
        return this.#skipExtension(8);
      case 0xd8:
        return this.#skipExtension(16);
      case 0xd9:
        return this.#readString(this.#readUInt8());
      case 0xda:
        return this.#readString(this.#readUInt16());
      case 0xdb:
        return this.#readString(this.#readUInt32());
      case 0xdc:
        return this.#readArray(this.#readUInt16());
      case 0xdd:
        return this.#readArray(this.#readUInt32());
      case 0xde:
        return this.#readMap(this.#readUInt16());
      case 0xdf:
        return this.#readMap(this.#readUInt32());
      default:
        throw new Error(`Unsupported MessagePack type 0x${token.toString(16)} at offset ${start}`);
    }
  }

  #readRecordDefinition(): unknown {
    const slotOffset: number = this.#position;
    const slot: number = this.#readUInt8();
    if (slot < FIRST_RECORD_SLOT || slot > LAST_RECORD_SLOT) {
      throw new Error(`Unsupported record slot 0x${slot.toString(16)} at offset ${slotOffset}`);
    }
    const fields: unknown = this.#readValue();
    if (!Array.isArray(fields) || !fields.every((field: unknown) => typeof field === 'string')) {
      throw new Error(`Invalid record definition at offset ${slotOffset}`);
    }
    this.#records.set(slot, fields);
    this.#recordsMode = true;
    return this.#readRecord(fields);
  }

  #readRecord(fields: string[]): Record<string, unknown> {
    this.#enter();
    const result: Record<string, unknown> = {};
    for (const field of fields) {
      result[field] = this.#readValue();
    }
    this.#depth--;
    return result;
  }

  #readArray(length: number): unknown[] {
    this.#enter();
    const result: unknown[] = [];
    for (let i: number = 0; i < length; i++) {
      result.push(this.#readValue());
    }
    this.#depth--;
    return result;
  }

  #readMap(size: number): Map<unknown, unknown> {
    this.#enter();
    const result: Map<unknown, unknown> = new Map();
    for (let i: number = 0; i < size; i++) {
      const key: unknown = this.#readValue();
      result.set(key, this.#readValue());
    }
    this.#depth--;
    return result;
  }

  #readString(length: number): string {
    this.#ensureAvailable(length);
    const start: number = this.#position;
    this.#position += length;
    return this.#bytes.toString('utf8', start, this.#position);
  }

  #readBytes(length: number): Uint8Array {
    this.#ensureAvailable(length);
    const start: number = this.#position;
    this.#position += length;
    return this.#bytes.subarray(start, this.#position);
  }

  #skipExtension(length: number): undefined {
    // Skip the extension type and the payload
    return this.#skipBytes(length + 1);
  }

  #skipBytes(length: number): undefined {
    this.#ensureAvailable(length);
    this.#position += length;
    return undefined;
  }

  #readUInt8(): number {
    this.#ensureAvailable(1);
    return this.#bytes[this.#position++];
  }

  #readUInt16(): number {
    return this.#read(2, (offset: number) => this.#view.getUint16(offset));
  }

  #readUInt32(): number {
    return this.#read(4, (offset: number) => this.#view.getUint32(offset));
  }

  #read<T>(length: number, reader: (offset: number) => T): T {
    this.#ensureAvailable(length);
    const value: T = reader(this.#position);
    this.#position += length;
    return value;
  }

  #ensureAvailable(length: number): void {
    if (this.#position + length > this.#bytes.length) {
      throw new Error(`Unexpected end of MessagePack data at offset ${this.#position}`);
    }
  }

  #enter(): void {
    if (++this.#depth > MAX_DEPTH) {
      throw new Error(`MessagePack values are nested more than ${MAX_DEPTH} levels deep`);
    }
  }
}

/**
 * Decodes a value that msgpackr encoded with `useRecords: true`.
 * @param bytes - The encoded value
 * @returns The decoded value
 */
export function decodeMsgpackr(bytes: Uint8Array): unknown {
  return new MsgpackrDecoder(bytes).decode();
}
