import argparse
import json
import math
import re
import shutil
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from studio.models import BuildSettings
from studio.pipeline import SAFE_ID, SCHEMA, checksum, compile_image, make_export, read_json


def replay_raster(receipt: Path, source: Path, output: Path) -> dict:
    if output.exists() or output.is_symlink():
        raise FileExistsError(f'Output path already exists: {output}')
    manifest = read_json(receipt)
    if not isinstance(manifest, dict) or manifest.get('format') != SCHEMA:
        raise ValueError('Expected a Studio detailed-vector artwork manifest.')
    artwork_id, version, title = (manifest.get(key) for key in ('id', 'version', 'title'))
    if not all(isinstance(value, str) and value.strip() for value in (artwork_id, version, title)):
        raise ValueError('Manifest must contain an artwork id, version and title.')
    if not SAFE_ID.fullmatch(artwork_id):
        raise ValueError('Manifest artwork id is unsafe.')

    generation = manifest.get('generation')
    settings_data = generation.get('settings') if isinstance(generation, dict) else None
    if not isinstance(settings_data, dict) or settings_data.keys() != BuildSettings().model_dump().keys():
        raise ValueError('Manifest must record the complete raster build settings.')
    settings = BuildSettings.model_validate(settings_data)
    provenance = manifest.get('provenance')
    if not isinstance(provenance, dict):
        raise ValueError('Manifest must record raster provenance.')
    digest = provenance.get('masterSha256')
    if not isinstance(digest, str) or not re.fullmatch('[0-9a-f]{64}', digest):
        raise ValueError('Manifest must record a lowercase master SHA-256 digest.')
    density, delta = (provenance.get(key) for key in ('segmentDensity', 'colorMergeDeltaE'))
    if (not all(type(value) in (int, float) and math.isfinite(value) for value in (density, delta))
            or density <= 0 or delta < 0):
        raise ValueError('Manifest must record positive segment density and nonnegative color merge delta E.')
    prior_runtime = manifest.get('runtime')
    previous_hash = prior_runtime.get('contentHash') if isinstance(prior_runtime, dict) else None

    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='.raster-replay-', dir=output.parent) as temporary:
        workspace = Path(temporary)
        master = workspace / 'master'
        shutil.copyfile(source, master)
        if checksum(master) != digest:
            raise ValueError('Source SHA-256 does not match the recorded master.')
        draft = workspace / 'bundle'
        result = compile_image(master, draft, artwork_id=artwork_id, version=version, title=title,
                               settings=settings, segment_density=density, color_merge_delta_e=delta,
                               provenance=provenance)
        archive = draft / 'runtime.zip'
        archive.write_bytes(make_export(draft, include_authoring=False))
        with ZipFile(archive) as runtime:
            runtime_manifest = json.loads(runtime.read(f'artworks/{artwork_id}/artwork.json'))
        runtime_hash = runtime_manifest['runtime']['contentHash']
        output.mkdir()
        draft.replace(output)

    return {'id': artwork_id, 'version': version, 'masterSha256': digest,
            'playableRegions': result['validation']['playableRegions'],
            'runtimeContentHash': runtime_hash, 'recordedRuntimeContentHash': previous_hash,
            'matchesRecordedRuntime': (runtime_hash == previous_hash if previous_hash is not None else None)}


def main() -> int:
    parser = argparse.ArgumentParser(description='Replay a Studio raster manifest into a new local draft.')
    parser.add_argument('receipt', type=Path, help='Saved artwork.json describing the original build')
    parser.add_argument('source', type=Path, help='Original raster master')
    parser.add_argument('output', type=Path, help='New directory for the local draft and runtime.zip')
    args = parser.parse_args()
    try:
        report = replay_raster(args.receipt, args.source, args.output)
    except (OSError, ValueError) as exc:
        parser.exit(1, f'Raster replay failed: {exc}\n')
    print(json.dumps(report, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
