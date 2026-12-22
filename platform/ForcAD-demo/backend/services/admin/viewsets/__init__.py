"""Simple "viewsets" implementation for models' REST API."""

from .authentication import login, status
from .tasks import TaskApi
from .teams import TeamApi
from .teamtasks import TeamTaskApi
from .views import admin_bp
from .tick_details import tick_details
admin_bp.add_url_rule('/tick-details/', 'tick_details', tick_details, methods=['GET'])
from .round_control import (round_control_status, round_control_update, round_control_reset,
                            round1_prepare, round1_archive, round1_archive_download, round1_recreate,
                            round1_restart, round_slots_update, round_timing_update, battle_report_download)

TeamApi(admin_bp, auth=True)
TaskApi(admin_bp, auth=True)
TeamTaskApi(admin_bp, auth=True)

admin_bp.add_url_rule('/login/', 'login', login, methods=['POST'])
admin_bp.add_url_rule('/status/', 'status', status, methods=['GET'])
admin_bp.add_url_rule('/round-control/', 'round_control_status', round_control_status, methods=['GET'])
admin_bp.add_url_rule('/round-control/', 'round_control_update', round_control_update, methods=['POST'])
admin_bp.add_url_rule('/round-control/reset/', 'round_control_reset', round_control_reset, methods=['POST'])
admin_bp.add_url_rule('/round-control/slots/', 'round_slots_update', round_slots_update, methods=['POST'])
admin_bp.add_url_rule('/round-control/timing/', 'round_timing_update', round_timing_update, methods=['POST'])
admin_bp.add_url_rule('/round1/prepare/', 'round1_prepare', round1_prepare, methods=['POST'])
admin_bp.add_url_rule('/round1/archive/', 'round1_archive', round1_archive, methods=['POST'])
admin_bp.add_url_rule('/round1/archive/<archive_id>/', 'round1_archive_download', round1_archive_download, methods=['GET'])
admin_bp.add_url_rule('/battle-report/', 'battle_report_download', battle_report_download, methods=['GET'])
admin_bp.add_url_rule('/round1/archive/<archive_id>/battle-report/', 'archive_battle_report_download', battle_report_download, methods=['GET'])
admin_bp.add_url_rule('/round1/recreate/', 'round1_recreate', round1_recreate, methods=['POST'])
admin_bp.add_url_rule('/round1/restart/', 'round1_restart', round1_restart, methods=['POST'])

from .round_control import arena_data
admin_bp.add_url_rule("/arena/", "arena_data", arena_data, methods=["GET"])

# Nút "Bật bộ cờ" / "Collector" — chuyển tiếp tới cầu nối trên máy (khoi-dong/host_bridge.py)
from .host_bridge import host_status, host_action
from .recovery import recovery_status, recovery_restore, recovery_evidence
admin_bp.add_url_rule('/recovery/evidence/', 'recovery_evidence', recovery_evidence, methods=['GET'])
admin_bp.add_url_rule('/recovery/', 'recovery_status', recovery_status, methods=['GET'])
admin_bp.add_url_rule('/recovery/restore/', 'recovery_restore', recovery_restore, methods=['POST'])
admin_bp.add_url_rule('/host/status/', 'host_status', host_status, methods=['GET'])
admin_bp.add_url_rule('/host/<path:action>/', 'host_action', host_action, methods=['POST'])

from .submission_bans import set_submission_ban
admin_bp.add_url_rule('/teams/<int:team_id>/submission-ban/', 'set_submission_ban', set_submission_ban, methods=['POST'])
