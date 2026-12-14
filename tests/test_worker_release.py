import io
import json
import os
from contextlib import redirect_stdout
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from uuid import uuid4

from tools import publicar_worker as release


class WorkerReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.worker = self.root / 'worker'
        self.worker.mkdir()
        source = (release.ROOT / 'worker/wrangler.toml').read_text(encoding='utf-8')
        (self.worker / 'wrangler.toml').write_text(source, encoding='utf-8')
        (self.worker / '.generated').mkdir()
        (self.worker / '.generated/index.mjs').write_bytes(b'export default {}')
        self.private = self.worker / 'wrangler.local.toml'
        self.private.write_text(source.replace('ACCESS_TEAM_DOMAIN = ""', 'ACCESS_TEAM_DOMAIN = "test.cloudflareaccess.com"')
                                .replace('ACCESS_AUD = ""', 'ACCESS_AUD = "' + '1' * 64 + '"'), encoding='utf-8')
        self.addCleanup(patch.stopall)
        patch.object(release, 'ROOT', self.root).start()
        self.vars = release.validate_config(self.private)
        self.previous = str(uuid4())
        self.new = str(uuid4())
        self.active = self.previous
        self.calls = []
        self.receipts = self.root / 'receipts'
        self.output = self.root / 'wrangler.jsonl'
        self.revision = 'b' * 40

    def wrangler(self, *args):
        self.calls.append(args)
        op = args[:2]
        if op == ('deployments', 'status'):
            return json.dumps({'versions': [{'percentage': 100, 'version_id': self.active}]})
        if op == ('versions', 'view'):
            bindings = [{'name': k, 'type': 'secret_text'} for k in release.SECRETS]
            bindings += [{'name': k, 'type': 'plain_text', 'text': v} for k, v in self.vars.items()]
            bindings.append({'name': 'USAGE_QUOTA', 'type': 'durable_object_namespace', 'class_name': 'QuotaCounter'})
            return json.dumps({'id': args[2], 'resources': {'bindings': bindings, 'script': {'etag': 'etag'}},
                               'annotations': {'workers/tag': 'granitrans-' + self.revision[:12]}})
        if op == ('versions', 'upload'):
            self.output.write_text(json.dumps({'type': 'version-upload', 'version_id': self.new,
                                              'worker_name': release.WORKER}), encoding='utf-8')
            return ''
        if op == ('versions', 'deploy'):
            self.assertEqual(args[2:], (self.new + '@100%', '--yes'))
            self.active = self.new
            return ''
        self.fail(args)

    def publish(self, invoke=None):
        with redirect_stdout(io.StringIO()), patch.object(release, 'check_access') as check:
            release.switch_version(invoke or self.wrangler, self.vars, self.revision, self.receipts, self.output)
            self.assertEqual(check.call_count, 2)

    def test_validate_only_approved_config(self):
        self.assertEqual(self.vars['EXTRACTION_ENABLED'], 'true')
        for original, wrong in [('"25"', '"26"'), ('preview_urls = false', 'preview_urls = true'),
                                ('enabled = false', 'enabled = true'), ('QuotaCounter', 'OtherCounter'),
                                (release.WORKER, 'other-worker')]:
            with self.subTest(original=original):
                modified = self.worker / 'modified.toml'
                modified.write_text(self.private.read_text().replace(original, wrong))
                with self.assertRaises(release.ReleaseError):
                    release.validate_config(modified)

    def test_staged_upload_binding_checks_rollback_record_and_switch(self):
        self.publish()
        self.assertEqual(self.calls[0], ('versions', 'view', release.KNOWN_VERSION, '--json'))
        self.assertIn(('versions', 'upload', '--no-bundle', '--keep-vars', '--var', 'EXTRACTION_ENABLED:true',
                       '--tag', 'granitrans-' + self.revision[:12]), self.calls)
        record = json.loads(next(self.receipts.glob('*.json')).read_text())
        self.assertEqual((record['previous'], record['active'], record['state']), (self.previous, self.new, 'active'))
        self.assertNotIn(self.vars['ACCESS_AUD'], json.dumps(record))
        self.assertNotIn(self.vars['ACCESS_TEAM_DOMAIN'], json.dumps(record))

    def test_no_traffic_switch_on_missing_secret_changed_audience_or_changed_version(self):
        for failure in ('secret', 'audience', 'traffic'):
            with self.subTest(failure=failure):
                self.receipts = self.root / failure
                self.output.unlink(missing_ok=True)
                self.calls.clear()
                def invoke(*args):
                    result = self.wrangler(*args)
                    if args[:3] == ('versions', 'view', self.new):
                        if failure == 'secret':
                            return result.replace('OPENAI_API_KEY', 'missing')
                        if failure == 'audience':
                            return result.replace(self.vars['ACCESS_AUD'], 'bad')
                    if args[:2] == ('deployments', 'status') and self.output.exists() and failure == 'traffic':
                        return result.replace(self.previous, str(uuid4()))
                    return result
                with self.assertRaises(release.ReleaseError):
                    self.publish(invoke)
                self.assertFalse(any(args[:2] == ('versions', 'deploy') for args in self.calls))

    def test_repeat_after_success_does_not_create_or_route_another_version(self):
        self.publish()
        self.calls.clear()
        self.publish()
        self.assertFalse(any(args[:2] in [('versions', 'deploy'), ('versions', 'upload')] for args in self.calls))

    def test_disconnected_upload_keeps_recovery_record_and_never_reruns_automatically(self):
        def interrupted(*args):
            if args[:2] == ('versions', 'upload'):
                raise release.ReleaseError('Sem confirmação.')
            return self.wrangler(*args)
        with self.assertRaises(release.ReleaseError):
            self.publish(interrupted)
        self.calls.clear()
        with self.assertRaisesRegex(release.ReleaseError, 'inconclusivo'):
            self.publish()
        self.assertFalse(any(args[:2] == ('versions', 'upload') for args in self.calls))
        self.assertEqual(json.loads(next(self.receipts.glob('*.json')).read_text())['previous'], self.previous)

    def test_existing_private_config_uses_new_checkout_bundle(self):
        separate = self.root / 'old-checkout/worker/wrangler.local.toml'
        separate.parent.mkdir(parents=True)
        separate.write_bytes(self.private.read_bytes())
        self.private.unlink()
        def command(args, stage, env=None):
            if 'rev-parse' in args:
                return self.revision
            return ''
        def inspect(wrangler, *args):
            wrangler('deployments', 'status', '--json')
            cmd = mocked.call_args.args[0]
            path = self.root / cmd[cmd.index('--config') + 1]
            self.assertEqual(path.parent, self.worker)
            self.assertEqual(release.validate_config(path), self.vars)
        with patch.object(release, 'command', side_effect=command) as mocked, patch.object(
                release, 'switch_version', side_effect=inspect), patch.dict(os.environ, {'LOCALAPPDATA': str(self.root)}):
            release.publish(separate)
        self.assertFalse(list(self.worker.glob('wrangler.local.*')))
        self.assertTrue(separate.exists())

    def test_only_exact_access_login_redirects_are_accepted(self):
        team = self.vars['ACCESS_TEAM_DOMAIN']
        for base, valid in [(f'https://{team}', True), (f'http://{team}', False), (f'https://{team}.example', False)]:
            with self.subTest(base=base), patch.object(release, 'build_opener') as build:
                build.return_value.open.side_effect = lambda *a, **k: self.redirect(base)
                if valid:
                    release.check_access(self.vars)
                    self.assertEqual(build.return_value.open.call_count, 3)
                else:
                    with self.assertRaises(release.ReleaseError):
                        release.check_access(self.vars)

    def redirect(self, base):
        raise HTTPError('https://worker.example/auth', 302, 'Found',
                        {'Location': base + '/cdn-cgi/access/login/worker.example'}, None)
