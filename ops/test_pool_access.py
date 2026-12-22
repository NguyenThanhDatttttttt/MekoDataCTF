import json
from pathlib import Path
import unittest

from pool_access import render


class PoolAccessTests(unittest.TestCase):
    def setUp(self):
        self.policy = json.loads(Path(__file__).with_name('pool-access.example.json').read_text(encoding='utf-8'))

    def test_checker_keeps_established_traffic_and_blocks_new_team_input(self):
        rules = render(self.policy)
        self.assertLess(rules.index('ct state established,related return'), rules.index('192.0.2.0/27 } counter drop'))
        self.assertLess(rules.index('198.51.100.10/32'), rules.index('counter drop', rules.index('198.51.100.10/32')))
        self.assertNotIn('hook forward', rules)

    def test_shared_host_can_keep_the_website_outside_protected_ports(self):
        self.policy['block_team_input'] = False
        self.policy['management_cidrs'].append('2001:db8::1/128')
        rules = render(self.policy, replace=True)
        self.assertTrue(rules.startswith('delete table inet meko_pool_guard\n'))
        self.assertNotIn('192.0.2.0/27', rules)
        self.assertNotIn('3000', rules)
        self.assertIn('ip6 saddr { 2001:db8::1/128 }', rules)

    def test_refuses_overlap_invalid_ports_and_default_networks(self):
        for change in [{'management_cidrs': ['192.0.2.1/32']}, {'management_cidrs': ['0.0.0.0/0']},
                       {'protected_tcp_ports': [22, True]}, {'block_team_input': 'false'}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                render({**self.policy, **change})
