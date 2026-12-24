import tempfile
from pathlib import Path
import unittest

from evaluation.run import ROOT, write_report


class EvaluationTests(unittest.TestCase):
    def test_custom_aliases_unknown_cost_and_original_report_preserved(self):
        original = (ROOT / 'RESULTS.md').read_bytes()
        metrics = {'latency_ms': 1500, 'first_token_ms': 400, 'estimated_cost_usd': None, 'attempts': []}
        rows = [{'model': alias, 'success': True, 'completed': True, 'concept_coverage': True,
                 'first_pass_valid': True, 'final_valid': True, 'metrics': metrics}
                for alias in ('instructor-model-a', 'instructor-model-b')]
        with tempfile.TemporaryDirectory() as folder:
            write_report(rows, Path(folder), 'fixture-timestamp')
            report = (Path(folder) / 'RESULTS.md').read_text(encoding='utf-8')
            self.assertIn('instructor-model-a', report)
            self.assertIn('instructor-model-b', report)
            self.assertIn('N/A', report)
            self.assertNotIn('$0.000000', report)
        self.assertEqual((ROOT / 'RESULTS.md').read_bytes(), original)


if __name__ == '__main__':
    unittest.main()
