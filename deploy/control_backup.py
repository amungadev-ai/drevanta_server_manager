#!/usr/bin/env python3
"""Consolidated private backup of Drevanta control data and serving configuration.

Archives the control SQLite database (online, safe while the console runs), the
master key, /etc/drevanta configuration, the TLS agent routes and the Drevanta
managed NGINX routes into /var/lib/drevanta-backups/<stamp>/. Keeps the newest
RETAIN archives, optionally mirrors the backup directory to DREVANTA_BACKUP_TARGET
(an rsync destination such as user@backup-host:/backups/drevanta configured in
/etc/drevanta/server.env), and writes a status file the console overview reads.

A backup is a recovery prerequisite, not a recovery guarantee: restore into an
isolated directory and verify application behavior before relying on it.
"""
import argparse
import datetime
import hashlib
import json
import os
import pathlib
import shutil
import sqlite3
import subprocess
import sys
import time

RETAIN = 14
CONFIG_FILES = ['/etc/drevanta/server.env', '/etc/drevanta/agent.json', '/etc/drevanta/install.json']
NGINX_DIRECTORY = '/etc/nginx/conf.d'


def digest(path):
    hash = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(65536), b''):
            hash.update(chunk)
    return hash.hexdigest()


def snapshot_file(root, source, destination):
    path = root / source.lstrip('/')
    if not path.is_file():
        return None
    destination.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    shutil.copyfile(path, destination)
    destination.chmod(0o600)
    return {'sha256': digest(destination), 'bytes': destination.stat().st_size}


def run(command, root):
    result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=600)
    if result.returncode:
        raise RuntimeError((result.stderr.strip() or result.stdout.strip() or 'The backup step failed.')[-800:])
    return result.stdout


def backup(root='/', target=None, command=run, retain=RETAIN):
    root = pathlib.Path(root).resolve()
    data = root / 'var/lib/drevanta/control-plane'
    archive_root = root / 'var/lib/drevanta-backups'
    routes = root / 'var/lib/drevanta-agent/routes'
    environment = {}
    env_path = root / 'etc/drevanta/server.env'
    if env_path.exists():
        for line in env_path.read_text().splitlines():
            key, separator, value = line.partition('=')
            if separator:
                environment[key] = json.loads(value)
    target = target or environment.get('DREVANTA_BACKUP_TARGET') or None
    started = time.time()
    if not (data / 'control.sqlite').exists():
        return {'state': 'skipped', 'detail': 'No control database exists yet.', 'at': datetime.datetime.now(datetime.timezone.utc).isoformat()}
    archive_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    archive_root.chmod(0o700)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    archive = archive_root / stamp
    archive.mkdir(mode=0o700)
    manifest = {'format': 1, 'createdAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'files': {}}
    error = None
    try:
        connection = sqlite3.connect('file:' + str(data / 'control.sqlite') + '?mode=ro', uri=True)
        try:
            destination = sqlite3.connect(archive / 'control.sqlite')
            try:
                connection.backup(destination)
                integrity = destination.execute('PRAGMA integrity_check').fetchone()[0]
                if integrity != 'ok':
                    raise RuntimeError('The backed-up database failed its integrity check.')
            finally:
                destination.close()
        finally:
            connection.close()
        (archive / 'control.sqlite').chmod(0o600)
        manifest['files']['control.sqlite'] = {'sha256': digest(archive / 'control.sqlite'), 'bytes': (archive / 'control.sqlite').stat().st_size}
        key = snapshot_file(root, '/var/lib/drevanta/control-plane/master.key', archive / 'master.key')
        if key:
            manifest['files']['master.key'] = key
        for name in CONFIG_FILES:
            record = snapshot_file(root, name, archive / ('saved' + name))
            if record:
                manifest['files']['saved' + name] = record
        if routes.is_dir():
            for item in sorted(routes.iterdir()):
                if item.is_file():
                    record = snapshot_file(root, str(item.relative_to(root)), archive / 'saved/var/lib/drevanta-agent/routes' / item.name)
                    if record:
                        manifest['files']['saved/var/lib/drevanta-agent/routes/' + item.name] = record
        for item in sorted((root / NGINX_DIRECTORY.lstrip('/')).glob('drevanta-*.conf')):
            record = snapshot_file(root, str(item.relative_to(root)), archive / ('saved' + str(item.relative_to(root))))
            if record:
                manifest['files']['saved' + str(item.relative_to(root))] = record
        manifest['archiveSha256'] = digest(archive / 'control.sqlite')
        destination_manifest = archive / 'manifest.json'
        destination_manifest.write_text(json.dumps(manifest, indent=2) + '\n')
        destination_manifest.chmod(0o600)
        archives = sorted(item for item in archive_root.iterdir() if item.is_dir() and not item.name.startswith('.'))
        for old in archives[:-retain] if len(archives) > retain else []:
            shutil.rmtree(old)
        retained = len([item for item in archive_root.iterdir() if item.is_dir()])
        bytes_total = sum(record.get('bytes', 0) for record in manifest['files'].values())
        status = {'at': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'state': 'succeeded', 'archive': str(archive), 'bytes': bytes_total, 'retained': retained, 'seconds': round(time.time() - started, 1), 'target': None, 'error': None}
        if target:
            status['target'] = target
            try:
                command(['rsync', '-a', '--delete', str(archive_root) + '/', str(target).rstrip('/') + '/'], root)
            except Exception as mirror_error:
                status['state'] = 'local-only'
                status['error'] = 'The local backup succeeded; the off-VPS mirror failed: ' + str(mirror_error)
        write_status(root, status)
        return status
    except Exception as caught:
        error = caught
        write_status(root, {'at': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'state': 'failed', 'archive': str(archive), 'error': str(error)[:400]})
        raise


def write_status(root, status):
    destination = root / 'var/lib/drevanta/control-plane/backups'
    destination.mkdir(parents=True, mode=0o700, exist_ok=True)
    path = destination / 'status.json'
    temporary = path.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(status, indent=2) + '\n')
    temporary.chmod(0o600)
    os.replace(temporary, path)
    for name in [path, destination]:
        try:
            account = __import__('pwd').getpwnam('drevanta')
            os.chown(destination, account.pw_uid, account.pw_gid)
            os.chown(path, account.pw_uid, account.pw_gid)
        except KeyError:
            pass


def main():
    parser = argparse.ArgumentParser(description='Back up Drevanta control data.')
    parser.add_argument('--root', default='/')
    parser.add_argument('--target', default=None, help='Override the rsync mirror destination for this run.')
    arguments = parser.parse_args()
    status = backup(root=arguments.root, target=arguments.target)
    print(json.dumps(status))


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main()
    except Exception as error:
        print('Drevanta backup failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
