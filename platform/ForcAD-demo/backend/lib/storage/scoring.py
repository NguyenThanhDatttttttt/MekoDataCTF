"""RuCTFE 2012 normalization for the competition leaderboard."""


def normalize_scores(rows):
    if not rows:
        return []

    max_attack = max(row['attack_raw'] for row in rows) or 1
    max_defense = max(row['defense_raw'] for row in rows) or 1

    # These integer weights share a denominator. They preserve exact ties
    # without rounding either category before computing the final score.
    weighted = [(row, row['attack_raw'] * max_defense + row['defense_raw'] * max_attack)
                for row in rows]
    best = max(weight for _, weight in weighted) or 1
    weighted.sort(key=lambda entry: (-entry[1], entry[0]['name']))

    return [{**row,
             'attack': 100 * row['attack_raw'] / max_attack,
             'defense': 100 * row['defense_raw'] / max_defense,
             'total_raw': row['attack_raw'] + row['defense_raw'],
             'total': 100 * weight / best}
            for row, weight in weighted]


def flag_scores(rows):
    """Compute scores from captures, distinct lost flags, and normalized SLA."""
    result = []
    for row in rows:
        attack = float(row['attack_raw'])
        defense = float(row['defense_raw'])
        sla = float(row['sla'])
        flag_points = 2400 + attack + defense
        result.append({**row, 'attack_raw': attack, 'defense_raw': defense,
                       'attack': attack, 'defense': defense, 'sla': sla,
                       'flag_points': flag_points, 'total_raw': flag_points,
                       'total': flag_points * sla})
    return sorted(result, key=lambda row: (
        -row['total'], -row['sla'], -row['attack'], -row['defense'], row['name']))
