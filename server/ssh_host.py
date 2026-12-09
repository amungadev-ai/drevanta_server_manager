"""Provision one unprivileged key-only account. Root SSH configuration is untouched."""
import base64
import json
import os
import pathlib
import pwd
import re
import shutil
import subprocess
import tempfile

ACCOUNT = 'drevanta-ssh'
HOME = '/var/lib/drevanta-shell'
START = '# BEGIN DREVANTA MANAGED KEYS'
END = '# END DREVANTA MANAGED KEYS'


def run(arguments):
    result = subprocess.run(arguments, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    if result.returncode:
        raise RuntimeError(arguments[0] + ' did not complete. SSH access was not confirmed.')
    return result.stdout.strip()


def atomic(path, content, mode=0o600, uid=None, gid=None):
    descriptor, temporary = tempfile.mkstemp(prefix='.drevanta-', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w') as output:
            output.write(content)
        os.chmod(temporary, mode)
        if uid is not None:
            os.chown(temporary, uid, gid)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def public_key(value):
    if not isinstance(value, str) or len(value) > 8192 or '\n' in value or '\r' in value:
        raise ValueError('Supply a public SSH key, never a private key or command options.')
    parts = value.split()
    if len(parts) < 2 or parts[0] not in ['ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521']:
        raise ValueError('Unsupported public SSH key.')
    blob = base64.b64decode(parts[1], validate=True)
    length = int.from_bytes(blob[:4], 'big')
    if not 4 < len(blob) < 8192 or blob[4:4 + length].decode() != parts[0]:
        raise ValueError('The SSH key type does not match its content.')
    return parts[0] + ' ' + parts[1]


def generate(data, config, root=pathlib.Path('/'), command=run):
    """Create an SSH key pair on the host. The private half is returned to the
    owner-only console and never persists outside a wiped temp directory."""
    if not isinstance(data, dict) or set(data) != {'action', 'type', 'comment'} or data['action'] != 'ssh.generate':
        raise ValueError('Unsupported SSH operation.')
    types = {'ed25519': ['-t', 'ed25519'], 'rsa-4096': ['-t', 'rsa', '-b', '4096'], 'rsa-2048': ['-t', 'rsa', '-b', '2048']}
    if data['type'] not in types:
        raise ValueError('Choose ed25519, rsa-4096 or rsa-2048.')
    comment = data['comment'] if isinstance(data['comment'], str) else ''
    if len(comment) > 128 or '\n' in comment or '\r' in comment:
        raise ValueError('The key comment must be a short single line.')
    directory = pathlib.Path(tempfile.mkdtemp(prefix='.drevanta-keygen-'))
    try:
        keyfile = directory / 'generated_key'
        command(['ssh-keygen', '-q', *types[data['type']], '-N', '', '-C', comment, '-f', str(keyfile)])
        private = keyfile.read_text()
        public = keyfile.with_name(keyfile.name + '.pub').read_text().strip()
        listed = command(['ssh-keygen', '-lf', str(keyfile.with_name(keyfile.name + '.pub'))])
        match = re.search(r'SHA256:[A-Za-z0-9+/]+', listed)
        return {'ok': True, 'privateKey': private, 'publicKey': public, 'fingerprint': match.group(0) if match else '', 'keyType': data['type']}
    finally:
        shutil.rmtree(directory, ignore_errors=True)


def reconcile(data, config, root=pathlib.Path('/'), command=run, account_lookup=pwd.getpwnam):
    if set(data) != {'action', 'keys'} or data['action'] != 'ssh.reconcile' or not isinstance(data['keys'], list) or len(data['keys']) > 25:
        raise ValueError('Unsupported SSH operation.')
    keys = [public_key(value) for value in data['keys']]
    root = pathlib.Path(root)
    home = root / HOME.lstrip('/')
    ssh_config = root / 'etc/ssh/sshd_config'
    include_match = re.search(r'^\s*Include\s+/etc/ssh/sshd_config\.d/\*\.conf\s*(?:#.*)?$', ssh_config.read_text(), re.M)
    if not include_match:
        raise ValueError('SSH configuration must include /etc/ssh/sshd_config.d/*.conf before managed access can be enabled.')
    prefix = ssh_config.read_text()[:include_match.start()]
    matches = re.findall(r'^\s*Match\s+(.+)$', prefix, re.M | re.I)
    if matches and matches[-1].strip().lower() != 'all':raise ValueError('The SSH drop-in Include must be in global scope; the existing SSH configuration was preserved.')
    for path in [home, home / '.ssh', home / '.ssh/authorized_keys', root / 'etc/ssh/sshd_config.d/drevanta.conf']:
        if path.is_symlink():
            raise ValueError('A managed SSH path cannot be a symbolic link.')
    try:
        account = account_lookup(ACCOUNT)
        if account.pw_dir != HOME or config.get('sshManagedUID') != account.pw_uid:
            raise ValueError('An account named drevanta-ssh already exists outside this managed installation.')
    except KeyError:
        if home.exists():raise ValueError('An unmanaged directory already uses the managed SSH home. It was preserved.')
        command(['useradd', '--system', '--user-group', '--create-home', '--home-dir', HOME, '--shell', '/bin/bash', ACCOUNT])
        account = account_lookup(ACCOUNT)
        config['sshManagedUID'] = account.pw_uid
        config_path = root / 'etc/drevanta/agent.json'
        atomic(config_path, json.dumps(config))
    if account.pw_uid == 0 or account.pw_shell not in ['/bin/bash', '/usr/bin/bash', '/bin/sh']:
        raise ValueError('Use the managed unprivileged shell account.')
    command(['usermod', '--password', '*', ACCOUNT])
    directory = home / '.ssh'
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chown(directory, account.pw_uid, account.pw_gid)
    directory.chmod(0o700)
    target = directory / 'authorized_keys'
    previous = target.read_text() if target.exists() else ''
    if (START in previous) != (END in previous):
        raise ValueError('Repair the incomplete Drevanta public-key block before applying keys.')
    unmanaged = re.sub(re.escape(START) + r'[\s\S]*?' + re.escape(END) + r'\n?', '', previous).rstrip()
    content = (unmanaged + '\n' if unmanaged else '') + START + '\n' + '\n'.join(keys) + '\n' + END + '\n'
    path = root / 'etc/ssh/sshd_config.d/drevanta.conf'
    path.parent.mkdir(parents=True, exist_ok=True)
    old_config = path.read_text() if path.exists() else None
    if old_config and not old_config.startswith('# Drevanta managed SSH account'):
        raise ValueError('An unmanaged SSH configuration uses the Drevanta filename.')
    settings = f'''# Drevanta managed SSH account — root and other users are unchanged.
Match User {ACCOUNT}
    AuthorizedKeysFile {HOME}/.ssh/authorized_keys
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    AuthenticationMethods publickey
    AllowAgentForwarding no
    X11Forwarding no
    AllowTcpForwarding local
    AllowStreamLocalForwarding no
    PermitOpen 127.0.0.1:* localhost:* [::1]:*
    GatewayPorts no
    PermitTunnel no
Match all
'''
    try:
        atomic(target, content, uid=account.pw_uid, gid=account.pw_gid)
        atomic(path, settings, 0o644)
        command(['/usr/sbin/sshd', '-t'])
        command(['systemctl', 'reload', 'ssh'])
    except Exception:
        atomic(target, previous, uid=account.pw_uid, gid=account.pw_gid)
        if old_config is None:
            path.unlink(missing_ok=True)
        else:
            atomic(path, old_config, 0o644)
        raise
    effective = command(['/usr/sbin/sshd', '-T', '-C', 'user=' + ACCOUNT + ',host=localhost,addr=127.0.0.1'])
    ports = re.findall(r'^port (\d+)$', effective, re.M)
    fingerprints = []
    for key in (root / 'etc/ssh').glob('ssh_host_*_key.pub'):
        value = command(['ssh-keygen', '-lf', str(key)])
        if value:
            fingerprints.append(value)
    return {'ok': True, 'account': ACCOUNT, 'home': HOME, 'port': int(ports[0]) if ports else 22, 'activeKeys': len(keys), 'hostKeyFingerprints': fingerprints, 'authority': 'unprivileged_shell_and_loopback_tunnels'}
