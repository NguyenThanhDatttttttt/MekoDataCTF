"""Ranking fixtures shared with the live scoreboard; scoring stays unchanged."""
import copy
import importlib.util
import json
from pathlib import Path
import unittest

BACKEND = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('flag_scoring', BACKEND / 'lib/storage/scoring.py')
scoring = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scoring)
FIXTURES = BACKEND.parents[1] / 'MekoDataCTF_Website/tests/fixtures/scoreboard-ranking.json'


class FlagRankingTests(unittest.TestCase):
    def test_ranking_priorities_and_unchanged_score_values(self):
        for fixture in json.loads(FIXTURES.read_text(encoding='utf-8')):
            with self.subTest(fixture=fixture['name']):
                rows = fixture['rows']
                before = copy.deepcopy(rows)
                result = scoring.flag_scores(rows)
                self.assertEqual([row['name'] for row in result], fixture['order'])
                self.assertEqual(rows, before)
                for row in result:
                    self.assertEqual(row['flag_points'], 2400 + row['attack_raw'] + row['defense_raw'])
                    self.assertEqual(row['total'], row['flag_points'] * row['sla'])

    def test_empty_standings(self):
        self.assertEqual(scoring.flag_scores([]), [])


if __name__ == '__main__':
    unittest.main()
