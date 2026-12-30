from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


script = Path(__file__).resolve().parents[1] / 'bin/herdr-service'
loader = SourceFileLoader('herdr_service', str(script))
service = module_from_spec(spec_from_loader(loader.name, loader))
loader.exec_module(service)


class ServicesTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        panes = {'t1': 'agent', 't2': 'web', 't3': 'manual'}
        with patch.object(service, 'tab_for', return_value=('tab', panes)):
            self.manager = service.Services('t1', Path(temp.name))
        self.manager.ids = {'web': 't2'}
        self.data = {'state': 'live', 'address': 't2', 'keep': False,
                     'argv': [service.SELF, '_run', 't1', 'web', '/tmp', '/bin', 'npm', 'run', 'dev']}

    def test_packaged_manager_recognizes_stow_and_cleans_finished_service(self):
        packaged = str(Path.home() / '.local/share/pi-herdr/bin/herdr-service')
        legacy = str(Path.home() / 'code/dotfiles/stow/pi/.local/bin/herdr-service')
        doc = {'value': {'spaces': [{'tabs': [{'id': 'tab', 'root': {'type': 'block'}}]}]}}
        with patch.object(service, 'SELF', packaged), patch.object(service, 'info', return_value=self.data), \
                patch.object(service, 'tab_for', return_value=('tab', {})), \
                patch.object(service, 'document', return_value=doc), patch.object(service, 'call') as call:
            for runner in (packaged, legacy):
                self.data['argv'][0] = runner
                self.assertEqual(self.manager.live(), ['t2'])
            self.data['state'] = 'finished'
            self.manager.save()
            self.manager.stop('web')
            self.assertEqual(self.manager.file.read_text(), '{}')
            call.assert_not_called()

    def test_migration_rejects_other_paths_and_changed_identity(self):
        packaged = str(Path.home() / '.local/share/pi-herdr/bin/herdr-service')
        legacy = str(Path.home() / 'code/dotfiles/stow/pi/.local/bin/herdr-service')
        with patch.object(service, 'SELF', packaged), patch.object(service, 'info', return_value=self.data), \
                patch.object(service, 'call') as call:
            for runner, action, owner, name, tid in [
                    ('/tmp/herdr-service', '_run', 't1', 'web', 't2'),
                    (legacy, 'start', 't1', 'web', 't2'),
                    (legacy, '_run', 't9', 'web', 't2'),
                    (legacy, '_run', 't1', 'other', 't2'),
                    (legacy, '_run', 't1', 'web', 't9')]:
                self.data.update(argv=[runner, action, owner, name], address=tid)
                with self.subTest(data=self.data), self.assertRaisesRegex(RuntimeError, 'ownership'):
                    self.manager.stop('web')
            call.assert_not_called()
            self.assertEqual(self.manager.ids, {'web': 't2'})

    def test_inline_upgrade_wrapper_is_rejected_with_split_guidance(self):
        with self.assertRaisesRegex(RuntimeError, 'setup and cleanup separately'):
            service.validate(['bash', '-ec', 'echo ready; python3 scripts/example.py'])

    def test_long_prompt_is_not_a_script_path(self):
        service.validate(['pi', 'x' * 4096])

    def test_deny_detached_or_shell_launch(self):
        for argv in [['docker', 'compose', 'up', '-d'], ['docker-compose', 'up', '--wait'],
                     ['docker', 'run', '-dit', 'redis'], ['sh', '-c', 'npm run dev'], ['nohup', 'app']]:
            with self.subTest(argv=argv), self.assertRaises(RuntimeError):
                service.validate(argv)
        project = ['docker', 'compose', '-p', 'demo', '-f', 'custom.yml']
        self.assertEqual(service.compose(project + ['up', 'api']), project)

    def test_never_send_stop_to_replaced_or_moved_terminal(self):
        with patch.object(service, 'info', return_value=self.data), patch.object(service, 'call') as call:
            self.data['argv'][2] = 't4'
            with self.assertRaisesRegex(RuntimeError, 'ownership'):
                self.manager.stop('web')
            self.data['argv'][2] = 't1'
            del self.manager.panes['t2']
            with self.assertRaisesRegex(RuntimeError, 'moved'):
                self.manager.stop('web')
            call.assert_not_called()

    def test_timeout_preserves_service_and_does_not_force_close(self):
        with patch.object(service, 'info', return_value=self.data), patch.object(service, 'call') as call, \
                patch.object(service.time, 'monotonic', side_effect=[0, 31]):
            with self.assertRaisesRegex(RuntimeError, 'did not stop'):
                self.manager.stop('web')
            self.assertEqual(self.manager.ids, {'web': 't2'})
            call.assert_called_once_with('hc', 'keys', 't2', 'ctrl+c')

    def test_weighted_row_preserves_manual_sibling_and_outer_size(self):
        def pane(tid):
            return {'type': 'block', 'content': {'terminal': tid}}
        manual = pane('t3')
        agent = dict(pane('t1'), size={'weight': 7})
        root = {'type': 'row', 'children': [manual, agent]}
        for i, tid in enumerate(['t2', 't4', 't5']):
            service.place(root, 't1', ['t2', 't4'][:i], pane(tid))
        top, row = agent['children']
        self.assertEqual([top['size'], row['size']], [{'weight': 4}, {'weight': 1}])
        self.assertEqual(agent['size'], {'weight': 7})
        self.assertEqual([n['size']['weight'] for n in row['children']], [1, 1, 1])
        self.assertEqual(manual, pane('t3'))
        row['children'].append(pane('t6'))
        with self.assertRaisesRegex(RuntimeError, 'rearrange'):
            service.place(root, 't1', ['t2', 't4', 't5'], pane('t7'))

    def test_tabs_before_or_after_services_share_the_top_row(self):
        def pane(tid):
            return dict(type='block', id=tid, content={'terminal': tid})
        for first in (True, False):
            root = dict(pane('t1'), size={'weight': 7})
            if first:
                service.tabs_layout(root, 't1', True)
            service.place(root, 't1', [], pane('t2'))
            if not first:
                service.tabs_layout(root, 't1', True)
            self.assertFalse(service.tabs_layout(root, 't1', True))
            service.place(root, 't1', ['t2'], pane('t3'))
            top, bottom = root['children']
            self.assertTrue(service.is_tabs(top['children'][1], 't1'))
            self.assertEqual([child['size']['weight'] for child in top['children']], [71.5, 28.5])
            self.assertFalse(service.tabs_layout(root, 't4', False))
            self.assertTrue(service.tabs_layout(root, 't1', False))
            self.assertEqual(top, dict(pane('t1'), size={'weight': 4}))
            self.assertEqual(root['size'], {'weight': 7})
            self.assertEqual([n['id'] for n in bottom['children']], ['t2', 't3'])
            self.assertFalse(service.tabs_layout(root, 't1', False))

    def test_tabs_preserve_manual_siblings_and_retry_conflicts(self):
        from copy import deepcopy
        root = dict(type='row', children=[dict(type='block', content={'terminal': t}) for t in ['t1', 't2']])
        original = deepcopy(root)
        def doc(version):
            return dict(version=version, value={'spaces': [{'tabs': [dict(root=deepcopy(root))]}]})
        with patch.object(service, 'document', side_effect=[doc(1), None, doc(2), {}]) as rpc:
            service.tabs('t1', True)
            result = rpc.call_args.kwargs['value']['spaces'][0]['tabs'][0]['root']
            self.assertEqual(rpc.call_args.kwargs['version'], 2)
            self.assertTrue(service.tabs_layout(result, 't1', False))
            self.assertEqual(result, original)

    def test_layout_conflict_reloads_new_version(self):
        def document(version):
            root = dict(type='block', content={'terminal': 't1'})
            return dict(version=version, value={'spaces': [{'tabs': [dict(id='tab', root=root)]}]})
        with patch.object(service, 'document', side_effect=[document(1), None, document(2), {}]) as rpc:
            service.show('tab', 't1', [], 't2', 'web')
            self.assertEqual([c.kwargs['version'] for c in rpc.call_args_list if c.args[0] == 'doc.set'], [1, 2])

    def test_silent_workers_and_finite_lookalikes(self):
        root = self.manager.file.parent
        (root / 'main.py').write_text("def loop():\n    while True: tick()\nif __name__ == '__main__': loop()")
        for cmd in [['python3', '-u', 'main.py'], ['python3', '-c', 'loop.run_forever()'],
                    ['node', '-e', 'setInterval(tick, 1000)'], ['celery', '-A', 'app', 'worker']]:
            with self.subTest(cmd=cmd):
                self.assertTrue(service.silent_worker(cmd, root))
        for cmd in [['python3', '-c', 'def loop():\n    while True: tick()'],
                    ['python3', '-c', 'while True:\n    if done(): break'],
                    ['python3', '-c', 'while not done(): work()'],
                    ['node', '-e', 'const t = setInterval(tick, 5); clearInterval(t)'],
                    ['rq', 'worker', '--burst'], ['sleep', '3600']]:
            with self.subTest(cmd=cmd):
                self.assertFalse(service.silent_worker(cmd, root))

    def test_checkpoint_resumes_same_job_and_rejects_stale_terminal(self):
        del self.manager.panes['t2']
        self.manager.pending('t2').touch()
        self.manager.save()
        self.manager.review = 2
        with self.manager.file.with_suffix('.lock').open('a') as lock, \
                patch.object(service, 'tab_for', return_value=('tab', self.manager.panes)), \
                patch.object(service, 'info', return_value=self.data), \
                patch.object(service, 'service_signal', return_value=False), \
                patch.object(service.time, 'sleep'), patch.object(service.time, 'monotonic', side_effect=[0, 3, 4]), \
                patch.object(service, 'call', return_value='finite output') as call, patch('builtins.print') as output:
            self.manager.wait('web', 't2', lock)
            self.assertEqual(self.manager.pending('t2').read_text(), 'needs-decision')
            call.assert_not_called()
            with self.assertRaisesRegex(RuntimeError, 'replaced'):
                self.manager.wait('web', 't9', lock)
            self.data.update(state='finished', exit_code=7)
            with self.assertRaises(SystemExit) as exit_status:
                self.manager.wait('web', 't2', lock)
            self.assertEqual(exit_status.exception.code, 7)
            output.assert_called_with('finite output')
            call.assert_called_once_with('hc', 'read', '--lines', '500', 't2')
            self.assertFalse(self.manager.ids)

    def test_watcher_signal_but_not_elapsed_time(self):
        data = dict(self.data, pid=423)
        with patch.object(service.shutil, 'which', return_value=None), \
                patch.object(service, 'call', side_effect=['423 1', 'building for 15 minutes', '423 1', 'watching for files']):
            self.assertFalse(service.service_signal(data))
            self.assertTrue(service.service_signal(data))
