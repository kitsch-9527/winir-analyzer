#!/usr/bin/env python3
"""
Deep analysis of HipsLog.exe binary - extract schema-to-logtype mappings
and enum value tables by scanning the binary's data sections.
"""
import struct
import os
import re
import json

BINARY = r"E:\tmp\bin\HipsLog.exe"

def find_all_string_offsets(data, min_len=4):
    """Find all printable ASCII/UTF-8 string offsets."""
    results = []
    i = 0
    while i < len(data):
        if 0x20 <= data[i] <= 0x7e:
            j = i
            while j < len(data) and 0x20 <= data[j] <= 0x7e:
                j += 1
            if j - i >= min_len:
                results.append((i, data[i:j].decode('ascii', errors='replace')))
            i = j
        else:
            i += 1
    return results

def find_wide_string_offsets(data, min_len=4):
    """Find UTF-16LE string offsets."""
    results = []
    i = 0
    while i < len(data) - 1:
        # Check if this could be start of UTF-16LE
        b0, b1 = data[i], data[i+1]
        if 0x20 <= b0 <= 0x7e and b1 == 0x00:
            j = i
            chars = []
            while j < len(data) - 1:
                b0, b1 = data[j], data[j+1]
                if b1 == 0x00 and 0x20 <= b0 <= 0x7e:
                    chars.append(chr(b0))
                    j += 2
                elif b0 == 0x00 and b1 == 0x00:
                    break
                else:
                    break
            if len(chars) >= min_len:
                results.append((i, ''.join(chars)))
            i = j if j > i else i + 2
        else:
            i += 1
    return results

def main():
    if not os.path.exists(BINARY):
        print(f"Binary not found: {BINARY}")
        return

    with open(BINARY, 'rb') as f:
        data = f.read()

    print(f"Binary size: {len(data)} bytes")
    print(f"File: {BINARY}")
    print("=" * 60)

    # Find all the schema format strings {s:...}
    schema_pattern = re.compile(rb'\{[sbiIfo\?,\s:]{3,100}')
    schema_matches = schema_pattern.findall(data)
    print(f"\n=== All Schema Format Strings Found ({len(schema_matches)}) ===")
    for s in sorted(set(m.decode('ascii') for m in schema_matches)):
        print(f"  {s}")

    # Look for log_category values near 'detail_' fields
    print("\n=== Detail Fields Context Analysis ===")
    detail_fields = set()
    off = 0
    while True:
        idx = data.find(b'detail_', off)
        if idx == -1:
            break
        # Read the surrounding context (up to 100 bytes before and after)
        start = max(0, idx - 50)
        end = min(len(data), idx + 100)
        context = data[start:end]
        detail_fields.add(data[idx:idx+100].split(b'\x00')[0].decode('ascii', errors='replace'))
        off = idx + 1

    for f in sorted(detail_fields):
        print(f"  {f}")

    # Find wide string dictionary keys that contain numbers (enum mappings)
    wide_strings = find_wide_string_offsets(data, min_len=2)
    enum_like = [(off, s) for off, s in wide_strings
                 if any(c.isdigit() for c in s) and not s.startswith(('http', '//', '\\'))]

    print(f"\n=== Enum-like wide strings ({len(enum_like)}) ===")
    for off, s in enum_like[:50]:
        print(f"  0x{off:x}: {s}")

    # Find all patterns like "xxx_log_summary" or "xxx_log_detail"
    print("\n=== Log Summary/Detail entries ===")
    for off, s in find_all_string_offsets(data):
        if '_log_' in s and ('summary' in s.lower() or 'detail' in s.lower()):
            print(f"  0x{off:x}: {s}")

    # Look for HIPSDB function calls / import entries
    print("\n=== Near references to detail_* fields (looking for structure) ===")
    # Search for proximity patterns
    for off, s in find_all_string_offsets(data):
        if s in ('logtype', 'treatment', 'result', 'scan_mask', 'token', 'solid', 'fid', 'guid'):
            print(f"  0x{off:x}: {s}")

    # Look for adjacent byte patterns that might be field IDs
    print("\n=== Numeric field mappings near enum keys ===")
    for pattern in [b'pua_', b'blocked', b'pass', b'treat_', b'quaran_']:
        off = 0
        while True:
            idx = data.find(pattern, off)
            if idx == -1:
                break
            # Check bytes before and after for numeric values
            before = data[max(0, idx-8):idx]
            after = data[idx+len(pattern):idx+len(pattern)+8]
            # Check if there's a nearby integer that could be the enum value
            near_bytes = before + after
            print(f"  0x{idx:x}: ...{before.hex()} {pattern.decode()} {after.hex()}...")
            off = idx + 1

if __name__ == '__main__':
    main()
