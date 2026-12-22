"""Render an nftables input guard for a checker or management host."""
import argparse
import ipaddress
import json
from pathlib import Path


def read_networks(policy, key):
    values = policy.get(key)
    if not isinstance(values, list) or not values or any(not isinstance(value, str) for value in values):
        raise ValueError(f'{key} must contain at least one network')
    networks = [ipaddress.ip_network(value, strict=True) for value in values]
    if any(network.prefixlen == 0 or network.network_address.is_loopback for network in networks):
        raise ValueError(f'{key} cannot contain a default or loopback network')
    return networks


def render(policy, *, replace=False):
    if not isinstance(policy, dict):
        raise ValueError('pool policy must be an object')
    teams = read_networks(policy, 'team_cidrs')
    management = read_networks(policy, 'management_cidrs')
    if any(left.version == right.version and left.overlaps(right) for left in teams for right in management):
        raise ValueError('team_cidrs and management_cidrs overlap')

    ports = policy.get('protected_tcp_ports')
    if not isinstance(ports, list) or not ports or any(type(port) is not int or not 1 <= port <= 65535 for port in ports):
        raise ValueError('protected_tcp_ports must contain TCP ports from 1 to 65535')
    block_teams = policy.get('block_team_input', True)
    if not isinstance(block_teams, bool):
        raise ValueError('block_team_input must be a boolean')

    def rules(networks):
        for version, field in [(4, 'ip saddr'), (6, 'ip6 saddr')]:
            addresses = sorted({str(network) for network in networks if network.version == version})
            if addresses:
                yield f'{field} {{ {", ".join(addresses)} }}'

    tcp_ports = ', '.join(str(port) for port in sorted(set(ports)))
    lines = ['delete table inet meko_pool_guard'] if replace else []
    lines.extend(['table inet meko_pool_guard {', '  chain input {',
                  '    type filter hook input priority -10; policy accept;',
                  '    iifname "lo" return', '    ct state established,related return'])
    if block_teams:
        lines.extend(f'    {match} counter drop' for match in rules(teams))
    lines.extend(f'    {match} tcp dport {{ {tcp_ports} }} return' for match in rules(management))
    lines.extend([f'    tcp dport {{ {tcp_ports} }} counter drop', '  }', '}', ''])
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('policy', type=Path)
    parser.add_argument('--replace', action='store_true')
    args = parser.parse_args()
    try:
        print(render(json.loads(args.policy.read_text(encoding='utf-8')), replace=args.replace), end='')
    except (OSError, ValueError) as exc:
        parser.exit(2, f'Pool policy error: {exc}\n')


if __name__ == '__main__':
    main()
