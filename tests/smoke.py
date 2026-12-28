"""Opt-in local smoke test. Creates one unfocused tab and closes only that tab."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import time
import uuid


def app(*args):
    return json.loads(subprocess.check_output(['herdr-app', *args], timeout=8))


def test_tab():
    return next((t for s in app('ls')['spaces'] for t in s['tabs'] if t['name'] == name), None)


def service(*args):
    return subprocess.check_output([str(cli), *args], text=True, timeout=25,
                                   env={**os.environ, 'HC_TERMINAL_ID': owner})


if __name__ == '__main__':
    name = 'pi-herdr-test-' + uuid.uuid4().hex[:10]
    cli = Path(os.environ.get('PI_HERDR_CLI', Path(__file__).resolve().parents[1] / 'bin/herdr-service'))
    app('do', 'tab.new', json.dumps({'name': name, 'focus': False,
        'argv': [shutil.which('pi'), '--no-mcp', '--offline', '--no-session']}))
    try:
        for _ in range(50):
            tab = test_tab()
            if tab and tab['terminals']:
                break
            time.sleep(.1)
        assert tab and not tab['active'] and len(tab['terminals']) == 1
        owner = tab['terminals'][0]['terminal']
        path = Path.home() / f'.cache/pi-herdr/status-{owner}.json'
        for _ in range(80):
            if path.exists():
                break
            time.sleep(.2)
        assert path.exists(), 'Pi did not publish a status snapshot; check project trust and installation'
        data = json.loads(path.read_text())
        assert 'tokens' in data and data['pending'] == 0 and abs(data['at']/1000-time.time()) < 15
        print('Fresh TUI snapshot in a background tab')
        assert 'finite-ok' in service('run', 'finite', '--', 'printf', 'finite-ok')
        assert 'No managed' in service('list')
        print('Finite job completed without a pane')
        try:
            service('start', 'demo', '--', 'sleep', '90')
            assert 'demo' in service('list')
            tab = test_tab()
            assert len(tab['terminals']) == 2 and not tab['active']
            service('logs', 'demo', '--lines', '1')
            service('restart', 'demo')
            assert len(test_tab()['terminals']) == 2
            print('Service placed and restarted without switching tabs')
        finally:
            if 'demo' in service('list'):
                service('stop', 'demo')
        assert 'No managed' in service('list') and len(test_tab()['terminals']) == 1
        print('Service stopped, owner pane intact')
    finally:
        tab = test_tab()
        if tab:
            app('do', 'tab.close', json.dumps({'id':tab['id'], 'confirmed':True}))
