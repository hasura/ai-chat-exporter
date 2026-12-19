"""Check a real extension export for Claude Duet (claude.ai/duet), item by item.

It reads the zip and checks that:
  - Duet's own parts are there (duet/duet-home.json and the other account-wide lists);
  - every Duet project (the Duet home and every room Duet lists) has a project folder with its
    duet/ folder: duet-project.json, tasks.json, files.json and timeline-with-replies.json;
  - every thread that the project's timeline shows with replies has its messages saved
    (duet/threads/<id>.json and .md);
  - with a request log from the panel ("Help find missing data"), every project the Duet page
    opened is in the export;
  - nothing is listed as failed in manifest.json.
It prints a table and exits with 1 when a row is missing, so it works as a test on real data.

    python3 -I test/check_duet_export.py <extension zip> [request log .json]
"""
import json
import re
import sys
import zipfile

CHAN = re.compile(r'\bchan_[A-Za-z0-9]{16,}\b')


def short(id_):
    return id_.split('_', 1)[1][:8]


def main(zip_path, log_path=None):
    with zipfile.ZipFile(zip_path) as z:
        names = [n for n in z.namelist() if not n.endswith('/')]
        read = lambda n: json.loads(z.read(n))
        manifest = read('manifest.json')
        rows = []
        ok = lambda what, good, note='': rows.append((what, bool(good), note))

        homes = [n for n in names if n.endswith('/duet/duet-home.json') and n.count('/') == 2]
        ok('Duet home answer (duet/duet-home.json)', homes)
        if not homes:
            return report(rows)
        org = homes[0].split('/')[0]
        for f in ['other-sessions.json', 'other-work-settings.json']:
            ok(f'Duet {f}', f'{org}/duet/{f}' in names)

        home = read(homes[0])
        ids = set(CHAN.findall(json.dumps(home.get('channel') or {})))
        rooms_file = f'{org}/duet/rooms.json'
        if rooms_file in names:
            ids |= set(CHAN.findall(json.dumps(read(rooms_file))))
        else:
            ok('Duet rooms list (duet/rooms.json)', False, 'made by newer versions; rooms checked from project folders only')
        folders = {}
        for n in names:
            m = re.match(re.escape(org) + r'/projects-with-threads/([^/]+ \[([A-Za-z0-9]{8})\])/', n)
            if m:
                folders.setdefault(m.group(2), m.group(1))
        if log_path:
            log = json.load(open(log_path))
            ids |= {c for e in log.get('requests', []) + log.get('earlier', []) for c in CHAN.findall(e.get('url', ''))}

        threads_total = threads_missing = 0
        for cid in sorted(ids):
            folder = folders.get(short(cid))
            ok(f'Duet project {cid}', folder, folder or 'no project folder')
            if not folder:
                continue
            base = f'{org}/projects-with-threads/{folder}/duet/'
            missing = [f for f in ['duet-project.json', 'tasks.json', 'files.json', 'timeline-with-replies.json'] if base + f not in names]
            ok(f'  {folder}: duet parts', not missing, ', '.join(missing) if missing else '')
            if base + 'timeline-with-replies.json' in names:
                tl = read(base + 'timeline-with-replies.json')
                roots = [r['id'] for r in tl.get('data', []) if int(r.get('reply_count') or 0) > 0 and str(r.get('id', '')).startswith('cmsg_')]
                lost = [r for r in roots if base + f'threads/{r}.json' not in names or base + f'threads/{r}.md' not in names]
                threads_total += len(roots)
                threads_missing += len(lost)
                ok(f'  {folder}: threads with replies saved', not lost, f'{len(roots) - len(lost)} of {len(roots)}')

        failed = manifest.get('failed', [])
        ok('Nothing failed (manifest.json)', not failed, f'{len(failed)} failed' if failed else '')
        ok('Duet projects counted', (manifest.get('counts') or {}).get('duetProjects', 0) >= len([i for i in ids if folders.get(short(i))]), str((manifest.get('counts') or {}).get('duetProjects')))
        return report(rows, f'{threads_total - threads_missing} of {threads_total} Duet threads with replies saved')


def report(rows, footer=''):
    width = max(len(r[0]) for r in rows)
    for what, good, note in rows:
        print(f"{'ok  ' if good else 'MISS'}  {what.ljust(width)}  {note}")
    if footer:
        print(footer)
    misses = [r for r in rows if not r[1] and 'newer versions' not in r[2]]
    print(f'duet check: {len(rows) - len(misses)} of {len(rows)} rows ok')
    return 1 if misses else 0


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    sys.exit(main(*sys.argv[1:3]))
