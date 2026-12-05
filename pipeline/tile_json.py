"""Read and rewrite the street JSON (collision segment) of a GL04 tile, keeping every other byte."""
import gzip
import json
import struct


def read(path):
    """(data, start, size, collision) for a .glc file; collision[1] holds the street lists."""
    data = gzip.decompress(path.read_bytes())
    vertices, indices, size = struct.unpack_from('<3I', data, 4)
    start = 24 + 16900 + 9*vertices + 4*indices
    return data, start, size, json.loads(data[start:start+size])


def write(path, data, start, size, collision):
    packed = json.dumps(collision, separators=(',', ':')).encode()
    path.write_bytes(gzip.compress(data[:12] + struct.pack('<I', len(packed)) + data[16:start]
                                   + packed + data[start+size:], compresslevel=5, mtime=0))

