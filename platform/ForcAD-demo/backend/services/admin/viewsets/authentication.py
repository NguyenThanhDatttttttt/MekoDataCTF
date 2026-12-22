import secrets

from flask import request, jsonify

from lib import storage, config
from .utils import abort_with_error


def check_session():
    if 'session' not in request.cookies:
        abort_with_error('No session set', 403)

    session = request.cookies['session']
    with storage.utils.redis_pipeline(transaction=False) as pipe:
        data, = pipe.get(storage.keys.CacheKeys.session(session)).execute()

    creds = config.get_web_credentials()

    if data != creds.username:
        abort_with_error('Invalid session', 403)

    return True


def set_session(session: str, username: str):
    with storage.utils.redis_pipeline(transaction=False) as pipe:
        pipe.set(storage.keys.CacheKeys.session(session), username).execute()


def login():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        abort_with_error('Invalid credentials', 403)
    username, password = payload.get('username'), payload.get('password')
    if not isinstance(username, str) or not isinstance(password, str):
        abort_with_error('Invalid credentials', 403)

    creds = config.get_web_credentials()
    user_ok = secrets.compare_digest(username.encode('utf-8', 'surrogatepass'), creds.username.encode('utf-8'))
    password_ok = secrets.compare_digest(password.encode('utf-8', 'surrogatepass'), creds.password.encode('utf-8'))
    if not (user_ok and password_ok):
        abort_with_error('Invalid credentials', 403)

    session = secrets.token_hex(32)
    set_session(session, username)

    response = jsonify({'status': 'ok'})
    response.set_cookie('session', session, httponly=True, samesite='Lax')
    return response


def status():
    check_session()
    return jsonify({'status': 'ok'})
