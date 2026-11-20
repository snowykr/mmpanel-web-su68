# /// script
# requires-python = ">=3.10"
# dependencies = ["dnfile==0.18.0", "dncil==1.0.2"]
# ///
"""Summarize HID and persistence call sites in the known MMPanel 4.64 binary."""

import argparse
import hashlib
import json
import struct
from collections import Counter, defaultdict
from pathlib import Path

import dnfile
from dncil.cil.body.reader import read_method_body_from_bytes


ASSEMBLY_SHA256 = "6407ec5175e27acf2a80653220755095d108054dd6b2a9da3f23df056b16779f"
DISPATCH_SHA256 = "2ed4d9d7c13991fa3c7628b9502943786de9a9b5f5840cd5b69242bc8af065d9"
RESOURCE = "FAsRLZLhUKE73PCJDP.vyoXU3GvRYkIkEemyM"
BODY_RESOURCE = "lKt0jPlNL40xrN9Nb1.ScT2Fpw3Xcwpjj7pST"
BODY_RESOURCE_SHA256 = "57f78738ed6dfd12b0d78af6b14fa1da78fef3db5ed4cc35e3a50ed072dba233"
BODY_DECODED_SHA256 = "61987ee97443a18cc9d4cb21fbeed872d2a4ab3a31029822cacb8d76e543a2a2"
BODY_BLOCK_XOR = 0x2E8B6AB0
HID_BODY_METHODS = (0x55, 0x56, 0x57, 0x7B, 0x7C, 0x7F)
BODY_KEY = bytes.fromhex("21fef4803b8ae1e0046cbaf7523ad08dead9629e8464a03bdc6e85f48dab7569")
U32 = 0xFFFFFFFF
TARGET_MASK = 0x3FFFFFFF
NATIVE_NAMES = {"CreateFile", "ReadFile", "WriteFile", "GetPrivateProfileString",
                "WritePrivateProfileString"}
STORAGE_TYPES = {"Registry", "RegistryKey", "File", "FileStream", "XmlSerializer"}


def decode_words(raw, key_words=()):
    # Shared uint32 recurrence. The dispatch resource has no key words;
    # the body resource adds one little-endian key word before each update.
    a, c, d, e = 1573726024, 26168453, 2014847981, 1285048022
    c = ((c * c) & U32) % ((e * 1912984321) & U32)
    a = ((a << 10) | (a >> 22)) & U32
    e ^= c
    s16 = (c + 0x8000) % 0x10000 - 0x8000
    d = ((s16 - c) & U32) // d + s16
    constant = (((a << 16) - e) & U32) ^ a
    state = 0
    decoded = bytearray(len(raw))
    full, leftover = divmod(len(raw), 4)

    def advance(state, index):
        if key_words:
            state = (state + key_words[index % len(key_words)]) & U32
        t = ((state ^ (state >> 27)) + a) & U32
        t = (((t ^ (t << 27)) & U32) + e) & U32
        return (state + (t ^ (t >> 1)) + d + constant) & U32

    for index, (word,) in enumerate(struct.iter_unpack("<I", memoryview(raw)[:full * 4])):
        state = advance(state, index)
        struct.pack_into("<I", decoded, index * 4, state ^ word)
    if leftover:
        # The pinned body resource has one trailing byte. No other partial
        # length is needed or verified for these inputs.
        if leftover != 1 or not key_words:
            raise ValueError("unexpected partial resource word")
        decoded[-1] = raw[-1] ^ (advance(state, full) & 0xFF)
    return decoded


def decode_body_resource(raw):
    if hashlib.sha256(raw).hexdigest() != BODY_RESOURCE_SHA256:
        raise ValueError("unexpected protected body resource")
    decoded = decode_words(raw, struct.unpack("<8I", BODY_KEY))
    # IL_2b82–IL_2b8f applies a 64-bit XOR with a zero high dword
    # to every complete eight-byte block after the rolling transform.
    for offset in range(0, len(decoded) - 7, 8):
        word, = struct.unpack_from("<I", decoded, offset)
        struct.pack_into("<I", decoded, offset, word ^ BODY_BLOCK_XOR)
    if hashlib.sha256(decoded).hexdigest() != BODY_DECODED_SHA256:
        raise ValueError("decoded body resource does not match the expected digest")
    return decoded


def parse_body_table(data):
    if len(data) < 12:
        raise ValueError("truncated protected body header")
    patches, mode = struct.unpack_from("<II", data)
    offset = 8 + patches * 8
    if mode != 0 or offset + 4 > len(data):
        raise ValueError("unexpected protected body header")
    count, = struct.unpack_from("<I", data, offset)
    offset += 4
    if count > (len(data) - offset) // 13:
        raise ValueError("protected body count exceeds input")
    bodies = {}
    for _ in range(count):
        if offset + 12 > len(data):
            raise ValueError("truncated protected body record")
        rva, kind, size = struct.unpack_from("<III", data, offset)
        offset += 12
        end = offset + size
        if kind >= 0x70000000 or not size or end > len(data) or rva in bodies:
            raise ValueError("invalid or unsupported protected body record")
        bodies[rva] = memoryview(data)[offset:end]
        offset = end
    if offset != len(data):
        raise ValueError("unexpected data after protected body records")
    return patches, bodies


def method_body_rvas(pe):
    result = defaultdict(list)
    for idx, row in enumerate(pe.net.mdtables.MethodDef.rows, 1):
        if row.Rva and not row.struct.ImplFlags & 3:
            body = read_method_body_from_bytes(pe.get_data(row.Rva, 65536))
            result[row.Rva + body.header_size].append(idx)
    return result


def inspect_body_resource(pe):
    raw = next(r.data for r in pe.net.resources if str(r.name) == BODY_RESOURCE)
    decoded = decode_body_resource(raw)
    patches, bodies = parse_body_table(decoded)
    rvas = method_body_rvas(pe)
    if any(len(rvas.get(rva, ())) != 1 for rva in bodies):
        raise ValueError("protected body does not map to one MethodDef")
    methods = pe.net.mdtables.MethodDef.rows
    indices = {rvas[rva][0]: rva for rva in bodies}
    anchors = []
    for idx in HID_BODY_METHODS:
        rva = indices[idx]
        anchors.append({"method": token(0x06000000 | idx), "name": str(methods[idx - 1].Name),
                        "body_rva": hex(rva), "bytes": len(bodies[rva])})
    return {
        "assembly_sha256": ASSEMBLY_SHA256,
        "resource": BODY_RESOURCE,
        "resource_bytes": len(raw),
        "resource_sha256": BODY_RESOURCE_SHA256,
        "decoded_sha256": BODY_DECODED_SHA256,
        "prefix_entries": patches,
        "method_records": len(bodies),
        "unique_method_matches": len(indices),
        "hid_anchors": anchors,
    }


def token(value):
    return f"0x{value:08x}"


def inspect(path, *, body_resource=False):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != ASSEMBLY_SHA256:
        raise ValueError("expected the extracted MMPanel.exe from installer 4.64")
    pe = dnfile.dnPE(data=data)
    if body_resource:
        return inspect_body_resource(pe)
    m = pe.net.mdtables
    raw = next(r.data for r in pe.net.resources if str(r.name) == RESOURCE)
    decoded = decode_words(raw)
    if hashlib.sha256(decoded).hexdigest() != DISPATCH_SHA256:
        raise ValueError("decoded resource does not match the expected digest")

    entries = dict(struct.iter_unpack("<II", decoded))
    tables = {6: m.MethodDef, 10: m.MemberRef, 43: m.MethodSpec}
    if len(entries) * 8 != len(decoded) or any(
        not (key >> 24 == 4 and 0 < (key & 0xFFFFFF) <= len(m.Field.rows)
             and (target & TARGET_MASK) >> 24 in tables
             and 0 < (target & 0xFFFFFF) <= len(tables[(target & TARGET_MASK) >> 24].rows))
        for key, target in entries.items()
    ):
        raise ValueError("invalid dispatch table")

    targets = {}
    for row in m.ImplMap.rows:
        name = str(row.ImportName)
        if name.startswith(("Hid", "SetupDi")) or name in NATIVE_NAMES:
            targets[0x06000000 | row.MemberForwarded.row_index] = f"{row.ImportScope.row.Name}!{name}"
    storage = {}
    for i, row in enumerate(m.MemberRef.rows, 1):
        cls = getattr(row.Class, "row", None)
        typ = str(getattr(cls, "TypeName", ""))
        if typ in STORAGE_TYPES:
            storage[0x0A000000 | i] = f"{typ}.{row.Name}"

    owners = {}
    field_owners = {}
    for typ in m.TypeDef.rows:
        name = ".".join(filter(None, (str(typ.TypeNamespace), str(typ.TypeName))))
        owners.update((row.row_index, name) for row in typ.MethodList)
        field_owners.update((row.row_index, name) for row in typ.FieldList)
    fields = defaultdict(list)
    for field, value in entries.items():
        fields[value & TARGET_MASK].append(field)
    xrefs = defaultdict(list)
    direct = defaultdict(list)
    symbols = targets | storage
    tail_returns = Counter()
    decoded_count = 0
    for i, row in enumerate(m.MethodDef.rows, 1):
        if not row.Rva or row.struct.ImplFlags & 3:
            continue
        body = read_method_body_from_bytes(pe.get_data(row.Rva, 65536))
        decoded_count += 1
        # Count exact on-disk return-only shapes, not presumed restored bodies.
        if body.code_size == 4:
            shape = tuple(ins.opcode.name for ins in body.instructions)
            if shape[:2] == ("nop", "nop") and shape[-1:] == ("ret",):
                tail_returns[" ".join(shape)] += 1
        for op in body.instructions:
            operand = getattr(op.operand, "value", None)
            opcode = op.opcode.name
            if not isinstance(operand, int):
                continue
            if opcode == "ldsfld" and operand in entries:
                group = xrefs
            elif opcode in {"call", "callvirt", "newobj", "ldftn", "ldvirtftn"} and operand in symbols:
                group = direct
            else:
                continue
            group[operand].append({"method": token(0x06000000 | i), "owner": owners.get(i),
                                   "offset": f"IL_{op.offset - body.header_size:04x}", "opcode": opcode})

    return {
        "assembly_sha256": ASSEMBLY_SHA256,
        "resource": RESOURCE,
        "resource_bytes": len(raw),
        "decoded_sha256": DISPATCH_SHA256,
        "dispatch_entries": len(entries),
        "decoded_bodies": decoded_count,
        "four_byte_return_shapes": dict(sorted(tail_returns.items())),
        "native_and_storage": [
            {"target": token(t), "name": name, "direct_refs": direct[t],
             "delegates": [{"field": token(field), "owner": field_owners.get(field & 0xFFFFFF),
                            "field_loads": xrefs[field]}
                           for field in fields[t]]}
            for t, name in symbols.items() if t in targets or fields[t] or direct[t]
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assembly", type=Path)
    parser.add_argument("--body-resource", action="store_true", help="decode the protected body table and resolve HID anchors without loading the assembly")
    args = parser.parse_args()
    try:
        result = inspect(args.assembly, body_resource=args.body_resource)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
