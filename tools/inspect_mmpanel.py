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
U32 = 0xFFFFFFFF
TARGET_MASK = 0x3FFFFFFF
NATIVE_NAMES = {"CreateFile", "ReadFile", "WriteFile", "GetPrivateProfileString",
                "WritePrivateProfileString"}
STORAGE_TYPES = {"Registry", "RegistryKey", "File", "FileStream", "XmlSerializer"}


def decode_dispatch(raw):
    # Resource length is a multiple of four in this build. Port only its full-word path
    # from MethodDef 0x06007533 (IL_0073–IL_043b), with uint32 wraparound.
    a, c, d, e = 1573726024, 26168453, 2014847981, 1285048022
    c = ((c * c) & U32) % ((e * 1912984321) & U32)
    a = ((a << 10) | (a >> 22)) & U32
    e ^= c
    s16 = (c + 0x8000) % 0x10000 - 0x8000
    d = ((s16 - c) & U32) // d + s16
    constant = (((a << 16) - e) & U32) ^ a
    state = 0
    decoded = bytearray()
    for (word,) in struct.iter_unpack("<I", raw):
        t = ((state ^ (state >> 27)) + a) & U32
        t = (((t ^ (t << 27)) & U32) + e) & U32
        state = (state + (t ^ (t >> 1)) + d + constant) & U32
        decoded.extend(struct.pack("<I", state ^ word))
    return decoded


def token(value):
    return f"0x{value:08x}"


def inspect(path):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != ASSEMBLY_SHA256:
        raise ValueError("expected the extracted MMPanel.exe from installer 4.64")
    pe = dnfile.dnPE(data=data)
    m = pe.net.mdtables
    raw = next(r.data for r in pe.net.resources if str(r.name) == RESOURCE)
    decoded = decode_dispatch(raw)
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
    args = parser.parse_args()
    try:
        result = inspect(args.assembly)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
