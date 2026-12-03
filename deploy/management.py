#!/usr/bin/env python3
import json
import os
import pathlib
import subprocess
import sys
def main():
    command=sys.argv[1]if len(sys.argv)>=2 else'help'
    if command=='version':print(pathlib.Path('/opt/drevanta/current/VERSION').read_text().strip());return
    if command not in ['claim','status','logs','update','fresh']:print('Drevanta commands:\n  drevanta claim    Generate a fresh link before setup is complete\n  drevanta status   Show installation state\n  drevanta version  Show the installed release\n  drevanta logs     Show recent service logs\n  drevanta update   Download and verify a supported update\n  drevanta fresh    Archive Drevanta and repeat onboarding (keeps the OS)');return
    if os.geteuid()!=0:raise RuntimeError('Run this command in your root SSH session.')
    if command=='fresh':os.execv('/usr/bin/python3',['python3','/opt/drevanta/current/deploy/release_payload.py','--fresh',*sys.argv[2:]])
    if command=='update':os.execv('/usr/bin/python3',['python3','/opt/drevanta/current/deploy/release_payload.py','--upgrade',*sys.argv[2:]])
    if command=='logs':os.execv('/usr/bin/journalctl',['journalctl','-u','drevanta','-u','drevanta-agent','-u','drevanta-renew','-n','80','--no-pager'])
    install=json.loads(pathlib.Path('/etc/drevanta/install.json').read_text())
    if command=='claim'and install.get('phase')!='installed':raise RuntimeError('HTTPS setup is not finished. Rerun the one-command installer to resume.')
    argv=['/usr/sbin/runuser','-u','drevanta','--','/opt/drevanta/current/runtime/bin/node','/opt/drevanta/current/server/setup-cli.mjs',command,'--directory','/var/lib/drevanta/control-plane']
    if command=='claim':argv+=['--server-ip',install['serverIP'],'--public-url',install['address']]
    raise SystemExit(subprocess.call(argv))
if __name__=='__main__':
    try:main()
    except Exception as error:print(str(error),file=sys.stderr);sys.exit(1)
