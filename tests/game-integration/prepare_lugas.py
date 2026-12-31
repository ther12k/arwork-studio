import hashlib
import json
import shutil
import subprocess
import zipfile

from prepare_game import GOLDEN, SERVE, game_dir, git_state


ROOT = SERVE.parent / '.serve-lugas'
RUNTIME = ('regions.json', 'paint.json', 'palette.json')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def lineart(regions):
    view_box = [format(value, 'g') for value in regions['viewBox']]
    left, top, width, height = view_box
    paths = []
    for edge in regions.get('edges') or regions['regions']:
        path = edge['d']
        dash = ' stroke-dasharray="2 2"' if edge.get('kind') == 'subdivision' else ''
        paths.append(f'  <path d="{path}"{dash}/>')
    joined = '\n'.join(paths)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{" ".join(view_box)}" fill="none" '
            f'stroke="#334155" stroke-width="1.5" stroke-linejoin="round">\n'
            f'  <rect x="{left}" y="{top}" width="{width}" height="{height}" fill="#fffcf5" stroke="none"/>\n'
            f'{joined}\n</svg>\n').encode()


def stage(root):
    source = (GOLDEN / 'manifest.json').read_bytes()
    index_path = root / 'artworks' / 'catalog.json'
    index = json.loads(index_path.read_bytes())
    entries = {(entry['id'], entry['version']): entry for entry in index['artworks']}
    for pack in json.loads(source)['packs']:
        archive = GOLDEN / pack['zip']
        assert digest(archive.read_bytes()) == pack['sha256'], f'Changed archive: {archive}'
        artwork_id = pack['artworkId']
        with zipfile.ZipFile(archive) as bundle:
            files = {name: bundle.read(f'artworks/{artwork_id}/{name}') for name in ('artwork.json', *RUNTIME)}
        manifest = json.loads(files['artwork.json'])
        geometry = json.loads(files['regions.json'])
        version = manifest['version']
        assert manifest['id'] == geometry['artworkId'] == artwork_id
        assert geometry['artworkVersion'] == version
        assert len(geometry['regions']) == manifest['regionCount'] == pack['regionCount']
        content_hash = digest(b''.join(files[name] for name in RUNTIME))
        assert content_hash == manifest['runtime']['contentHash'] == manifest['contentHash']
        folder = f'artworks/{artwork_id}/{version}'
        destination = root / folder
        if (artwork_id, version) in entries:
            prior = entries[(artwork_id, version)]
            assert prior['contentHash'] == content_hash
            assert all((destination / filename).read_bytes() == data for filename, data in files.items())
            continue
        files['card-lineart.svg'] = lineart(geometry)
        release_hash = digest(''.join(f'{name} {digest(files[name])}\n' for name in sorted(files)).encode())
        destination.mkdir(parents=True)
        for filename, data in files.items():
            (destination / filename).write_bytes(data)
        entries[(artwork_id, version)] = {
            'id': artwork_id, 'version': version, 'title': manifest['title'], 'category': 'Studio QA',
            'manifest': f'/{folder}/artwork.json', 'thumbnail': f'/{folder}/card-lineart.svg',
            'regionCount': pack['regionCount'], 'paletteCount': manifest['paletteCount'],
            'contentHash': content_hash, 'releaseHash': release_hash,
        }
    index['artworks'] = list(entries.values())
    index['revision'] = f'studio-qa-{digest(source)[:12]}'
    temp = index_path.with_suffix('.tmp')
    temp.write_text(json.dumps(index, indent=2) + '\n')
    temp.replace(index_path)


def main():
    game = game_dir().resolve()
    assert subprocess.check_output(['bun', '--version'], text=True).strip() == '1.5.0'
    subprocess.run(['bun', 'install', '--frozen-lockfile'], cwd=game, check=True)
    subprocess.run(['bun', 'run', 'build'], cwd=game, check=True)
    if ROOT.exists():
        shutil.rmtree(ROOT)
    shutil.copytree(game / 'dist', ROOT)
    stage(ROOT)
    shutil.copy2(game / 'dist-server' / 'main.js', ROOT / 'server.js')
    pin = {
        'game': git_state(game), 'studio': git_state(GOLDEN),
        'studioPacksManifestSha256': digest((GOLDEN / 'manifest.json').read_bytes()),
    }
    (ROOT / 'game-pin.json').write_text(json.dumps(pin, indent=2) + '\n')


if __name__ == '__main__':
    main()
