#!/usr/bin/env python3
"""Actual public-key login, revocation and tunnel acceptance on disposable CI only."""
import importlib.util
import json
import os
import pathlib
import pwd
import socket
import subprocess
import tempfile
import time
import threading

if not os.environ.get('CI') or os.geteuid() != 0:
    raise SystemExit('Run SSH host acceptance as root on an isolated CI worker only.')
spec = importlib.util.spec_from_file_location('ssh_host', pathlib.Path('server/ssh_host.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
try:
    pwd.getpwnam(module.ACCOUNT)
except KeyError:
    pass
else:
    raise SystemExit('Refusing to modify an existing managed SSH account on this worker.')
config_path = pathlib.Path('/etc/drevanta/agent.json')
ssh_path = pathlib.Path('/etc/ssh/sshd_config.d/drevanta.conf')
if config_path.exists() or ssh_path.exists():
    raise SystemExit('Refusing to replace existing Drevanta host configuration.')
config_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
config_path.write_text('{}')
config_path.chmod(0o600)
process = None
listener = None
run = lambda args, **kw: subprocess.run(args, check=True, capture_output=True, text=True, timeout=30, **kw).stdout.strip()
try:
    with tempfile.TemporaryDirectory(prefix='drevanta-ssh-acceptance-') as temporary:
        directory = pathlib.Path(temporary)
        run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', str(directory / 'key')])
        public_key = (directory / 'key.pub').read_text().strip()
        observed = module.reconcile({'action': 'ssh.reconcile', 'keys': [public_key]}, {})
        assert observed['account'] == 'drevanta-ssh'
        account = pwd.getpwnam(observed['account'])
        assert account.pw_uid != 0
        groups = run(['id', '-Gn', observed['account']]).split()
        assert not set(groups) & {'root', 'sudo', 'docker'}
        with socket.socket() as port_socket:
            port_socket.bind(('127.0.0.1', 0))
            port = port_socket.getsockname()[1]
        (directory / 'sshd_config').write_text(f'''Port {port}
ListenAddress 127.0.0.1
HostKey /etc/ssh/ssh_host_ed25519_key
PidFile {directory}/sshd.pid
UsePAM no
StrictModes yes
PasswordAuthentication no
PubkeyAuthentication yes
Include /etc/ssh/sshd_config.d/drevanta.conf
''')
        log = (directory / 'sshd.log').open('w')
        process = subprocess.Popen(['/usr/sbin/sshd', '-D', '-e', '-f', str(directory / 'sshd_config')], stdout=log, stderr=log)
        args = ['ssh', '-p', str(port), '-i', str(directory / 'key'), '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'ControlMaster=no', '-o', 'ConnectTimeout=5', 'drevanta-ssh@127.0.0.1']
        authenticated = False
        for _ in range(30):
            try:
                assert run([*args, 'id -un']) == 'drevanta-ssh'
                authenticated = True
                break
            except subprocess.CalledProcessError:
                time.sleep(.1)
        assert authenticated, (directory / 'sshd.log').read_text()
        # Test forwarding over the authenticated SSH transport, rather than just inspecting a config.
        listener = socket.socket()
        listener.bind(('127.0.0.1', 0))
        listener.listen(1)
        remote_port = listener.getsockname()[1]
        def echo():
            connection, _ = listener.accept()
            with connection:
                data = connection.recv(100)
                connection.sendall(data)
        thread = threading.Thread(target=echo, daemon=True)
        thread.start()
        with socket.socket() as port_socket:
            port_socket.bind(('127.0.0.1', 0))
            local_port = port_socket.getsockname()[1]
        tunnel = subprocess.Popen([*args[:-1], '-N', '-L', f'127.0.0.1:{local_port}:127.0.0.1:{remote_port}', args[-1]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            forwarded = False
            for _ in range(50):
                try:
                    with socket.create_connection(('127.0.0.1', local_port), timeout=2) as connection:
                        connection.sendall(b'drevanta-private-tunnel')
                        assert connection.recv(100) == b'drevanta-private-tunnel'
                    forwarded = True
                    break
                except OSError:
                    time.sleep(.1)
            assert forwarded
        finally:
            tunnel.terminate()
            tunnel.wait(timeout=10)
        current = json.loads(config_path.read_text())
        module.reconcile({'action': 'ssh.reconcile', 'keys': []}, current)
        # The separate sshd sees authorized_keys live; no daemon restart can manufacture this result.
        revoked = subprocess.run([*args, 'id -un'], capture_output=True, text=True, timeout=10)
        assert revoked.returncode != 0, 'A removed key still authenticated a new SSH session.'
        print(json.dumps({'verifiedOn': 'isolated Linux CI host', 'verified': ['unprivileged account', 'real public-key SSH login', 'actual local TCP tunnel', 'revocation prevents new login'], 'notVerified': ['target VPS SSH reachability', 'existing user sessions are not terminated']}))
finally:
    if process:
        process.terminate()
        process.wait(timeout=10)
    if listener:
        listener.close()
    ssh_path.unlink(missing_ok=True)
    config_path.unlink(missing_ok=True)
    subprocess.run(['userdel', '--remove', module.ACCOUNT], capture_output=True, timeout=30)
    subprocess.run(['systemctl', 'reload', 'ssh'], capture_output=True, timeout=30)
