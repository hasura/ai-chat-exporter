import sys, zipfile, zlib

def check(path, expect=None):
    with zipfile.ZipFile(path) as z:
        infos = z.infolist()
        bad = None
        # full CRC check, streaming
        for i in infos:
            crc = 0
            with z.open(i) as f:
                while True:
                    b = f.read(1 << 22)
                    if not b:
                        break
                    crc = zlib.crc32(b, crc)
            if crc != i.CRC:
                bad = i.filename
                break
        methods = sorted({i.compress_type for i in infos})
        print(path, 'entries', len(infos), 'bad', bad, 'methods', methods, 'max_offset', max(i.header_offset for i in infos))
        if expect:
            names = {i.filename for i in infos}
            missing = [n for n in expect if n not in names]
            print('  missing', missing)
        return z

d = sys.argv[1]
common = ['readme.md', 'chats/naïve café 日本語.json', 'files/photo.png', 'dup.txt', 'dup-1.txt', 'DUP-2.txt', 'empty.txt', 'files/streamed.bin', 'after-failure.txt', 'files/broken.bin']
for n in ('small-blob.zip', 'small-stream.zip'):
    check(f'{d}/{n}', common)
    with zipfile.ZipFile(f'{d}/{n}') as z:
        assert z.read('dup-1.txt') == b'two' and z.read('DUP-2.txt') == b'three' and z.read('empty.txt') == b''
        assert len(z.read('files/streamed.bin')) == 300000 and len(z.read('files/broken.bin')) == 1234
        assert z.getinfo('readme.md').compress_type == 8 and z.getinfo('files/photo.png').compress_type == 0
        assert len(z.infolist()) == 10, len(z.infolist())
check(f'{d}/many.zip')
if len(sys.argv) > 2:
    check(f'{d}/big.zip')
    with zipfile.ZipFile(f'{d}/big.zip') as z:
        assert z.read('big/last.txt') == b'the entry past the 4 GB mark'
        assert z.getinfo('big/last.txt').header_offset > 2**32
print('OK')
