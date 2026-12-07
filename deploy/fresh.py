#!/usr/bin/env python3
"""Archive this packaged Drevanta installation and repeat browser setup.

Never removes the operating system, Docker volumes, certificates or unmanaged sites.
All destructive transitions have an on-disk journal and a rollback snapshot.
"""
import argparse
import datetime
import json
import ipaddress
import importlib.util
import os
import pathlib
import re
import secrets
import shutil
import subprocess
import sys

from install import Installer, atomic

SERVICES = ['drevanta', 'drevanta-agent', 'drevanta-renew.timer', 'drevanta-renew.service', 'drevanta-backup.timer', 'drevanta-backup.service']
FILES = ['/etc/drevanta/server.env', '/etc/drevanta/agent.json', '/etc/drevanta/install.json',
         '/usr/local/libexec/drevanta/host-agent.py', '/usr/local/libexec/drevanta/console_tls.py',
         '/usr/local/libexec/drevanta/management.py', '/usr/local/libexec/drevanta/ssh_host.py', '/usr/local/libexec/drevanta/mail_tls.py',
         '/usr/local/libexec/drevanta/control_backup.py', '/usr/local/bin/drevanta', '/usr/local/bin/drevanta-client',
         '/var/lib/drevanta-shell/.ssh/authorized_keys', '/etc/ssh/sshd_config.d/drevanta.conf',
         '/etc/systemd/system/drevanta.service', '/etc/systemd/system/drevanta-agent.service',
         '/etc/systemd/system/drevanta-renew.service', '/etc/systemd/system/drevanta-renew.timer',
         '/etc/systemd/system/drevanta-backup.service', '/etc/systemd/system/drevanta-backup.timer',
         '/etc/nginx/conf.d/drevanta-upgrade.conf', '/etc/nginx/conf.d/drevanta-console-ip.conf']


class FreshSetup:
    def __init__(self, package, digest, address=None, scanner=False, root='/', command=None, install=None):
        self.package = pathlib.Path(package).resolve()
        self.digest, self.address, self.scanner = digest, address, scanner
        self.root = pathlib.Path(root).resolve()
        self.external_command, self.external_install = command, install

    def path(self, name):
        return self.root / name.lstrip('/')

    def command(self, argv):
        if self.external_command:
            return self.external_command(argv)
        result = subprocess.run(argv, check=False, capture_output=True, text=True, timeout=300)
        if result.returncode:
            raise RuntimeError('Could not complete ' + ' '.join(argv[:2]) + '. Existing data is retained.')
        return result.stdout.strip()

    def active(self, service):
        try:
            return self.command(['systemctl', 'is-active', service]) == 'active'
        except RuntimeError:
            return False

    def checked(self, path):
        # Refuse links at every level before touching privileged paths.
        for parent in [path, *path.parents]:
            if parent == self.root:
                break
            if parent.is_symlink():
                raise RuntimeError('Review this symbolic link before fresh setup: ' + str(parent))
        return path

    def install(self):
        if self.external_install:
            return self.external_install()
        Installer(self.package, self.digest, self.address, self.scanner, root=self.root).install()

    def run(self):
        marker = self.checked(self.path('/etc/drevanta/install.json'))
        if not marker.exists():
            return self.install()  # First installation: nothing to reset.
        metadata = json.loads(marker.read_text())
        current = self.path('/opt/drevanta/current')
        if metadata.get('format') != 1 or not current.is_symlink():
            raise RuntimeError('Fresh setup requires a recognized packaged installation; existing files were preserved.')
        previous = current.resolve()
        if not previous.is_relative_to(self.path('/opt/drevanta/releases')) or not previous.is_dir():
            raise RuntimeError('The current release is outside Drevanta’s release directory.')
        environment_path = self.checked(self.path('/etc/drevanta/server.env'))
        environment = {}
        if environment_path.exists():
            for line in environment_path.read_text().splitlines():
                key, separator, value = line.partition('=')
                if separator:
                    environment[key] = json.loads(value)
        if environment.get('DREVANTA_DATA', '/var/lib/drevanta/control-plane') != '/var/lib/drevanta/control-plane':
            raise RuntimeError('This installation uses a custom data path. It was preserved; migrate it before fresh setup.')
        if environment.get('DREVANTA_SSH_HOME') or environment.get('DREVANTA_SSH_ACCOUNT'):
            raise RuntimeError('Revoke the configured managed SSH keys and clear DREVANTA_SSH_HOME/DREVANTA_SSH_ACCOUNT before fresh setup. SSH files were preserved.')
        self.address = self.address or metadata.get('serverIP')
        if not self.address:
            raise RuntimeError('The saved server IP is missing. Rerun with --ip YOUR_PUBLIC_IP.')
        address = ipaddress.ip_address(self.address)
        if address.version != 4 or not address.is_global:
            raise RuntimeError('Use this server’s public IPv4 address.')
        moved = [self.path('/var/lib/drevanta/control-plane'), self.path('/var/lib/drevanta-agent/routes'), self.path('/var/lib/drevanta-agent/mail.json'),
                 environment_path, self.path('/etc/drevanta/agent.json'), marker]
        nginx = self.checked(self.path('/etc/nginx/conf.d'))
        for path in sorted(nginx.glob('drevanta-application_*.conf')) + sorted(nginx.glob('drevanta-mail-*.conf')) + [nginx / 'drevanta-console-domain.conf']:
            if not path.exists():
                continue
            self.checked(path)
            header = '# Drevanta managed application ' if path.name.startswith('drevanta-application_') else '# Drevanta managed mail certificate' if path.name.startswith('drevanta-mail-') else '# Drevanta managed console route.'
            if not path.read_text().startswith(header):
                raise RuntimeError('An unmanaged web configuration was preserved: ' + str(path))
            moved.append(path)
        for path in moved + [self.path(name) for name in FILES]:
            self.checked(path)
        # Query all containers once; never use a broad stop/prune/remove operation.
        ids = self.command(['docker', 'ps', '-aq']).split()
        containers = json.loads(self.command(['docker', 'inspect', *ids])) if ids else []
        owned = []
        for item in containers:
            name = item['Name'].lstrip('/')
            labels = item.get('Config', {}).get('Labels') or {}
            database = name in ['drevanta-mysql', 'drevanta-postgres']
            if database and labels.get('drevanta.database') != name.removeprefix('drevanta-'):
                raise RuntimeError('An unmanaged container uses ' + name + '; it was preserved.')
            fixed_tools = {'drevanta-phpmyadmin': ('drevanta.tool', 'mysql'), 'drevanta-pgadmin': ('drevanta.tool', 'postgres'), 'drevanta-dns': ('drevanta.dns', 'true'), 'drevanta-mail': ('drevanta.mail', 'true')}
            if name in fixed_tools and labels.get(fixed_tools[name][0]) != fixed_tools[name][1]:raise RuntimeError('An unmanaged container uses ' + name + '; it was preserved.')
            if labels.get('drevanta.managed') == 'true' or database:
                if not re.fullmatch(r'[a-f0-9]{12,64}', item['Id']):
                    raise RuntimeError('Docker returned an invalid container identifier.')
                owned.append({'id': item['Id'], 'name': name, 'running': item['State']['Running'], 'database': database, 'renameOnFresh': name in fixed_tools,
                              'restart': item.get('HostConfig', {}).get('RestartPolicy', {}).get('Name', 'no'),
                              'volumes': [mount.get('Name') for mount in item.get('Mounts', []) if mount.get('Type') == 'volume']})
        self.command(['nginx', '-t'])
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
        archive = self.checked(self.path('/var/lib/drevanta-fresh')) / stamp
        archive.mkdir(parents=True, mode=0o700)
        archive.parent.chmod(0o700)
        archive.chmod(0o700)
        for path in moved:
            if path.exists() and path.stat().st_dev != archive.stat().st_dev:
                raise RuntimeError('Fresh setup needs the data and archive on the same filesystem. No services were stopped. Observed filesystem devices: ' + str(path.stat().st_dev) + ' and ' + str(archive.stat().st_dev) + '. Move the archive target onto the data filesystem or run fresh setup from the standard paths.')
        state = {'format': 1, 'phase': 'preparing', 'previousRelease': str(previous), 'containers': owned,
                 'services': {name: self.active(name) for name in SERVICES}, 'moved': [], 'snapshots': [], 'renamed': []}
        original_paths = {str(path.relative_to(self.root)) for path in moved if path.exists()}
        def journal():
            atomic(archive / 'manifest.json', json.dumps(state, indent=2))
        # Snapshot helpers/units overwritten by Installer; config/data are moved after stop.
        for name in FILES:
            path = self.path(name)
            record = {'path': name, 'existed': path.exists()}
            if path.exists():
                snapshot = archive / 'snapshot' / name.lstrip('/')
                snapshot.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
                shutil.copy2(path, snapshot)
                snapshot.chmod(0o600)
                record.update({'mode': path.stat().st_mode & 0o777, 'uid': path.stat().st_uid, 'gid': path.stat().st_gid})
            state['snapshots'].append(record)
        agent_path = self.path('/etc/drevanta/agent.json')
        agent = json.loads(agent_path.read_text()) if agent_path.exists() else {}
        journal()
        print('Archiving the current Drevanta setup. The VPS operating system and SSH access are retained.', flush=True)
        try:
            self.command(['systemctl', 'stop', *SERVICES])
            for item in owned:
                # Disable restart before stopping so archived containers stay stopped after a reboot.
                self.command(['docker', 'update', '--restart=no', item['id']])
                if item['running']:
                    self.command(['docker', 'stop', '--time', '60', item['id']])
                if item['database'] or item.get('renameOnFresh'):
                    renamed = item['name'] + '-archived-' + stamp.replace('.', '-').lower()
                    self.command(['docker', 'rename', item['id'], renamed])
                    state['renamed'].append(item['id'])
                    journal()
            if agent.get('sshManagedUID'):
                spec = importlib.util.spec_from_file_location('drevanta_fresh_ssh', self.package/'server/ssh_host.py'); module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
                module.reconcile({'action':'ssh.reconcile','keys':[]}, agent, root=self.root, command=self.command)
            for path in moved:
                if path.exists():
                    destination = archive / 'saved' / path.relative_to(self.root)
                    destination.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
                    os.rename(path, destination)
                    state['moved'].append(str(path.relative_to(self.root)))
                    journal()
            # Reuse the existing IP certificate and ACME account, but reset custom hostnames.
            fresh_agent = {key: agent[key] for key in ['certbotImage','sshManagedUID'] if key in agent}
            fresh_agent.update({'controlUser': 'drevanta', 'serverIP': self.address, 'reservedHostnames': [self.address],
                                'consoleCertificates': [name for name in agent.get('consoleCertificates', []) if name.startswith('drevanta-console-ip-')]})
            atomic(agent_path, json.dumps(fresh_agent))
            atomic(marker, json.dumps({'format': 1, 'phase': 'preparing', 'serverIP': self.address}))
            atomic(environment_path, 'DREVANTA_VOLUME_NAMESPACE=' + json.dumps(secrets.token_hex(8)) + '\n')
            self.command(['nginx', '-t'])
            self.command(['systemctl', 'reload', 'nginx'])
            state['phase'] = 'installing'
            journal()
            self.install()
            state['phase'] = 'complete'
            journal()
            for item in owned:
                if not item['database'] and not item.get('renameOnFresh'):
                    try:
                        self.command(['docker', 'rm', item['id']])
                    except RuntimeError as cleanup_error:
                        print('Retired container cleanup deferred: ' + str(cleanup_error), file=sys.stderr)
            print('Previous Drevanta data was archived privately at ' + str(archive), flush=True)
            print('Retired application containers were removed; database containers and their volumes were retained.', flush=True)
        except Exception as error:
            try:
                self.command(['systemctl', 'stop', *SERVICES])
                # Keep failed new setup data too; never erase it to perform rollback.
                for path in moved:
                    name = str(path.relative_to(self.root))
                    if path.exists() and (name in state['moved'] or name not in original_paths):
                        destination = archive / 'failed-attempt' / path.relative_to(self.root)
                        destination.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
                        os.rename(path, destination)
                for name in state['moved']:
                    source, destination = archive / 'saved' / name, self.path(name)
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    os.rename(source, destination)
                for record in state['snapshots']:
                    path = self.path(record['path'])
                    if record['existed']:
                        path.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copyfile(archive / 'snapshot' / record['path'].lstrip('/'), path)
                        path.chmod(record['mode'])
                        os.chown(path, record['uid'], record['gid'])
                    else:
                        path.unlink(missing_ok=True)
                link = current.with_name('current.fresh-rollback')
                link.unlink(missing_ok=True)
                link.symlink_to(previous)
                os.replace(link, current)
                self.command(['systemctl', 'daemon-reload'])
                self.command(['nginx', '-t'])
                self.command(['systemctl', 'reload', 'nginx'])
                for item in owned:
                    if item['id'] in state['renamed']:
                        self.command(['docker', 'rename', item['id'], item['name']])
                    self.command(['docker', 'update', '--restart=' + item['restart'], item['id']])
                    if item['running']:
                        self.command(['docker', 'start', item['id']])
                for name, active in state['services'].items():
                    if active:
                        self.command(['systemctl', 'start', name])
                state['phase'] = 'rolled-back'
                journal()
            except Exception as rollback_error:
                state['phase'] = 'recovery-required'
                journal()
                raise RuntimeError('Fresh setup paused. Data and recovery journal: ' + str(archive) + '. Recovery error: ' + str(rollback_error)) from error
            raise RuntimeError('Fresh setup failed; the previous installation was restored. Archive: ' + str(archive) + '. ' + str(error)) from error


def main():
    if os.geteuid() != 0:
        raise RuntimeError('Run fresh setup in your root SSH session.')
    parser = argparse.ArgumentParser()
    parser.add_argument('--package', required=True)
    parser.add_argument('--archive-sha', required=True)
    parser.add_argument('--ip')
    parser.add_argument('--with-scanner', action='store_true')
    args = parser.parse_args()
    FreshSetup(args.package, args.archive_sha, args.ip, args.with_scanner).run()


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main()
    except Exception as error:
        print('Drevanta fresh setup paused: ' + str(error), file=sys.stderr)
        sys.exit(1)
