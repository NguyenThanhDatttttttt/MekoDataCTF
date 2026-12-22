"""Bounded paused-round integration check from the real checker VM.

Holds at most 32 incomplete player HTTP headers for under 10 seconds per team.
Never submits a flag, changes scoring, or modifies the player application.
"""
import argparse
import json
from deploy import ARTIFACTS, TEAMS, ssh, stopped

PROGRAM = r'''
import concurrent.futures,json,socket,subprocess,time,urllib.request
from pathlib import Path
config=json.loads(Path('/etc/meko-checker/config.json').read_text())
results={}
def health(url):
 t=time.monotonic()
 with urllib.request.urlopen(url+'/health',timeout=2) as r:
  d=json.load(r);assert d['status']=='ok'
 return round((time.monotonic()-t)*1000,2)
def check(ip,task):
 t=time.monotonic()
 r=subprocess.run(['/usr/bin/python3','/opt/meko-checker/agent.py','--config','/etc/meko-checker/config.json'],
  input=json.dumps({'ip':ip,'action':'check','task':task}),text=True,capture_output=True,timeout=35)
 d=json.loads(r.stdout)
 return {'status':d['status'],'public':d['public'],'ms':round((time.monotonic()-t)*1000,2)}
for team,ip in TARGETS.items():
 url=config['teams'][ip]['url'];assert url=='http://'+ip+':8082'
 row={'baseline_health_ms':health(url),'functional':{}}
 for task in ['backup','idor','jwt','sqli','upload']:
  row['functional'][task]=check(ip,task)
 assert all(x['status']==101 for x in row['functional'].values()),row['functional']
 sockets=[]
 try:
  for i in range(32):
   s=socket.create_connection((ip,80),timeout=1);s.sendall(b'GET /health HTTP/1.1\r\nHost: meko\r\nX-Isolation-Probe: ');sockets.append(s)
  time.sleep(.25)
  t=time.monotonic()
  try:
   with urllib.request.urlopen('http://'+ip+'/health',timeout=.8) as r:r.read()
   row['player_frontend_saturated']=False
  except (TimeoutError,OSError):row['player_frontend_saturated']=True
  row['held_player_connections']=len(sockets)
  with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
   row['checker_health_ms_under_player_load']=list(ex.map(lambda _:health(url),range(12)))
  row['check_under_player_load']=check(ip,'jwt')
  assert row['check_under_player_load']['status']==101
  assert row['player_frontend_saturated'],'Test did not reach player worker limit'
  row['load_test_seconds']=round(time.monotonic()-t,2)
 finally:
  for s in sockets:s.close()
 row['after_health_ms']=health(url)
 results[team]=row
print(json.dumps(results))
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--team', choices=TEAMS, action='append')
    args = parser.parse_args()
    stopped()
    targets = {team: TEAMS[team] for team in (args.team or TEAMS)}
    result = ssh('checker', PROGRAM.replace('TARGETS', repr(targets)))
    for team, row in result.items():
        (ARTIFACTS / (team + '-verification.json')).write_text(json.dumps(row, indent=2))
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
