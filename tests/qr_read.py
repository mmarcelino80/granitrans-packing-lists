"""Strict independent reader for the camera tests, QR Model 2, M, ASCII byte mode.

The input comes from the rendered modules, with no encoder state or expected URL.
Check every parity symbol instead of silently repairing a broken QR in the tests.
"""

# ISO/IEC 18004 level M, versions 1 to 13. Block sizes follow from the
# number of data modules, with the longer blocks placed last.
_BLOCKS = (0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9)
_PARITY = (0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22)


def _bch(value, generator):
    while value.bit_length() >= generator.bit_length():
        value ^= generator << (value.bit_length() - generator.bit_length())
    return value


def _layout(matrix, version):
    """Check all fixed patterns, then read both copies of format and version."""
    n = len(matrix)
    fixed = {}
    for i in range(n):
        fixed[i, 6] = fixed[6, i] = i % 2 == 0

    def square(y, x, radius, black):
        for r in range(max(y - radius, 0), min(y + radius + 1, n)):
            for c in range(max(x - radius, 0), min(x + radius + 1, n)):
                fixed[r, c] = max(abs(y - r), abs(x - c)) in black

    for y, x in [(3, 3), (3, n - 4), (n - 4, 3)]:
        square(y, x, 4, {0, 1, 3})
    if version >= 2:
        centers = [6, n - 7] if version < 7 else [6, n // 2, n - 7]
        for y in centers:
            for x in centers:
                if (y, x) not in {(6, 6), (6, n - 7), (n - 7, 6)}:
                    square(y, x, 2, {0, 2})
    fixed[n - 8, 8] = True
    if any(matrix[r][c] != value for (r, c), value in fixed.items()):
        raise ValueError("Invalid QR function pattern")
    reserved = set(fixed)

    def word(points):
        reserved.update(points)
        return sum(matrix[r][c] << bit for bit, (r, c) in enumerate(points))

    first = [(r, 8) for r in (0, 1, 2, 3, 4, 5, 7, 8)]
    first += [(8, c) for c in (7, 5, 4, 3, 2, 1, 0)]
    second = [(8, c) for c in reversed(range(n - 8, n))]
    second += [(r, 8) for r in range(n - 7, n)]
    fmt = word(first) ^ 0x5412
    if fmt != word(second) ^ 0x5412 or fmt >> 13 != 0 or _bch(fmt, 0x537):
        raise ValueError("Invalid QR format or level other than M")
    if version >= 7:
        field = [(r, c) for r in range(6) for c in range(n - 11, n - 8)]
        v = word(field)
        if v != word([(c, r) for r, c in field]) or v >> 12 != version or _bch(v, 0x1F25):
            raise ValueError("Invalid QR version")
    return reserved, fmt >> 10


def _codewords(matrix, version):
    reserved, mask = _layout(matrix, version)
    n = len(matrix)
    # Visit pairs from the right, skipping the vertical timing column.
    cols = [c for c in reversed(range(n)) if c != 6]
    bits = []
    for i in range(0, len(cols), 2):
        rows = range(n) if i % 4 else reversed(range(n))
        for r in rows:
            for c in cols[i:i + 2]:
                if (r, c) in reserved:
                    continue
                product = r * c
                invert = (
                    (r + c) % 2, r % 2, c % 3, (r + c) % 3,
                    (r // 2 + c // 3) % 2, product % 6,
                    (product % 2 + product % 3) % 2,
                    (product % 3 + r + c) % 2,
                )[mask] == 0
                bits.append("1" if matrix[r][c] != invert else "0")
    count, remainder = divmod(len(bits), 8)
    if remainder != (7 if 2 <= version <= 6 else 0) or "1" in bits[count * 8:]:
        raise ValueError("Invalid QR remainder")
    return iter(int("".join(bits[i:i + 8]), 2) for i in range(0, count * 8, 8)), count


def _check_rs(block, parity):
    # All Reed–Solomon syndromes must be zero. Evaluate the received
    # polynomial at consecutive powers of 2 in GF(256), modulus 0x11D.
    for power in range(parity):
        value = 0
        for symbol in block:
            for _ in range(power):
                value = (value << 1) ^ (0x11D if value & 0x80 else 0)
            value ^= symbol
        if value:
            raise ValueError("Invalid QR Reed-Solomon parity")


def read_qr(matrix: list[list[bool]]) -> str:
    """Read one upright QR from rows of black=True modules, excluding the margin."""
    n = len(matrix)
    version, extra = divmod(n - 17, 4)
    if extra or not 1 <= version < len(_BLOCKS) or any(len(row) != n for row in matrix):
        raise ValueError("Unsupported QR dimensions")
    words, count = _codewords(matrix, version)
    size, longer = divmod(count, _BLOCKS[version])
    parity = _PARITY[version]
    blocks = [bytearray() for _ in range(_BLOCKS[version])]
    for _ in range(size - parity):
        for block in blocks:
            block.append(next(words))
    for block in blocks[len(blocks) - longer:]:
        block.append(next(words))
    for _ in range(parity):
        for block in blocks:
            block.append(next(words))

    data = bytearray()
    for block in blocks:
        _check_rs(block, parity)
        data.extend(block[:-parity])

    # Mode, length and the four-bit terminator together span 2 or 3 bytes.
    header = 2 if version < 10 else 3
    length = int.from_bytes(data[:header], "big") >> 4
    length &= 0xFF if version < 10 else 0xFFFF
    end = header + length
    if data[0] >> 4 != 4 or end > len(data) or data[end - 1] & 15:
        raise ValueError("Expected one QR byte segment")
    if any(b != (0xEC, 0x11)[i % 2] for i, b in enumerate(data[end:])):
        raise ValueError("Invalid QR padding")
    payload = bytes((data[i - 1] & 15) << 4 | data[i] >> 4 for i in range(header, end))
    return payload.decode("ascii")
