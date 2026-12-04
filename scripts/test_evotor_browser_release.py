import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('browser_release', Path(__file__).with_name('cloud-evotor-browser-recovery.py'))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class CashierAssetSelection(unittest.TestCase):
    def fixture(self, root, assets):
        base = root / '.next'
        folder = base / 'static/chunks/app/(cashier)/cashier'
        folder.mkdir(parents=True)
        for name in ['page-current.js', 'page-obsolete.js']:
            (folder / name).write_text('legacy or current chunk')
        (base / 'app-build-manifest.json').write_text(json.dumps({
            'pages': {'/(cashier)/cashier/page': assets}}))

    def test_selects_current_manifest_entry_with_legacy_files_present(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.fixture(root, ['static/chunks/layout.js', 'static/chunks/app/(cashier)/cashier/page-current.js'])
            self.assertEqual(release.cashier_asset(root).name, 'page-current.js')

    def test_ambiguous_manifest_fails_before_asset_mutation(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.fixture(root, ['static/chunks/app/(cashier)/cashier/page-current.js',
                                'static/chunks/app/(cashier)/cashier/page-obsolete.js'])
            with self.assertRaises(ValueError): release.cashier_asset(root)

    def test_missing_manifest_asset_fails(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.fixture(root, ['static/chunks/app/(cashier)/cashier/page-missing.js'])
            with self.assertRaises(AssertionError): release.cashier_asset(root)


if __name__ == '__main__': unittest.main()
