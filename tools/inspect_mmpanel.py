# /// script
# requires-python = ">=3.10"
# dependencies = ["dnfile==0.18.0", "dncil==1.0.2"]
# ///
"""Summarize HID and persistence call sites in pinned MMPanel binaries."""

import argparse
import hashlib
import json
import struct
import zlib
from collections import Counter, defaultdict
from pathlib import Path

import dnfile
from dncil.cil.body.reader import read_method_body_from_bytes


ASSEMBLY_SHA256 = "6407ec5175e27acf2a80653220755095d108054dd6b2a9da3f23df056b16779f"
DISPATCH_SHA256 = "2ed4d9d7c13991fa3c7628b9502943786de9a9b5f5840cd5b69242bc8af065d9"
RESOURCE = "FAsRLZLhUKE73PCJDP.vyoXU3GvRYkIkEemyM"
ASSEMBLY_541_SHA256 = "a92dfca91d99f27ecaaa2114537b78dbd1d8727a32f3bf9922ee51f7fe649cb5"
DISPATCH_541_RESOURCE = "2QV9ONSkuurvW9FAdU.dMClQR5pGsDsgmAxYm"
DISPATCH_541_SHA256 = "05777f21ab6980f6933cd6e52a8049eca10987ff3abe02a3339fdab6b1a63495"
BODY_RESOURCE = "lKt0jPlNL40xrN9Nb1.ScT2Fpw3Xcwpjj7pST"
BODY_RESOURCE_SHA256 = "57f78738ed6dfd12b0d78af6b14fa1da78fef3db5ed4cc35e3a50ed072dba233"
BODY_DECODED_SHA256 = "61987ee97443a18cc9d4cb21fbeed872d2a4ab3a31029822cacb8d76e543a2a2"
BODY_BLOCK_XOR = 0x2E8B6AB0
HID_BODY_METHODS = (0x55, 0x56, 0x57, 0x7B, 0x7C, 0x7F)
BODY_KEY = bytes.fromhex("21fef4803b8ae1e0046cbaf7523ad08dead9629e8464a03bdc6e85f48dab7569")
BODY_541_RESOURCE = "D6l9FBggqqR9wY9Brd.WqrDGpO83VBBwlcTSw"
BODY_541_RESOURCE_SHA256 = "28b8f44f1c2b9fa2d9ca177f6761bb5bad0c34a84b6a34cb7b991d4ff11e98ca"
BODY_541_DECODED_SHA256 = "90d43de8b9ad32e1872e6d4767d305425f73bd702910eba9a4957570d9c76409"
BODY_541_BLOCK_XOR = 0x44F02032
BODY_541_KEY = bytes.fromhex("2e2f2cebcce88d5a2ecdf32ad76c75c8e031989ec7af7768a14614cfc676c86b")
HID_541_BODY_METHODS = (*HID_BODY_METHODS, 0x850E, 0x8514, 0x851B)
STRING_RESOURCE = "k0LlYIpVMGchjMtn38.x8pUPA4xRL1GrWSLVT"
STRING_RESOURCE_SHA256 = "6d045211d9ef92ec3481ef1a27092a6d6a2c36758ce0cc8f18d48ee412244f36"
STRING_DECODED_SHA256 = "d1f70fb337b8d5f82d002fcc8fee17e60cfb9ffcab01433c5b40907b7d81d485"
STRING_KEY = bytes.fromhex("83e6318568bb8f897069a00a2539155f7acd2bbba52e38e8ab036f2da8a200dd")
STRING_541_RESOURCE = "Uj16t6hoSfv1Z7c8iw.nnaOXysdVSmX8AXWiJ"
STRING_541_RESOURCE_SHA256 = "4d350f942c0b0f944b792461c5eecd057d7582901a9b534e8690fc52eb54cba2"
STRING_541_DECODED_SHA256 = "f563a5c2eeb34dead46072a12dbc2a2721f13491356194b16cd6bdea24a8d73e"
STRING_541_KEY = bytes.fromhex("8959c8ed7dbbf62672169335a82dae2b865124db8db668c656fe70e4e85d97cf")
LAYOUT_RESOURCE = "Px2OVFDWU0BIyVrWeQ.IFsT9brwaxQd8jeeAA"
LAYOUT_RESOURCE_SHA256 = "0b55f5bc7bbd66c8be90efc31de14d9b0088b30ed1c8eefb7b3baea0c820e864"
LAYOUT_DECODED_SHA256 = "65d345ae59a483e9e9a286e86ad1e3a6f1ddf6166b9577181d19246c1d112cfe"
LAYOUT_ASSEMBLY_SHA256 = "61333a5000e8006e14da11e6baa14d50eddb37ba5eec1284e426892ef530da3c"
LAYOUT_KEY = bytes.fromhex("dab151d9e2adf9b368c5794e450c53d9a0786f0e3bed77946f78c693703ea8fc")
LAYOUT_ASSEMBLY_BYTES = 10_463_232
LAYOUT_541_RESOURCE = "urUIQjZJ10IK86OMQA.bWjrkWJSHWuVGWglpq"
LAYOUT_541_RESOURCE_SHA256 = "421a14701d0ddb6e6a58a94ec1261c37ea766a03dcedb7acb97ad66f6db4ba12"
LAYOUT_541_DECODED_SHA256 = "6d8433ce49fe5d0349d8928eb5b947f180a57066314780a9404fc998428a2e76"
LAYOUT_541_ASSEMBLY_SHA256 = "f335e0b05082dc152be6104a276c444710ad33d85204567b2cfa640ab2542c3e"
LAYOUT_541_KEY = bytes.fromhex("aa594db0125332ed7801da2d42dbfd3a63e065b801f4b31421ab5dd492ba28fa")
LAYOUT_541_ASSEMBLY_BYTES = 13_120_512
# Offsets used by PRODUCT_ID_LIST row 130 and SU68 labels in method 0x06000528.
SU68_STRING_OFFSETS = (3268, 5400, 3374, 3388, 9466, 84772)
# PRODUCT_ID_LIST row 43 and the J2W68 EQ, magnetic, and Programming caches.
SU68_541_STRING_OFFSETS = (3432, 4224, 3538, 3552, 25092, 25194, 25226, 25776, 25258, 25282, 25730)
U32 = 0xFFFFFFFF
TARGET_MASK = 0x3FFFFFFF
NATIVE_NAMES = {"CreateFile", "ReadFile", "WriteFile", "GetPrivateProfileString",
                "WritePrivateProfileString"}
STORAGE_TYPES = {"Registry", "RegistryKey", "File", "FileStream", "XmlSerializer"}


def decode_words(raw, key_words=()):
    # Shared uint32 recurrence. Keyed resources add a little-endian key
    # word before each update.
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


def decode_541_words(raw, key_words=()):
    # Delegate loader 0x0600a254 IL_0141–02d0; body loader 0x0600a25c
    # adds a rotating LE32 key word at IL_2eb1–2eb6 before IL_5f08–6097.
    a_seed, b_seed, d_seed = 796727194, 1912180221, 1724473875
    c = (b_seed + 651452611 + a_seed) & U32
    a = ((a_seed * a_seed) & U32) % ((c * c) & U32)
    b = (b_seed + c) & U32
    d = ((d_seed << 9) | (d_seed >> 23)) & U32
    constant = (((b << 14) + a) & U32) ^ b
    state = 0
    decoded = bytearray(len(raw))
    full, leftover = divmod(len(raw), 4)

    def advance(state, index):
        if key_words:
            state = (state + key_words[index % len(key_words)]) & U32
        t = ((state ^ (state << 7)) + a) & U32
        t = ((t ^ (t >> 25)) + b) & U32
        t = (t ^ (t << 12)) & U32
        return (state + t + d + constant) & U32

    for index, (word,) in enumerate(struct.iter_unpack("<I", memoryview(raw)[:full * 4])):
        state = advance(state, index)
        struct.pack_into("<I", decoded, index * 4, state ^ word)
    if leftover:
        if leftover != 1 or not key_words:
            raise ValueError("unexpected partial resource word")
        decoded[-1] = raw[-1] ^ (advance(state, full) & 0xFF)
    return decoded


BODY_PROFILES = {
    ASSEMBLY_SHA256: (BODY_RESOURCE, BODY_RESOURCE_SHA256, BODY_DECODED_SHA256,
                      decode_words, BODY_KEY, BODY_BLOCK_XOR, HID_BODY_METHODS),
    ASSEMBLY_541_SHA256: (BODY_541_RESOURCE, BODY_541_RESOURCE_SHA256, BODY_541_DECODED_SHA256,
                          decode_541_words, BODY_541_KEY, BODY_541_BLOCK_XOR, HID_541_BODY_METHODS),
}


def load_body_table(pe, assembly_digest):
    resource, raw_digest, decoded_digest, decode, key, block_xor, _ = BODY_PROFILES[assembly_digest]
    raw = next(r.data for r in pe.net.resources if str(r.name) == resource)
    if hashlib.sha256(raw).hexdigest() != raw_digest:
        raise ValueError("unexpected protected body resource")
    decoded = decode(raw, struct.unpack("<8I", key))
    # The loader XORs the low dword of every complete eight-byte block
    # after the rolling transform (4.64 IL_2b82–2b8f; 5.4.1.0 IL_3dca–3dd2).
    for offset in range(0, len(decoded) - 7, 8):
        word, = struct.unpack_from("<I", decoded, offset)
        struct.pack_into("<I", decoded, offset, word ^ block_xor)
    if hashlib.sha256(decoded).hexdigest() != decoded_digest:
        raise ValueError("decoded body resource does not match the expected digest")
    patches, bodies = parse_body_table(decoded)
    return len(raw), patches, bodies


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


def match_body_methods(pe, bodies):
    rvas = method_body_rvas(pe)
    if any(len(rvas.get(rva, ())) != 1 for rva in bodies):
        raise ValueError("protected body does not map to one MethodDef")
    return {rvas[rva][0]: rva for rva in bodies}


def inspect_body_resource(pe, assembly_digest):
    resource, raw_digest, decoded_digest, _, _, _, anchor_indices = BODY_PROFILES[assembly_digest]
    resource_bytes, patches, bodies = load_body_table(pe, assembly_digest)
    indices = match_body_methods(pe, bodies)
    methods = pe.net.mdtables.MethodDef.rows
    anchors = []
    for idx in anchor_indices:
        rva = indices[idx]
        anchors.append({"method": token(0x06000000 | idx), "name": str(methods[idx - 1].Name),
                        "body_rva": hex(rva), "bytes": len(bodies[rva])})
    return {
        "assembly_sha256": assembly_digest,
        "resource": resource,
        "resource_bytes": resource_bytes,
        "resource_sha256": raw_digest,
        "decoded_sha256": decoded_digest,
        "prefix_entries": patches,
        "method_records": len(bodies),
        "unique_method_matches": len(indices),
        "hid_anchors": anchors,
    }


def parse_string_table(data):
    strings = {}
    offset = 0
    while offset < len(data):
        if offset + 4 > len(data):
            raise ValueError("truncated protected string length")
        size, = struct.unpack_from("<I", data, offset)
        end = offset + 4 + size
        if size % 2 or end > len(data):
            raise ValueError("invalid protected string length")
        strings[offset] = data[offset + 4:end].decode("utf-16le")
        offset = end
    return strings


STRING_PROFILES = {
    ASSEMBLY_SHA256: (STRING_RESOURCE, STRING_RESOURCE_SHA256, STRING_DECODED_SHA256,
                      decode_words, STRING_KEY, SU68_STRING_OFFSETS),
    ASSEMBLY_541_SHA256: (STRING_541_RESOURCE, STRING_541_RESOURCE_SHA256, STRING_541_DECODED_SHA256,
                          decode_541_words, STRING_541_KEY, SU68_541_STRING_OFFSETS),
}


def load_string_table(pe, assembly_digest):
    resource, raw_digest, decoded_digest, decode, key, _ = STRING_PROFILES[assembly_digest]
    raw = next(r.data for r in pe.net.resources if str(r.name) == resource)
    if hashlib.sha256(raw).hexdigest() != raw_digest:
        raise ValueError("unexpected protected string resource")
    decoded = decode(raw, struct.unpack("<8I", key))
    if hashlib.sha256(decoded).hexdigest() != decoded_digest:
        raise ValueError("decoded string resource does not match the expected digest")
    return len(raw), parse_string_table(decoded)


def inspect_string_resource(pe, assembly_digest):
    resource, raw_digest, decoded_digest, _, _, offsets = STRING_PROFILES[assembly_digest]
    resource_bytes, strings = load_string_table(pe, assembly_digest)
    return {
        "assembly_sha256": assembly_digest,
        "resource": resource,
        "resource_bytes": resource_bytes,
        "resource_sha256": raw_digest,
        "decoded_sha256": decoded_digest,
        "string_records": len(strings),
        "anchors": [{"offset": offset, "value": strings[offset]} for offset in offsets],
    }


LAYOUT_PROFILES = {
    ASSEMBLY_SHA256: (LAYOUT_RESOURCE, LAYOUT_RESOURCE_SHA256, LAYOUT_DECODED_SHA256,
                      decode_words, LAYOUT_KEY, LAYOUT_ASSEMBLY_BYTES, LAYOUT_ASSEMBLY_SHA256),
    ASSEMBLY_541_SHA256: (LAYOUT_541_RESOURCE, LAYOUT_541_RESOURCE_SHA256, LAYOUT_541_DECODED_SHA256,
                          decode_541_words, LAYOUT_541_KEY, LAYOUT_541_ASSEMBLY_BYTES, LAYOUT_541_ASSEMBLY_SHA256),
}


def inspect_layout_resource(pe, assembly_digest):
    resource, raw_digest, decoded_digest, decode, key, carrier_size, carrier_digest = LAYOUT_PROFILES[assembly_digest]
    raw = next(r.data for r in pe.net.resources if str(r.name) == resource)
    if hashlib.sha256(raw).hexdigest() != raw_digest:
        raise ValueError("unexpected protected layout resource")
    # The last state XORs the low three bytes of a little-endian partial
    # word. Pad it so the word decoder can process it before truncation.
    padded = raw + bytes((-len(raw)) % 4)
    compressed = decode(padded, struct.unpack("<8I", key))[:len(raw)]
    if hashlib.sha256(compressed).hexdigest() != decoded_digest:
        raise ValueError("decoded layout stream does not match the expected digest")
    inflater = zlib.decompressobj(wbits=-15)
    carrier = inflater.decompress(compressed, carrier_size + 1)
    if (len(carrier) != carrier_size or not inflater.eof
            or inflater.unconsumed_tail or inflater.unused_data
            or hashlib.sha256(carrier).hexdigest() != carrier_digest):
        raise ValueError("unexpected layout resource assembly")
    layout = dnfile.dnPE(data=carrier)
    resources = next(r.data for r in layout.net.resources if str(r.name) == "MMPanel.g.resources")
    prefix = "view/keyboard/j2w68/"
    entries = sorted(
        (entry for entry in resources.entries
         if isinstance(entry.name, str) and entry.name.startswith(prefix) and entry.name.endswith(".baml")),
        key=lambda entry: entry.name,
    )
    if (len(entries) != 58 or len({entry.name for entry in entries}) != len(entries)
            or any(not isinstance(entry.value, bytes) for entry in entries)):
        raise ValueError("unexpected J2W68 BAML inventory")
    layout_entries = []
    for entry in entries:
        value = entry.value
        digest = hashlib.sha256(value).hexdigest()
        comparison_digest = digest
        if assembly_digest == ASSEMBLY_541_SHA256:
            normalized = value.replace(b"MMPanel, Version=5.4.1.0", b"MMPanel, Version=4.6.4.0")
            comparison_digest = hashlib.sha256(normalized).hexdigest()
        layout_entries.append({"path": entry.name, "bytes": len(value), "sha256": digest,
                               "comparison_sha256": comparison_digest})
    return {
        "assembly_sha256": assembly_digest,
        "resource": resource,
        "resource_sha256": raw_digest,
        "decoded_sha256": decoded_digest,
        "carrier_assembly_sha256": carrier_digest,
        "carrier_assembly_bytes": len(carrier),
        "layout_entries": layout_entries,
    }


def inspect_j2w68_roms(pe, directory):
    # File layout and mask are specific to the verified 4.64 bundle.
    fields = {row.Field.row_index: row.Rva for row in pe.net.mdtables.FieldRva.rows}
    mask = pe.get_data(fields[0x796E], 16)
    table = struct.unpack("<256I", pe.get_data(fields[0x7961], 1024))
    images = (
        ("j2w68-1.bin", 0x38000, 0x34000, "ea2741ca49f83b5c444804f16a2f70cab2e087ef19cbc9ee30ca524d07305350"),
        ("j2w68-2.bin", 0x10000, 0xF000, "b7018b1616e11e90a18402cbe4c2b78d173158982d1df3983c42d01807d25e28"),
    )
    reports = []
    for name, size, end, digest in images:
        with (directory / name).open("rb") as source:
            raw = source.read(size + 1)
        if len(raw) != size or hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError(f"unexpected {name}; expected the pinned 4.64 bundle")
        # The integrity field covers the stored (not metadata-unmasked) prefix.
        crc = U32
        for word, in struct.iter_unpack("<I", memoryview(raw)[:end - 4]):
            crc ^= word
            for _ in range(4):
                crc = ((crc << 8) & U32) ^ table[crc >> 24]
        stored_crc = int.from_bytes(raw[end - 4:end], "big") ^ 0x159D1F4B
        if crc != stored_crc:
            raise ValueError(f"integrity check failed for {name}")
        metadata = bytes(a ^ b for a, b in zip(raw[end - 16:end], reversed(mask), strict=True))
        reports.append({
            "file": name, "bytes": size, "sha256": digest,
            "metadata_offset": hex(end - 16),
            "iap_display_version": ".".join(map(str, reversed(metadata[:4]))),
            "model_marker": metadata[8:12].hex(),
            "stored_prefix_crc": f"0x{crc:08x}",
        })
    return {"assembly_sha256": ASSEMBLY_SHA256, "roms": reports}


def token(value):
    return f"0x{value:08x}"


def inspect(path, *, body_resource=False, string_resource=False, layout_resource=False, j2w68_rom_dir=None):
    data = path.read_bytes()
    assembly_digest = hashlib.sha256(data).hexdigest()
    if assembly_digest not in (ASSEMBLY_SHA256, ASSEMBLY_541_SHA256):
        raise ValueError("expected the pinned MMPanel.exe from 4.64 or 5.4.1.0")
    if assembly_digest == ASSEMBLY_541_SHA256 and j2w68_rom_dir is not None:
        raise ValueError("ROM inspection is verified only for MMPanel 4.64")
    pe = dnfile.dnPE(data=data)
    if body_resource:
        return inspect_body_resource(pe, assembly_digest)
    if string_resource:
        return inspect_string_resource(pe, assembly_digest)
    if layout_resource:
        return inspect_layout_resource(pe, assembly_digest)
    if j2w68_rom_dir is not None:
        return inspect_j2w68_roms(pe, j2w68_rom_dir)
    m = pe.net.mdtables
    if assembly_digest == ASSEMBLY_541_SHA256:
        resource, dispatch_digest, decode = DISPATCH_541_RESOURCE, DISPATCH_541_SHA256, decode_541_words
    else:
        resource, dispatch_digest, decode = RESOURCE, DISPATCH_SHA256, decode_words
    raw = next(r.data for r in pe.net.resources if str(r.name) == resource)
    decoded = decode(raw)
    if hashlib.sha256(decoded).hexdigest() != dispatch_digest:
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
        "assembly_sha256": assembly_digest,
        "resource": resource,
        "resource_bytes": len(raw),
        "decoded_sha256": dispatch_digest,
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
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--body-resource", action="store_true", help="decode the protected body table and resolve HID anchors without loading the assembly")
    modes.add_argument("--string-resource", action="store_true", help="decode the protected string table and report SU68 identity strings")
    modes.add_argument("--layout-resource", action="store_true", help="inspect J2W68 BAML identities without loading the resource assembly")
    modes.add_argument("--j2w68-rom-dir", type=Path, help="verify metadata from the two pinned J2W68 update files")
    args = parser.parse_args()
    try:
        result = inspect(args.assembly, body_resource=args.body_resource, string_resource=args.string_resource,
                         layout_resource=args.layout_resource, j2w68_rom_dir=args.j2w68_rom_dir)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
