"""Opt-in real Herdr test: use a disposable, unfocused tab and synthetic child session."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import uuid


def app(*args):
    return json.loads(subprocess.check_output(['herdr-app', *args], timeout=5))


def tab():
    return next((t for s in app('ls')['spaces'] for t in s['tabs'] if t['name'] == name), None)


def wait(check):
    for _ in range(60):
        if check():
            return
        time.sleep(.15)
    raise AssertionError('Timed out waiting for ' + str(check))


def publish(entries):
    temp = cache.with_suffix('.tmp-smoke')
    temp.write_text(json.dumps(dict(at=int(time.time()*1000), rows=[], panels=entries,
                                    viewer=dict(session=name, pid=os.getpid(), cwd=os.getcwd()))))
    temp.chmod(0o600)
    temp.rename(cache)


if __name__ == '__main__':
    name = 'viewer-test-' + uuid.uuid4().hex[:10]
    cli = Path(os.environ.get('PI_HERDR_CLI', Path(__file__).resolve().parents[1] / 'bin/herdr-service'))
    cache = None
    previous = app('status')['tab'] if '--header' in sys.argv else None
    app('do', 'tab.new', json.dumps(dict(name=name, focus=False, argv=['/bin/sleep', '60'])))
    try:
        wait(lambda: tab() and tab()['terminals'])
        owner = tab()['terminals'][0]['terminal']
        cache = Path.home() / f'.cache/pi-herdr/{owner}.json'
        assert not cache.exists()
        with tempfile.TemporaryDirectory(dir=Path.home()/'.pi/agent/sessions') as temp:
            file = Path(temp)/'session.jsonl'
            messages = [dict(role='assistant', content=[dict(type='toolCall', id='a', name='bash', arguments=dict(command='echo test-viewer'))]),
                        dict(role='toolResult', toolCallId='a', toolName='bash', content=[dict(type='text', text='test-output')], durationMs=123),
                        dict(role='assistant', content=[dict(type='text', text='Verified **native** rendering.')])]
            file.write_text(''.join(json.dumps(dict(type='message', message=m))+'\n' for m in messages))
            publish([dict(agent='scout', key='fleet-'+i, label='Inspect '+i, startedAt=int(time.time()*1000),
                          stats=dict(session=str(file), toolCount=1)) for i in ['1', '2']])
            subprocess.run([cli, '_tabs', 'native'], env={**os.environ, 'HC_TERMINAL_ID': owner}, check=True)
            wait(lambda: len(tab()['terminals']) == 2)
            viewer = next(t['terminal'] for t in tab()['terminals'] if t['terminal'] != owner)
            def screen():
                return subprocess.check_output(['hc', 'read', viewer], text=True, timeout=3)
            wait(lambda: 'test-output' in screen() and 'Verified' in screen())
            assert not tab()['active']
            publish([])
            wait(lambda: 'DONE' in screen())
            subprocess.run(['hc', 'keys', viewer, 'tab'], check=True)
            wait(lambda: 'Inspect 2' in screen())
            time.sleep(5)
            header = cache.with_name('header-' + viewer + '.json')
            def state():
                return json.loads(header.read_text())
            def command(action, key=None):
                path = header.with_suffix('.json.action')
                wait(lambda: not path.exists())
                path.write_text(json.dumps(dict(action=action, key=key, session=name)))
                wait(lambda: not path.exists())
            assert state()['selected'] == 'fleet-2' and len(state()['items']) == 2
            if previous:
                app('do', 'tab.select', json.dumps({'id': tab()['id']}))
            else:
                command('attach')
            wait(lambda: '02 / Scout' not in screen() and 'test-output' in screen())
            assert not app('status')['errors']
            command('select', 'fleet-1')
            wait(lambda: 'Inspect 1' in screen())
            command('close', 'fleet-1')
            wait(lambda: 'Inspect 2' in screen() and len(state()['items']) == 1)
            cache.unlink()
            wait(lambda: len(tab()['terminals']) == 1 and not header.exists())
            print('Native tools, messages, retained tabs, switching, dismissal and teardown passed')
    finally:
        if cache and cache.exists() and json.loads(cache.read_text()).get('viewer', {}).get('session') == name:
            cache.unlink()
        current = tab()
        if previous and current and current['active']:
            app('do', 'tab.select', json.dumps({'id': previous}))
        if current:
            app('do', 'tab.close', json.dumps(dict(id=current['id'], confirmed=True)))
