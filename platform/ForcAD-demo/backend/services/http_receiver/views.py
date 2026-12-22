import logging
from datetime import datetime, timezone
import time
import uuid

from flask import Blueprint, g
from flask import jsonify, make_response, request

from lib import storage
from lib.flags import SubmitMonitor, Judge

from metrics import flag_submissions, flag_points_gained, flag_points_lost

logger = logging.getLogger('http_receiver.views')

receiver_bp = Blueprint('http_receiver', __name__)
monitor = SubmitMonitor(logger=logger)
judge = Judge(monitor=monitor, logger=logger)


@receiver_bp.before_request
def begin_battle_audit():
    if request.method != 'PUT' or request.path.rstrip('/') != '/flags':
        return
    g.battle_started = time.monotonic()
    g.battle_meta = {
        'request_id': str(uuid.uuid4()),
        'received_at': datetime.now(timezone.utc).isoformat(),
        'source_ip': request.remote_addr,
        'forwarded_for_unverified': request.headers.get('X-Forwarded-For', '')[:512],
        'user_agent': request.headers.get('User-Agent', '')[:512],
        'content_length': request.content_length,
        'team_id': None, 'tick': None, 'processed_at': [],
    }
    g.battle_flags, g.battle_results, g.battle_error = [], [], None


@receiver_bp.after_request
def finish_battle_audit(response):
    if hasattr(g, 'battle_meta'):
        from lib.storage import battle_log
        g.battle_meta['duration_ms'] = round((time.monotonic() - g.battle_started) * 1000, 3)
        battle_log.request_event(g.battle_meta, g.battle_flags, g.battle_results,
                                 response.status_code, g.battle_error or
                                 (response.status if response.status_code >= 400 else None))
    return response


def make_error(message: str, status: int = 400):
    if hasattr(g, 'battle_meta'):
        g.battle_error = message
    return make_response(jsonify({'error': message}), status)


@receiver_bp.route('/', methods=['PUT'], strict_slashes=False)
def get_teams():
    monitor.inc_requests()

    token = request.headers.get('X-Team-Token', '')
    team_id = storage.teams.get_team_id_by_token(token)
    g.battle_meta['team_id'] = team_id or None
    if not team_id:
        logger.debug('[%s] bad token', request.remote_addr)
        return make_error('Invalid team token.')

    from lib.storage import submission_bans
    if submission_bans.is_banned(team_id):
        return make_error('This team is banned from submitting flags.', 403)

    current_round = storage.game.get_real_round()
    g.battle_meta['tick'] = current_round
    if current_round == -1:
        return make_error('Game not started.')

    data = request.get_json(force=True)
    g.battle_meta['submitted_count'] = len(data) if isinstance(data, list) else None
    if data is None:
        logger.debug('[%s] sent invalid json', request.remote_addr)
        return make_error('Invalid json sent')
    if not isinstance(data, list) or len(data) > 100:
        logger.debug('[%s] invalid format', request.remote_addr)
        return make_error(
            'Invalid request format. '
            'Must provide a list with no more than 100 flags.'
        )

    # Keep the same sequential judging; retain completed results if a later item fails.
    g.battle_flags = data
    attack_results = g.battle_results
    for flag in data:
        attack_results.append(judge.process(team_id, flag))
        g.battle_meta['processed_at'].append(datetime.now(timezone.utc).isoformat())

    team_name_by_id = {team.id: team.name for team in storage.teams.get_teams()}
    task_name_by_id = {task.id: task.name for task in storage.tasks.get_tasks()}

    responses = []
    for ar, flag in zip(attack_results, data):
        common_metric_kwargs = dict(
            attacker_id=ar.attacker_id,
            attacker_name=team_name_by_id.get(ar.attacker_id, 'unknown'),
            victim_id=ar.victim_id,
            victim_name=team_name_by_id.get(ar.victim_id, 'unknown'),
            task_id=ar.task_id,
            task_name=task_name_by_id.get(ar.task_id, 'unknown'),
        )
        flag_submissions.labels(
            status='ok' if ar.submit_ok else 'bad',
            **common_metric_kwargs,
        ).inc()
        flag_points_gained.labels(**common_metric_kwargs).inc(ar.attacker_delta)
        flag_points_lost.labels(**common_metric_kwargs).inc(-ar.victim_delta)

        logger.debug(
            '[%s] processed flag %s, %s: %s',
            request.remote_addr,
            flag,
            'ok' if ar.submit_ok else 'bad',
            ar.message,
        )

        responses.append(
            {
                'msg': f'[{flag}] {ar.message}',
                'flag': flag,
            }
        )

    return jsonify(responses)


@receiver_bp.route('/health/')
def health_check():
    return jsonify({'status': 'ok'})
