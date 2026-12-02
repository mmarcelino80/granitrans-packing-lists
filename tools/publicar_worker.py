"""Publish the approved Worker from Windows. Run in PowerShell with py -3."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler
from uuid import UUID

ROOT = Path(__file__).resolve().parents[1]
WORKER = 'granitrans-packing-list-extraction'
KNOWN_VERSION = 'c1665b43-f18f-4833-9713-fe83dd8f9b54'
APPROVED = '18ee80e3fcf09893be7d290fc75b67309abd0876'
WRANGLER = 'wrangler@4.168.0'
SECRETS = {'SESSION_SECRET', 'ALLOWED_EMAILS', 'OPENAI_API_KEY'}


class ReleaseError(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise ReleaseError(message)


def command(args, stage, env=None):
    exe = shutil.which(args[0])
    require(exe, f'Comando em falta: {args[0]}.')
    result = subprocess.run([exe, *args[1:]], cwd=ROOT, env=env, encoding='utf-8',
                            errors='replace', stdin=subprocess.DEVNULL, capture_output=True)
    # Wrangler may include private bindings even on failure. Never relay its raw output.
    require(result.returncode == 0, f'Falhou: {stage} (código {result.returncode}).')
    return result.stdout.strip()


def validate_config(private):
    public = tomllib.loads((ROOT / 'worker/wrangler.toml').read_text(encoding='utf-8'))
    local = tomllib.loads(private.read_text(encoding='utf-8-sig'))
    for key, pattern in [('ACCESS_TEAM_DOMAIN', r'[a-z0-9-]+\.cloudflareaccess\.com'),
                         ('ACCESS_AUD', r'[a-fA-F0-9]{64}')]:
        value = local['vars'][key]
        require(isinstance(value, str) and re.fullmatch(pattern, value), f'Configuração privada inválida: {key}.')
        public['vars'][key] = value
    # An explicit account ID is allowed; the historical Worker UUID binds it to the real target.
    if 'account_id' in local:
        require(re.fullmatch(r'[a-fA-F0-9]{32}', local['account_id']), 'Conta inválida.')
        public['account_id'] = local['account_id']
    require(local['vars']['EXTRACTION_ENABLED'] in ('true', 'false'), 'Configuração de extração inválida.')
    public['vars']['EXTRACTION_ENABLED'] = local['vars']['EXTRACTION_ENABLED']
    require(local == public, 'O TOML privado diverge da configuração aprovada da Granitrans.')
    return {**local['vars'], 'EXTRACTION_ENABLED': 'true'}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def check_access(settings):
    opener = build_opener(NoRedirect())
    for path in ('/auth', '/session-check', '/extract'):
        try:
            with opener.open(settings['WORKER_ORIGIN'] + path, timeout=15):
                pass
        except HTTPError as error:
            with error:
                url = urlsplit(error.headers.get('Location', ''))
                if (error.code in (301, 302, 303, 307, 308) and url.scheme == 'https' and
                        url.netloc == settings['ACCESS_TEAM_DOMAIN'] and url.path.startswith('/cdn-cgi/access/login/')):
                    continue
        raise ReleaseError(f'Proteção Cloudflare Access não confirmada em {path}.')


def active(wrangler):
    versions = json.loads(wrangler('deployments', 'status', '--json'))['versions']
    require(len(versions) == 1 and versions[0]['percentage'] == 100, 'O tráfego tem de estar a 100% numa versão.')
    return str(UUID(versions[0]['version_id']))


def check_version(wrangler, version_id, settings, tag=None):
    data = json.loads(wrangler('versions', 'view', version_id, '--json'))
    require(data['id'] == version_id, 'A versão devolvida pela Cloudflare difere da pedida.')
    if tag:
        require(data.get('annotations', {}).get('workers/tag') == tag, 'Etiqueta da versão incorreta.')
    bindings = {binding['name']: binding for binding in data['resources']['bindings']}
    require(set(bindings) == SECRETS | set(settings) | {'EXTRACTION_ENABLED', 'USAGE_QUOTA'},
            'A versão contém bindings inesperados ou em falta.')
    for key in SECRETS:
        require(bindings.get(key, {}).get('type') == 'secret_text', f'Secret em falta: {key}.')
    for key, value in settings.items():
        binding = bindings.get(key, {})
        require(binding.get('type') == 'plain_text' and binding.get('text') == value,
                f'Binding por confirmar: {key}.')
    quota = bindings.get('USAGE_QUOTA', {})
    require(quota.get('type') == 'durable_object_namespace' and quota.get('class_name') == 'QuotaCounter'
            and quota.get('script_name') in (None, WORKER), 'Durable Object de quotas incorreto.')
    return data['resources']['script']['etag']


def switch_version(wrangler, settings, revision, receipt, output_file):
    historical = json.loads(wrangler('versions', 'view', KNOWN_VERSION, '--json'))
    require(historical['id'] == KNOWN_VERSION, 'Conta ou Worker incorreto.')
    current = active(wrangler)
    check_access(settings)
    receipt.mkdir(exist_ok=True, parents=True)
    record = receipt / f'{revision}.json'
    bundle = hashlib.sha256((ROOT / 'worker/.generated/index.mjs').read_bytes()).hexdigest()
    tag = f'granitrans-{revision[:12]}'
    if record.exists():
        info = json.loads(record.read_text(encoding='utf-8'))
        require(info['worker'] == WORKER and info['source'] == revision and info['bundle_sha256'] == bundle,
                'O registo de publicação não corresponde a esta compilação.')
        require(info.get('candidate'), f'Carregamento anterior inconclusivo. Consulte o histórico antes de repetir: {record}')
    else:
        check_version(wrangler, current, {k: v for k, v in settings.items() if k != 'EXTRACTION_ENABLED'})
        info = {'worker': WORKER, 'source': revision, 'previous': current, 'bundle_sha256': bundle, 'state': 'uploading'}
        # Exclusive creation also guards against two simultaneous uploads of the same release.
        with record.open('x', encoding='utf-8') as file:
            json.dump(info, file, indent=2)
        print(f'Versão anterior: {current}. Registo local: {record}', flush=True)
        wrangler('versions', 'upload', '--no-bundle', '--keep-vars', '--var', 'EXTRACTION_ENABLED:true', '--tag', tag)
        uploads = [row for line in output_file.read_text(encoding='utf-8').splitlines()
                   if (row := json.loads(line)).get('type') == 'version-upload']
        require(len(uploads) == 1 and uploads[0]['worker_name'] == WORKER and not uploads[0].get('preview_url')
                and not uploads[0].get('preview_alias_url'), 'O carregamento da versão não pôde ser confirmado.')
        info['candidate'] = str(UUID(uploads[0]['version_id']))

    def record_state(state, **details):
        info.update(state=state, **details)
        # Keep the previous receipt readable even if interrupted while writing its successor.
        with tempfile.NamedTemporaryFile(dir=receipt, mode='w', encoding='utf-8', delete=False) as file:
            json.dump(info, file, indent=2)
        Path(file.name).replace(record)

    new = str(UUID(info['candidate']))
    if info['state'] == 'uploading':
        record_state('candidate')
    etag = check_version(wrangler, new, settings, tag)
    current = active(wrangler)
    if current != new:
        require(current == info['previous'] and info['state'] != 'active',
                'O tráfego mudou durante a publicação. O registo de reversão foi preservado.')
        wrangler('versions', 'deploy', new + '@100%', '--yes')
        require(active(wrangler) == new, 'O tráfego da nova versão não foi confirmado. Consulte deployments status.')
    record_state('active', active=new, etag=etag, enabled=True,
                 quota_user_utc=25, quota_global_utc=50, secret_names=sorted(SECRETS))
    check_access(settings)
    print(f'Versão ativa: {new}. Extração ativa. Quotas UTC: 25/50. '
          'Abra /auth e confirme a mensagem de sessão antes da publicação do frontend.')


def publish(private):
    def git(*args):
        return command(['git', *args], 'verificação Git')

    revision = git('rev-parse', 'HEAD')
    require(re.fullmatch('[a-f0-9]{40}', revision) and git('rev-parse', 'HEAD:worker') == git('rev-parse', APPROVED + ':worker'),
            'O código do Worker difere da revisão aprovada.')
    require(not git('status', '--porcelain', '--', 'worker'), 'A pasta worker tem alterações por guardar.')
    data = private.read_text(encoding='utf-8-sig').encode('utf-8')
    require(len(data) <= 64 * 1024, 'Configuração privada inválida.')
    with tempfile.TemporaryDirectory() as scratch:
        temp = Path(scratch)
        # Put the config beside this checkout’s bundle, even if the private source belongs to an older checkout.
        with tempfile.NamedTemporaryFile(dir=ROOT / 'worker', prefix='wrangler.local.', suffix='.toml', delete=False) as file:
            config = Path(file.name)
            file.write(data)
        try:
            settings = validate_config(config)
            output_file = temp / 'wrangler.jsonl'
            env = {**os.environ, 'CI': 'true', 'WRANGLER_SEND_METRICS': 'false', 'NO_COLOR': '1',
                   'WRANGLER_LOG_PATH': str(temp / 'wrangler.log'), 'WRANGLER_OUTPUT_FILE_PATH': str(output_file)}
            def wrangler(*args):
                return command(['npx', '--yes', WRANGLER, *args, '--name', WORKER, '--config', config.relative_to(ROOT).as_posix()],
                               'wrangler ' + ' '.join(args[:2]), env)
            command(['npm', 'ci', '--prefix', 'worker'], 'instalação das dependências')
            command(['npm', '--prefix', 'worker', 'run', 'build'], 'compilação do Worker')
            switch_version(wrangler, settings, revision, Path(os.environ['LOCALAPPDATA']) / 'Granitrans' / 'Publicacoes', output_file)
        finally:
            config.unlink(missing_ok=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('-ConfigPath', type=Path, default=ROOT / 'worker/wrangler.local.toml')
    try:
        publish(parser.parse_args().ConfigPath)
    except (ValueError, KeyError, TypeError, OSError) as exc:
        # JSON, TOML and OS exception details can contain private URLs, headers or input data.
        print(str(exc) if isinstance(exc, ReleaseError) else 'Operação interrompida. Verifique a configuração, a autenticação e a ligação.', file=sys.stderr)
        sys.exit(1)
