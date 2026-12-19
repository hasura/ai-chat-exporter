"""Compare a real extension export with claude.ai's own data export ("Export data" in Settings).

claude.ai sends its export as several zips (conversations-000.zip, claude_code_cloud-000.zip,
frames-000.zip, projects-000.zip, light_metadata-000.zip). This reads every item in them and
checks that the extension's zip holds the same item, then prints the comparison table.
It exits with 1 when a row is missing, so it works as a test on real data.

    python3 -I test/compare_with_app_export.py <folder with the app's zips> <extension zip>
"""
import glob
import json
import os
import sys
import zipfile


def load_app(folder):
    data = {}
    for path in glob.glob(os.path.join(folder, '*-000.zip')):
        with zipfile.ZipFile(path) as z:
            for name in z.namelist():
                if name.endswith('.json'):
                    body = json.loads(z.read(name))
                    # Most files wrap their list as {"claude_code_cloud": [...]}.
                    if isinstance(body, dict) and len(body) == 1 and isinstance(next(iter(body.values())), list):
                        body = next(iter(body.values()))
                    data[name] = body
    return data


def load_extension(path):
    with zipfile.ZipFile(path) as z:
        return {n: z.read(n).decode('utf-8', 'replace') for n in z.namelist() if not n.endswith('/')}


def short(id_):
    """The id the extension puts in folder names: the part after the prefix, first 8 characters."""
    return id_.split('_', 1)[1][:8] if '_' in id_ else id_[:8]


class Export:
    def __init__(self, files):
        self.files = files

    def folder(self, kind, id_):
        """Entries under <org>/<kind>/... whose folder name ends in [<short id>]."""
        tag = f'[{short(id_)}]'
        return {n: t for n, t in self.files.items() if f'/{kind}/' in n and tag in n}

    def file(self, kind, id_, name):
        return next((t for n, t in self.folder(kind, id_).items() if n.endswith('/' + name)), None)

    def under(self, suffix):
        return '\n'.join(t for n, t in self.files.items() if n.endswith(suffix))


def rows(app, ext):
    """Each row: (what, items the app export has, items the extension export also has)."""
    get = lambda name: app.get(name) or []
    channels = get('claude_code_cloud/channels/channels.json')
    names = {c['channel_id']: c.get('content', {}).get('name') or c['channel_id'] for c in channels}
    messages = get('claude_code_cloud/channels/messages.json')
    out = []

    chats = get('conversations.json')
    out.append(('Regular chats', [c['name'] or c['uuid'] for c in chats],
                [c['name'] or c['uuid'] for c in chats if ext.folder('chats', c['uuid'])]))

    msg_channels = sorted({m['channel_id'] for m in messages if m.get('channel_id')})
    out.append(('Project chat messages, every project (the home "Claude" chat too)',
                [names.get(c, c) for c in msg_channels],
                [names.get(c, c) for c in msg_channels if ext.file('projects-with-threads', c, 'timeline.json')]))

    memory = get('claude_code_cloud/channel_memory_files.json')
    by_name = {v: k for k, v in names.items()}
    def has_memory(m):
        cid = by_name.get(m['channel'])
        text = '\n'.join(t for n, t in ext.folder('projects-with-threads', cid).items() if '/project-memory' in n or '/memory/' in n) if cid else ''
        return m['path'] in text and m['content'].strip().splitlines()[0] in text
    out.append(('Project memory files', [f"{m['channel']}{m['path']}" for m in memory],
                [f"{m['channel']}{m['path']}" for m in memory if has_memory(m)]))

    files = [f for f in get('claude_code_cloud/project_files.json') if not f.get('folder')]
    out.append(('Project file list', [f['path'] for f in files],
                [f['path'] for f in files if f['path'] in (ext.file('projects-with-threads', f['project_id'], 'project-files.json') or '')]))

    library = get('artifacts/artifacts.json')
    lib_text = ext.under('/library/artifacts.json')
    out.append(('Library: Artifacts and Docs', [a['title'] for a in library],
                [a['title'] for a in library if a['id'] in lib_text or a['link'].rsplit('/', 1)[-1] in lib_text]))

    projects = [v for k, v in app.items() if k.startswith('projects/')]
    out.append(('Classic projects and their docs',
                [p['name'] for p in projects] + [d['filename'] for p in projects for d in p.get('docs', [])],
                [p['name'] for p in projects if ext.folder('projects', p['uuid'])]
                + [d['filename'] for p in projects for d in p.get('docs', [])
                   if any(d['filename'] in n for n in ext.folder('projects', p['uuid']))]))

    routines = get('claude_code_cloud/routines.json')
    rtext = ext.under('/settings/routines.json') + ext.under('/settings/claude-code-scheduled-tasks.json')
    out.append(('Routines with their schedules', [r['name'] for r in routines],
                [r['name'] for r in routines if r['routine_id'] in rtext and r['schedule']['cron'] in rtext]))

    runs = get('claude_code_cloud/routine_runs.json')
    run_text = ext.under('/settings/routine-runs.json')
    # The app writes a run's session as cse_..., the extension as session_...; the part after the prefix is the same.
    out.append(('Routine runs', [r['session_id'] for r in runs],
                [r['session_id'] for r in runs if r['session_id'].split('_', 1)[-1] in run_text]))

    agents = get('claude_code_cloud/agents.json')
    agent_text = ext.under('/agent.json')
    out.append(('Agents', [a['name'] for a in agents], [a['name'] for a in agents if a['agent_id'] in agent_text]))

    members = get('claude_code_cloud/channels/memberships.json')
    out.append(('Project memberships', [names.get(m['channel_id'], m['channel_id']) for m in members],
                [names.get(m['channel_id'], m['channel_id']) for m in members
                 if m['account_uuid'] in (ext.file('projects-with-threads', m['channel_id'], 'memberships.json') or '')
                 or 'account_id' in (ext.file('projects-with-threads', m['channel_id'], 'memberships.json') or '')]))

    logins = get('login_history.json')
    login_text = ext.under('/account/login-history.json')
    out.append(('Login history', [e['timestamp'] for e in logins],
                [e['timestamp'] for e in logins if e['timestamp'] in login_text]))
    return out


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    app, ext = load_app(sys.argv[1]), Export(load_extension(sys.argv[2]))
    if not app:
        sys.exit(f'no *-000.zip files from claude.ai in {sys.argv[1]}')
    missing = 0
    print(f"{'':6}{'What':66}{'App':>5}{'Ours':>6}")
    for what, want, got in rows(app, ext):
        ok = len(got) == len(want)
        missing += not ok
        print(f"{'ok' if ok else 'MISS':6}{what:66}{len(want):>5}{len(got):>6}")
        for item in want:
            if item not in got:
                print(f"{'':10}missing: {item}")
    print(f"\n{'every row matches' if not missing else f'{missing} row(s) missing'}")
    sys.exit(1 if missing else 0)


if __name__ == '__main__':
    main()
