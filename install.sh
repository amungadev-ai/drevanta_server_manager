#!/usr/bin/env bash
# Drevanta packaged installer; generated from deploy/release_payload.py.
set -euo pipefail
umask 077
if [[ "$(id -u)" != 0 ]]; then printf "Run this in your root SSH session.\n" >&2; exit 1; fi
if [[ ! -r /etc/os-release ]]; then printf "Ubuntu or Debian Linux is required.\n" >&2; exit 1; fi
. /etc/os-release
case "$ID" in ubuntu|debian) ;; *) printf "This release supports Ubuntu and Debian.\n" >&2; exit 1 ;; esac
if [[ "$ID" == ubuntu && "${VERSION_ID%%.*}" -lt 22 ]] || [[ "$ID" == debian && "${VERSION_ID%%.*}" -lt 12 ]]; then printf "Use Ubuntu 22.04+ or Debian 12+.\n" >&2; exit 1; fi
install -d -m 0755 /var/log
touch /var/log/drevanta-install.log
chmod 0600 /var/log/drevanta-install.log
printf "Drevanta installation — preparing essential tools…\n"
if ! command -v python3 >/dev/null 2>&1 || [[ ! -s /etc/ssl/certs/ca-certificates.crt ]]; then
 if ! (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends python3 ca-certificates) >>/var/log/drevanta-install.log 2>&1; then
  printf "Preparation paused. Details: /var/log/drevanta-install.log\n" >&2; exit 1
 fi
fi
python3 - "$@" <<'DREVANTA_PYTHON'
"""Download, verify and safely extract the prebuilt release."""
import argparse
import hashlib
import ipaddress
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.parse
import urllib.request
REPOSITORY='amungadev-ai/drevanta_server_manager'
MAX_ARCHIVE=160*1024*1024
MAX_EXPANDED=512*1024*1024
class HTTPSOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,message,headers,newurl):
        parsed=urllib.parse.urlsplit(newurl)
        if parsed.scheme!='https'or parsed.username or parsed.password:raise ValueError('Unsafe release redirect.')
        return super().redirect_request(req,fp,code,message,headers,newurl)
def open_https(url):
    parsed=urllib.parse.urlsplit(url)
    if parsed.scheme!='https'or parsed.username or parsed.password:raise ValueError('Use an HTTPS release download.')
    return urllib.request.build_opener(HTTPSOnly).open(urllib.request.Request(url,headers={'User-Agent':'Drevanta-installer','Accept':'application/vnd.github+json'}),timeout=60)
def checksum(path):
    digest=hashlib.sha256()
    with pathlib.Path(path).open('rb')as source:
        for chunk in iter(lambda:source.read(1024*1024),b''):digest.update(chunk)
    return digest.hexdigest()
def safe_extract(archive,destination):
    destination=pathlib.Path(destination).resolve();destination.mkdir(mode=0o700,parents=True,exist_ok=True)
    with tarfile.open(archive,'r:gz')as source:
        members=source.getmembers();total=0;names=set()
        if len(members)>10000:raise ValueError('Too many release entries.')
        for member in members:
            path=pathlib.PurePosixPath(member.name);normalized=str(path)
            if path.is_absolute()or'..'in path.parts or'\\'in member.name or'\0'in member.name or normalized in names or not(member.isdir()or member.isfile())or any(ord(c)<32 for c in member.name):raise ValueError('The release contains an unsafe path or link.')
            names.add(normalized);total+=member.size
            if total>MAX_EXPANDED or member.size>160*1024*1024:raise ValueError('The expanded release exceeds its limit.')
        for member in members:
            target=destination.joinpath(*pathlib.PurePosixPath(member.name).parts)
            if member.isdir():target.mkdir(mode=0o755,parents=True,exist_ok=True)
            else:
                target.parent.mkdir(mode=0o755,parents=True,exist_ok=True)
                with source.extractfile(member)as input_file,target.open('xb')as output:shutil.copyfileobj(input_file,output)
                target.chmod(0o755 if member.mode&0o111 else 0o644)
    data=json.loads((destination/'release.json').read_text());files=data.get('files')
    if data.get('platform')!='linux-x64'or not re.fullmatch(r'\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?',data.get('version',''))or not isinstance(files,dict)or len(files)>10000:raise ValueError('Unsupported release manifest.')
    actual={str(path.relative_to(destination))for path in destination.rglob('*')if path.is_file()}
    if actual!=set(files)|{'release.json'}:raise ValueError('The release inventory does not match its manifest.')
    for name,expected in files.items():
        if not isinstance(expected,str)or not re.fullmatch(r'[a-f0-9]{64}',expected)or checksum(destination/name)!=expected:raise ValueError('Release file integrity verification failed.')
    required=['runtime/bin/node','server/main.mjs','server/setup-cli.mjs','ui/index.html','deploy/install.py','deploy/management.py','server/host-agent.py','server/console_tls.py','licenses/NODE-LICENSE.txt']
    if any(name not in files for name in required):raise ValueError('The release is incomplete.')
    return data
def download_asset(asset,target):
    expected=asset.get('digest','');size=asset.get('size',0);url=asset.get('browser_download_url','')
    if not re.fullmatch(r'sha256:[a-f0-9]{64}',expected):raise ValueError('GitHub did not provide a release digest. No unverified package was installed.')
    if not isinstance(size,int)or not 0<size<=MAX_ARCHIVE:raise ValueError('The release archive exceeds its limit.')
    if not url.startswith('https://github.com/'+REPOSITORY+'/releases/download/'):raise ValueError('Unexpected release source.')
    digest=hashlib.sha256();received=0
    with open_https(url)as response,pathlib.Path(target).open('xb')as output:
        while True:
            chunk=response.read(1024*1024)
            if not chunk:break
            received+=len(chunk)
            if received>size:raise ValueError('The download exceeds its declared size.')
            digest.update(chunk);output.write(chunk)
    if received!=size or digest.hexdigest()!=expected.split(':',1)[1]:raise ValueError('Release download integrity verification failed.')
    return digest.hexdigest()
def main():
    parser=argparse.ArgumentParser(description='Install packaged Drevanta. Account creation happens in your browser.');parser.add_argument('--version');parser.add_argument('--ip');parser.add_argument('--with-scanner',action='store_true');mode=parser.add_mutually_exclusive_group();mode.add_argument('--upgrade',action='store_true');mode.add_argument('--fresh',action='store_true');arguments=parser.parse_args()
    if arguments.upgrade and(arguments.ip or arguments.with_scanner):raise ValueError('An update preserves existing server configuration. Use --upgrade without installation options.')
    if os.geteuid()!=0:raise ValueError('Run the installation command in your root SSH session.')
    if os.uname().machine!='x86_64':raise ValueError('This release supports x86_64 Linux. Other architectures need a verified package.')
    if arguments.upgrade and (arguments.ip or arguments.with_scanner):parser.error('--upgrade cannot change the IP or scanner settings.')
    tag=arguments.version
    if tag and not re.fullmatch(r'v?\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?',tag):raise ValueError('Invalid release version.')
    if arguments.ip:
        address=ipaddress.ip_address(arguments.ip)
        if address.version!=4 or not address.is_global:raise ValueError('Use a public IPv4 address.')
    endpoint='https://api.github.com/repos/'+REPOSITORY+'/releases/'+('tags/v'+tag.removeprefix('v')if tag else'latest')
    print('Downloading the tested Drevanta release…',flush=True)
    with open_https(endpoint)as response:release=json.loads(response.read(2*1024*1024))
    if release.get('draft')or release.get('prerelease'):raise ValueError('Choose a published stable release.')
    version=release.get('tag_name','').removeprefix('v')
    if not re.fullmatch(r'\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?',version):raise ValueError('Invalid published version.')
    name='drevanta-'+version+'-linux-x64.tar.gz';asset=next((item for item in release.get('assets',[])if item.get('name')==name),None)
    if not asset:raise ValueError('The release package is not available yet. No source build was attempted.')
    with tempfile.TemporaryDirectory(prefix='drevanta-',dir='/var/tmp')as directory:
        archive=pathlib.Path(directory)/name;digest=download_asset(asset,archive);root=pathlib.Path(directory)/'package';metadata=safe_extract(archive,root)
        if metadata['version']!=version:raise ValueError('The package version does not match GitHub.')
        print('Release verified. Preparing the server…',flush=True)
        if arguments.upgrade and not(root/'deploy/update.py').is_file():raise ValueError('This release does not provide a verified updater.')
        if arguments.fresh and not(root/'deploy/fresh.py').is_file():raise ValueError('This release does not provide verified fresh setup.')
        command=[sys.executable,str(root/('deploy/update.py'if arguments.upgrade else'deploy/fresh.py'if arguments.fresh else'deploy/install.py')),'--package',str(root),'--archive-sha',digest]
        if arguments.ip:command+=['--ip',arguments.ip]
        if arguments.with_scanner:command+=['--with-scanner']
        subprocess.run(command,check=True)
if __name__=='__main__':
    try:main()
    except Exception as error:print('Drevanta installation paused: '+str(error),file=sys.stderr);sys.exit(1)

DREVANTA_PYTHON
