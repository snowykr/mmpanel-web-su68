# /// script
# requires-python = ">=3.10"
# dependencies = ["dnfile==0.18.0", "dncil==1.0.2"]
# ///
"""Disassemble MMPanel 4.64 protected method bodies with managed names resolved.

Usage:
  uv run tools/dump_mmpanel_il.py <MMPanel.exe> name <TypeFullName>
  uv run tools/dump_mmpanel_il.py <MMPanel.exe> il <0x06000000-token>

The packed assembly stores stub bodies in MethodDef; real IL lives in the
protected body resource. Bodies are matched by MethodDef.Rva plus the stub
header size, and operands are resolved against the metadata tables so call and
field targets read as names instead of raw tokens.
"""
import argparse
import importlib.util
import struct
import sys
from pathlib import Path

import dnfile
from dncil.cil.body.reader import read_method_body_from_bytes

TOOLS = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('inspect_mmpanel', TOOLS / 'inspect_mmpanel.py')
if spec is None or spec.loader is None:
    raise SystemExit('inspect_mmpanel.py is required next to this script')
inspect_mmpanel = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inspect_mmpanel)
im = inspect_mmpanel


def load_bodies(pe):
    raw = next(r.data for r in pe.net.resources if str(r.name) == im.BODY_RESOURCE)
    return im.parse_body_table(im.decode_body_resource(raw))[1]


def body_by_method(pe, bodies):
    table = {}
    for idx, row in enumerate(pe.net.mdtables.MethodDef.rows, 1):
        if not row.Rva:
            continue
        stub = read_method_body_from_bytes(pe.get_data(row.Rva, 65536))
        raw = bodies.get(row.Rva + stub.header_size)
        if raw is not None:
            table[idx] = raw
    return table


def method_owners(pe):
    owners = {}
    for row in pe.net.mdtables.TypeDef.rows:
        full = f'{row.TypeNamespace}.{row.TypeName}'.strip('.')
        for entry in row.MethodList:
            owners[entry.row_index] = full
    return owners


def resolve(pe, value, owners=None):
    kind = (value >> 24) & 0xFF
    index = value & 0xFFFFFF
    t = pe.net.mdtables
    try:
        if kind == 0x06:
            name = t.MethodDef.rows[index - 1].Name
            owner = owners.get(index) if owners else None
            return f'MethodDef:{owner}::{name}' if owner else f'MethodDef:{name}'
        if kind == 0x0A:
            row = t.MemberRef.rows[index - 1]
            cls = row.Class.row
            owner = f'{cls.TypeNamespace}.{cls.TypeName}'.strip('.') if hasattr(cls, 'TypeName') else '?'
            return f'MemberRef:{owner}::{row.Name}'
        if kind == 0x04:
            return f'Field:{t.Field.rows[index - 1].Name}'
        if kind == 0x01:
            row = t.TypeRef.rows[index - 1]
            return f'TypeRef:{row.TypeNamespace}.{row.TypeName}'.strip('.')
        if kind == 0x02:
            row = t.TypeDef.rows[index - 1]
            return f'TypeDef:{row.TypeNamespace}.{row.TypeName}'.strip('.')
    except (IndexError, AttributeError):
        return None
    return None


RESOLVABLE = {'call', 'callvirt', 'newobj', 'ldftn', 'ldsfld', 'ldfld', 'stfld', 'ldtoken'}
# The protected build loads literals with `ldc.i4 <offset>` followed by a call
# to this getter, which returns the UTF-16 string stored at that table offset.
STRING_GETTER = 0x06007535
STRING_LOOKAHEAD = 4


def load_strings(path):
    if path is None or not path.exists():
        return {}
    data = path.read_bytes()
    strings = {}
    offset = 0
    while offset + 4 <= len(data):
        size, = struct.unpack_from('<I', data, offset)
        if size % 2 or offset + 4 + size > len(data):
            raise ValueError(f'invalid protected string record at {offset}')
        strings[offset] = data[offset + 4:offset + 4 + size].decode('utf-16le')
        offset += 4 + size
    return strings


def disassemble(pe, raw, strings=None, owners=None, show_tokens=False):
    strings = strings or {}
    header = struct.pack('<HHII', 0x3003, 8, len(raw), 0)
    body = read_method_body_from_bytes(header + bytes(raw))
    instructions = list(body.instructions)
    for position, ins in enumerate(instructions):
        op = ins.opcode.name
        value = getattr(ins.operand, 'value', ins.operand)
        note = ''
        if isinstance(value, int) and op in RESOLVABLE:
            name = resolve(pe, value, owners)
            if name:
                note = f'  ; 0x{value:08x} {name}' if show_tokens else f'  ; {name}'
        elif op == 'ldc.i4' and value in strings:
            ahead = instructions[position + 1:position + 1 + STRING_LOOKAHEAD]
            if any(getattr(i.operand, 'value', None) == STRING_GETTER for i in ahead):
                note = f'  ; str={strings[value]!r}'
        yield f'IL_{ins.offset:04x} {op} {value}{note}'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('assembly', type=Path)
    parser.add_argument('mode', choices=('name', 'il'))
    parser.add_argument('target')
    parser.add_argument('--strings', type=Path, default=TOOLS.parent / 'artifacts' / 'mmpanel' / 'model-strings.bin',
                        help='decoded protected string table (offset -> UTF-16 literal)')
    parser.add_argument('--tokens', action='store_true', help='print operand tokens next to resolved names')
    args = parser.parse_args()
    pe = dnfile.dnPE(str(args.assembly))
    bodies = load_bodies(pe)
    if args.mode == 'name':
        methods = pe.net.mdtables.MethodDef.rows
        for idx, row in enumerate(pe.net.mdtables.TypeDef.rows, 1):
            full = f'{row.TypeNamespace}.{row.TypeName}'.strip('.')
            if full != args.target:
                continue
            table = body_by_method(pe, bodies)
            for entry in row.MethodList:
                print(f'0x{0x06000000 | entry.row_index:08x} {methods[entry.row_index - 1].Name}'
                      f' bytes={len(table.get(entry.row_index, b""))}')
        return
    token = int(args.target, 16)
    table = body_by_method(pe, bodies)
    raw = table.get(token & 0xFFFFFF)
    row = pe.net.mdtables.MethodDef.rows[(token & 0xFFFFFF) - 1]
    print(f'== 0x{token:08x} {row.Name} bytes={len(raw) if raw else 0}')
    if raw:
        owners = method_owners(pe)
        for line in disassemble(pe, raw, load_strings(args.strings), owners, args.tokens):
            print(line)


if __name__ == '__main__':
    sys.exit(main())
