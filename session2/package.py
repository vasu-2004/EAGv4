"""Reproducible clean ZIP layout; explicit allowlist prevents secret inclusion."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import hashlib

ROOT=Path(__file__).resolve().parent


def allowed(path):
    return '__pycache__' not in path.parts and path.suffix not in ('.pyc', '.log')


with ZipFile(ROOT/'Recall-session2-extension.zip','w',ZIP_DEFLATED) as archive:
    for path in sorted((ROOT/'extension').rglob('*')):
        if path.is_file() and allowed(path): archive.write(path,path.relative_to(ROOT/'extension'))

with ZipFile(ROOT/'Recall-session2-source.zip','w',ZIP_DEFLATED) as archive:
    for folder in ('extension','bridge','tests','evaluation','artifacts'):
        for path in sorted((ROOT/folder).rglob('*')):
            if path.is_file() and allowed(path): archive.write(path,Path('Recall-session2')/path.relative_to(ROOT))
    for name in ('README.md','PROVIDERS.md','HOW_IT_WORKS.md','SUBMISSION.md','TESTING.md','requirements.txt','requirements-tested.txt','start.ps1','package.py','.gitignore','models.json','models.example.json','.env.example'):
        archive.write(ROOT/name,Path('Recall-session2')/name)

lines=[]
for name in ('Recall-session2-extension.zip','Recall-session2-source.zip'):
    path=ROOT/name
    with ZipFile(path) as archive:
        assert archive.testzip() is None
        assert not any('.local/' in n or Path(n).name in ('.env', 'models.local.json') or 'bridge-token' in n for n in archive.namelist())
    lines.append(hashlib.sha256(path.read_bytes()).hexdigest()+'  '+name)
    print(name, path.stat().st_size, 'bytes; ZIP integrity passed')
(ROOT/'SHA256SUMS.txt').write_text('\n'.join(lines)+'\n')
