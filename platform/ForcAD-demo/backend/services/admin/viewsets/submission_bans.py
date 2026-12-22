from flask import jsonify, request
from lib.storage import submission_bans
from .authentication import check_session
from .utils import abort_with_error


def set_submission_ban(team_id):
    check_session()
    if request.headers.get('Origin') != request.host_url.rstrip('/'):
        abort_with_error('Invalid origin', 403)
    data = request.get_json(silent=True)
    if (not isinstance(data, dict) or set(data) != {'banned', 'revision'}
            or type(data['banned']) is not bool or type(data['revision']) is not int
            or not 0 < data['revision'] <= 9007199254740991):
        abort_with_error('Expected banned and a positive revision', 400)
    result = submission_bans.set_ban(team_id, data['banned'], data['revision'])
    if result is None:
        abort_with_error('Team not found', 404)
    return jsonify(result)
