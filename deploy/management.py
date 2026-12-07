#!/usr/bin/env python3
import datetime
import json
import os
import pathlib
import socket
import subprocess
import sys
def main():
    command=sys.argv[1]if len(sys.argv)>=2 else'help'
    if command=='version':print(pathlib.Path('/opt/drevanta/current/VERSION').read_text().strip());return
    if command not in ['claim','status','recover','logs','update','fresh','doctor','backup']:print('Drevanta commands:\n  drevanta claim    Generate a fresh link before setup is complete\n  drevanta recover  Generate a one-time administrator password-reset link\n  drevanta status   Show installation state\n  drevanta version  Show the installed release\n  drevanta logs     Show recent service logs\n  drevanta update   Download and verify a supported update\n  drevanta fresh    Archive Drevanta and repeat onboarding (keeps the OS)\n  drevanta doctor   Run local health, certificate, container and backup checks\n  drevanta backup   Run a control-data backup now (timer runs daily)');return
    if os.geteuid()!=0:raise RuntimeError('Run this command in your root SSH session.')
    if command=='fresh':os.execv('/usr/bin/python3',['python3','/opt/drevanta/current/deploy/release_payload.py','--fresh',*sys.argv[2:]])
    if command=='update':os.execv('/usr/bin/python3',['python3','/opt/drevanta/current/deploy/release_payload.py','--upgrade',*sys.argv[2:]])
    if command=='backup':os.execv('/usr/bin/python3',['python3','/usr/local/libexec/drevanta/control_backup.py',*sys.argv[2:]])
    if command=='doctor':doctor();return
    if command=='logs':os.execv('/usr/bin/journalctl',['journalctl','-u','drevanta','-u','drevanta-agent','-u','drevanta-renew','-u','drevanta-backup','-n','80','--no-pager'])
    install=json.loads(pathlib.Path('/etc/drevanta/install.json').read_text())
    if command=='claim'and install.get('phase')!='installed':raise RuntimeError('HTTPS setup is not finished. Rerun the one-command installer to resume.')
    argv=['/usr/sbin/runuser','-u','drevanta','--','/opt/drevanta/current/runtime/bin/node','/opt/drevanta/current/server/setup-cli.mjs',command,'--directory','/var/lib/drevanta/control-plane']
    if command=='claim':argv+=['--server-ip',install['serverIP'],'--public-url',install['address']]
    raise SystemExit(subprocess.call(argv))
def check(label,state,detail=''):
    mark='PASS'if state else'FAIL'
    print('  ['+mark+'] '+label+(': '+detail if detail else ''))
def shell(argv,timeout=20):
    result=subprocess.run(argv,stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=timeout,check=False)
    return result.returncode,result.stdout.strip(),result.stderr.strip()
def doctor():
    failures=0
    print('Drevanta doctor — '+datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC'))
    for unit in ['drevanta.service','drevanta-agent.service','docker.service','nginx.service']:
        code,out,_=shell(['systemctl','is-active',unit]);ok=code==0 and out=='active';failures+=not ok
        check('service '+unit,ok,out if not ok else '')
    code,out,_=shell(['systemctl','is-active','drevanta-renew.timer']);ok=code==0 and out=='active';failures+=not ok
    check('timer drevanta-renew.timer',ok,'' if ok else 'Certificate renewal checks are not scheduled.')
    code,out,_=shell(['systemctl','is-active','drevanta-backup.timer']);ok=code==0 and out=='active'
    check('timer drevanta-backup.timer',ok,'' if ok else 'Scheduled backups are not enabled.')
    try:
        with socket.create_connection(('127.0.0.1',8787),timeout=3):
            import urllib.request
            with urllib.request.urlopen('http://127.0.0.1:8787/healthz',timeout=3)as response:body=json.load(response)
            ok=body.get('service')=='drevanta-control-plane';failures+=not ok
            check('console health endpoint',ok,json.dumps(body))
    except Exception as error:
        failures+=1;check('console health endpoint',False,str(error))
    code,out,err=shell(['nginx','-t'])
    ok=code==0;failures+=not ok
    check('nginx configuration',ok,(err or out).splitlines()[-1] if (err or out)else '')
    code,out,_=shell(['systemctl','is-active','drevanta-backup.service'])
    if out!='active':
        status=pathlib.Path('/var/lib/drevanta/control-plane/backups/status.json')
        if status.exists():
            try:
                record=json.loads(status.read_text());ok=record.get('state')=='succeeded';failures+=not ok
                check('latest backup',ok,str(record.get('at'))+' state='+str(record.get('state'))+((' target='+str(record.get('target')))if record.get('target')else ''))
            except Exception as error:
                failures+=1;check('latest backup',False,str(error))
        else:check('latest backup',False,'No backup has run yet; the daily timer will create one.')
    code,out,_=shell(['/bin/sh','-c',"df -k / | awk 'NR==2{print $5}'"])
    try:percent=int(out.rstrip('%'))
    except ValueError:percent=None
    ok=percent is not None and percent<85;failures+=not ok
    check('root disk usage below 85%',ok,('used '+out)if percent is not None else 'unknown')
    code,out,_=shell(['/bin/sh','-c',"docker ps -a --filter label=drevanta.managed=true --format '{{.Names}} {{.State}} {{.Status}}' 2>/dev/null || true"])
    oom=[]
    for line in out.splitlines():
        name,_,status=line.partition(' ')
        code2,inspect,_=shell(['docker','inspect','--format','{{.State.OOMKilled}} {{.State.Running}} {{.State.ExitCode}}',name])
        oomkilled,running,exitcode=(inspect.split()+['false','false','0'])[:3]
        if oomkilled=='true':oom.append(name+' (exit '+exitcode+')')
        if oomkilled!='true'and running=='false'and exitcode!='0':oom.append(name+' (stopped, exit '+exitcode+')')
    ok=not oom;failures+=not ok
    check('managed containers healthy',ok,'; '.join(oom)if oom else(str(len([line for line in out.splitlines()if line.strip()]))+' running')if out else 'none running')
    ufw=pathlib.Path('/usr/sbin/ufw')
    if ufw.exists():
        code,out,_=shell([str(ufw),'status'])
        active='Status: active'in out
        check('host firewall (UFW)',True,'active'if active else 'inactive — consider allowing 22,80,443/tcp and enabling it (advisory)')
    print('\nResult: '+('all checks passed.'if not failures else str(failures)+' check(s) need attention.'))
    if failures:raise SystemExit(1)
if __name__=='__main__':
    try:main()
    except Exception as error:print(str(error),file=sys.stderr);sys.exit(1)
