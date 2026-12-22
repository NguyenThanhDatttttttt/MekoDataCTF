"""Two independent Waitress dispatchers for the same Flask application."""
import ipaddress
import json
import logging
import os
import threading

POOLS = {'player': {'threads': 4, 'connections': 16},
         'checker': {'threads': 4, 'connections': 8}}


def _audit_health(app, pool):
    def application(environ, start_response):
        if environ.get('PATH_INFO') != '/health':
            return app(environ, start_response)

        def started(status, headers, exc_info=None):
            source = environ.get('HTTP_X_FORWARDED_FOR', '').split(',')[-1].strip()
            try:
                source = str(ipaddress.ip_address(source))
            except ValueError:
                source = 'unknown'
            logging.getLogger('meko.web_pools').info(json.dumps({
                'event': 'web_pool_health', 'pool': pool,
                'status': status.split(' ', 1)[0], 'forwarded_source': source,
            }, separators=(',', ':')))
            return start_response(status, headers, exc_info)
        return app(environ, started)
    return application


class WorkerPools:
    def __init__(self, app, host='127.0.0.1', player_port=8080, checker_port=8081,
                 pool=None):
        from waitress.server import create_server
        if pool is not None and pool not in POOLS:
            raise ValueError('Unknown Web worker pool')
        self.stop = threading.Event()
        self.servers = {}
        self.threads = []
        self.errors = []
        try:
            for name, port in (('player', player_port), ('checker', checker_port)):
                if pool is not None and name != pool:
                    continue
                settings = POOLS[name]
                server = create_server(
                    _audit_health(app, name), host=host, port=port, map={},
                    threads=settings['threads'], connection_limit=settings['connections'],
                    channel_timeout=15, max_request_body_size=256 * 1024,
                )
                # Waitress includes its listener and wakeup trigger in this count.
                # Give exactly N client channels, in addition to those control FDs.
                server.adj.connection_limit = settings['connections'] + len(server._map)
                server.logger = logging.getLogger('waitress.' + name)
                self.servers[name] = server
        except BaseException:
            self.close()
            raise

    def _run(self, server):
        try:
            while not self.stop.is_set():
                server.asyncore.loop(timeout=.25, map=server._map, count=1,
                                     use_poll=server.adj.asyncore_use_poll)
        except BaseException as exc:
            self.errors.append(exc)
            self.stop.set()

    def start(self):
        for name, server in self.servers.items():
            thread = threading.Thread(target=self._run, args=(server,),
                                      name='waitress-' + name, daemon=True)
            self.threads.append(thread)
            thread.start()
            logging.getLogger('meko.web_pools').info(json.dumps({
                'event': 'web_pool_started', 'pool': name,
                'host': server.effective_host, 'port': int(server.effective_port),
                **POOLS[name], 'waitress_map_limit': server.adj.connection_limit,
            }, separators=(',', ':')))

    def wait(self):
        while not self.stop.wait(.5):
            if any(not thread.is_alive() for thread in self.threads):
                raise RuntimeError('A Waitress event loop stopped')
        if self.errors:
            raise RuntimeError('A Waitress event loop failed') from self.errors[0]

    def close(self):
        self.stop.set()
        for thread in self.threads:
            thread.join(timeout=2)
        for server in self.servers.values():
            for channel in list(server._map.values()):
                channel.close()
            server.task_dispatcher.shutdown(timeout=5)


def serve_pools(app, host='127.0.0.1', player_port=8080, checker_port=8081):
    logging.basicConfig(level=logging.INFO)
    # Production systemd units select one pool per Python process. Leaving the
    # variable unset preserves the existing two-pool development entry point.
    pool = os.environ.get('MEKO_WEB_POOL')
    pools = WorkerPools(app, host, player_port, checker_port, pool=pool)
    try:
        pools.start()
        pools.wait()
    except KeyboardInterrupt:
        pass
    finally:
        pools.close()
